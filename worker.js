// Carteira Simulada — Worker: frontend estático (dist/) + API mínima de mercado.
// Sem D1, sem login: carteira e robô vivem no navegador (localStorage).
// O Worker existe só p/ o que o browser não alcança: busca de símbolos
// TradingView (/api/tssearch) e cotação/histórico CFD via Yahoo (/api/tsq),
// mesma divisão do trading-stock. Token Brapi em produção NÃO é servido:
// sem sessão, qualquer visitante queimaria a cota; no navegador o token é
// do usuário (campo na tela, guardado local). /env.js devolve {} em prod;
// em dev quem responde é o plugin do vite.config.js a partir do .dev.vars.
import { json, err, SEC } from "./srv/http.js";
import { tssearch, tsq } from "./srv/tvsearch.js";

const RL = new Map();
function rateLimited(ip) {
  const now = Date.now(), WIN = 60000, MAX = 120;
  if (RL.size > 1000) for (const [key, hits] of RL) if (!hits.some((hit) => now - hit < WIN)) RL.delete(key);
  const hits = (RL.get(ip) || []).filter((hit) => now - hit < WIN);
  if (hits.length >= MAX) return true;
  hits.push(now);
  RL.set(ip, hits);
  return false;
}

const ROUTES = new Map([
  ["GET /api/health", () => json({ ok: true })],
  ["GET /api/tssearch", tssearch],
  ["GET /api/tsq", tsq],
]);

const match = (M, p) => ROUTES.get(M + " " + p);

function withSec(res, req) {
  const h = new Headers(res.headers);
  for (const k of Object.keys(SEC)) if (!h.has(k)) h.set(k, SEC[k]);
  const u = req && new URL(req.url);
  if ((h.get("content-type") || "").startsWith("text/html")) h.set("cache-control", "no-store");
  else if (u && !u.pathname.startsWith("/api/") && u.searchParams.has("v")) h.set("cache-control", "public,max-age=31536000,immutable");
  return new Response(res.body, { status: res.status, headers: h });
}

async function staticServe(req, env) {
  let res = await env.ASSETS.fetch(req);
  if (!res.ok && req.method === "GET") {
    const path = new URL(req.url).pathname;
    if (path === "/" || !path.includes(".")) res = await env.ASSETS.fetch(new Request(new URL("/", req.url), req));
  }
  return withSec(res, req);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    const M = req.method;
    if (p.startsWith("/api/") && rateLimited(req.headers.get("cf-connecting-ip") || "local")) return err(429, "muitas_requisicoes");
    if (M !== "GET" && M !== "HEAD") {
      const o = req.headers.get("origin");
      if (o && o !== url.origin) return err(403, "origem_nao_permitida");
      if (!o && req.headers.get("cookie")) return err(403, "origem_nao_permitida");
    }
    if (!p.startsWith("/api/")) {
      if (M !== "GET" && M !== "HEAD") return err(405, "metodo_nao_permitido");
      if (p === "/env.js") {
        return new Response("window.__ENV={};", {
          headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return staticServe(req, env);
    }
    try {
      const hit = match(M, p);
      if (!hit) return err(404, "rota_nao_encontrada");
      return withSec(await hit(req, env, url), req);
    } catch (e) {
      console.error("api 500", M, p, e instanceof Error ? e.message : String(e));
      return withSec(new Response(JSON.stringify({ error: "erro_interno" }), { status: 500 }), req);
    }
  },
};
