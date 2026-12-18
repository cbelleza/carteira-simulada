import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const root = fileURLToPath(new URL(".", import.meta.url));

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
export function isLocal(req) {
  const raw = String(req.headers?.host || "");
  const host = raw.startsWith("[") ? raw.slice(1, raw.indexOf("]")) : raw.replace(/:\d+$/, "");
  let originHost = null;
  try { originHost = req.headers?.origin ? new URL(req.headers.origin).hostname.replace(/^\[|\]$/g, "") : null; } catch {}
  const site = req.headers?.["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "same-site" && site !== "none") return false;
  return LOCAL_HOSTS.has(host) && (!originHost || LOCAL_HOSTS.has(originHost));
}

function devEnv() {
  return {
    name: "dev-env",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (new URL(req.url, "http://localhost").pathname !== "/env.js") return next();
        let value = "window.__ENV={};";
        if (isLocal(req)) {
          try {
            const token = readFileSync(join(root, ".dev.vars"), "utf8").match(/^BRAPI_API_TOKEN=(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
            if (token) value = `window.__ENV=${JSON.stringify({ BRAPI_API_TOKEN: token })};`;
          } catch {}
        }
        res.setHeader("content-type", "text/javascript");
        res.setHeader("cache-control", "no-store");
        res.end(value);
      });
    },
  };
}


/**
 * Em dev o Vite entrega o CSS pelo grafo de módulos (um <style> injetado pelo
 * JS): o primeiro paint sai sem formatação e a página "se arruma" depois. Com
 * ?direct o CSS volta como arquivo de verdade, e o <link> bloqueia a renderização
 * igual no build. Só em dev — no build o link é resolvido pelo Vite.
 */
function cssBloqueanteEmDev(caminho) {
  return {
    name: "css-bloqueante-em-dev",
    apply: "serve",
    transformIndexHtml(html) {
      if (/<link[^>]+rel="stylesheet"[^>]*>/.test(html)) {
        return html.replace(/<link([^>]+rel="stylesheet"[^>]*)>/, (_m, attrs) => {
          const novo = attrs.replace(/href="([^"]+)"/, (_mm, href) => `href="${href.replace(/\?.*$/, "")}?direct"`);
          return `<link${novo}>`;
        });
      }
      return [
        {
          tag: "link",
          attrs: { rel: "stylesheet", href: caminho },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

function hostCanonicoLocal() {
  return {
    name: "host-canonico-local",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const h = req.headers.host || "";
        if (h.startsWith("127.0.0.1") && !(req.url || "").startsWith("/api/")) {
          const porta = h.split(":")[1] || "5173";
          res.writeHead(302, { location: `http://localhost:${porta}${req.url}` });
          return res.end();
        }
        next();
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  root: "public",
  publicDir: false,
  plugins: [
    cssBloqueanteEmDev(""),
    devEnv(),
    hostCanonicoLocal(),
    // O plugin roda no dev (Worker dentro do Vite) e no build (Build Output
    // Specification que o `cf deploy --prebuilt` publica). O estado local
    // (incl. SQLite do Durable Object) fica no .cloudflare/state da raiz.
    cloudflare({ persistState: { path: "../.cloudflare/state" } }),
  ],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    manifest: true,
    target: "esnext",
    rollupOptions: {
      external: ["lightweight-charts"],
    },
  },
  // Só no dev: `external` acima é do Rollup e não vale pro import-analysis,
  // que resolvia `lightweight-charts` no node_modules (zero deps) e quebrava
  // `/src/chart.js` com 500. No browser quem resolve é o importmap do
  // index.html; aqui apontamos o mesmo vendor para o transform não falhar.
  ...(command === "serve"
    ? { resolve: { alias: { "lightweight-charts": "/vendor/lightweight-charts.standalone.production.js" } } }
    : {}),
  server: {
    port: 5173,
    // Sem proxy de /api: o @cloudflare/vite-plugin roda o Worker dentro do
    // próprio servidor do Vite, na mesma origem.
  },
}));
