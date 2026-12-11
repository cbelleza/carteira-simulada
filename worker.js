// Carteira Simulada — Worker: frontend estático (dist/) + API mínima de mercado.
// Sem D1, sem login. Carteira/monitor local + robô 24/7 simulado em Durable Object.
// O Worker existe só p/ o que o browser não alcança: busca de símbolos
// TradingView (/api/tssearch) e cotação/histórico CFD via Yahoo (/api/tsq),
// mesma divisão do trading-stock. Brapi no navegador é token do usuário; robô
// 24/7 pode usar secret server `BRAPI_API_TOKEN`, nunca exposto ao browser.
// /env.js devolve {} em prod; em dev quem responde é o plugin do vite.config.js.
import { json, err, SEC } from "./srv/http.js";
import { tssearch, tsq } from "./srv/tvsearch.js";
import { ScheduledRobot } from "./srv/scheduled-bot.js";

export { ScheduledRobot };

// shortcut: limite por isolate, não global; upgrade: Rate Limiting API/Durable Object se precisar de teto compartilhado.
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
  else if (res.ok && u && !u.pathname.startsWith("/api/") && u.searchParams.has("v")) h.set("cache-control", "public,max-age=31536000,immutable");
  return new Response(res.body, { status: res.status, headers: h });
}
const apiErr = (req, status, code) => {
  const res = withSec(err(status, code), req);
  if (status === 429) res.headers.set("retry-after", "60");
  return res;
};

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
    // Loopback canônico: localStorage é por host — abrir por 127.0.0.1 mostrava
    // outra carteira local (vazia). Só navegação GET fora de /api.
    if (M === "GET" && url.hostname === "127.0.0.1" && !p.startsWith("/api/")) {
      url.hostname = "localhost";
      return Response.redirect(url.href, 302);
    }
    if (p.startsWith("/api/") && rateLimited(req.headers.get("cf-connecting-ip") || "local")) return apiErr(req, 429, "muitas_requisicoes");
    if (M !== "GET" && M !== "HEAD") {
      const o = req.headers.get("origin");
      if (o && o !== url.origin) return apiErr(req, 403, "origem_nao_permitida");
      if (!o && req.headers.get("cookie")) return apiErr(req, 403, "origem_nao_permitida");
    }
    if (p === "/api/server-robot" || p.startsWith("/api/server-robot/")) {
      // Com ROBOT_TOKEN configurado, toda rota do robô global exige o header. Sem ele, segue aberto (dev local).
      if (env.ROBOT_TOKEN && req.headers.get("x-robot-token") !== env.ROBOT_TOKEN) return apiErr(req, 401, "nao_autorizado");
      const id = env.SERVER_ROBOT.idFromName("global");
      const response = await env.SERVER_ROBOT.get(id).fetch(req);
      return withSec(response, req);
    }
    if (!p.startsWith("/api/")) {
      if (M !== "GET" && M !== "HEAD") return apiErr(req, 405, "metodo_nao_permitido");
      if (p === "/env.js") {
        return new Response("window.__ENV={};", {
          headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return staticServe(req, env);
    }
    try {
      const hit = match(M, p);
      if (!hit) return apiErr(req, 404, "rota_nao_encontrada");
      return withSec(await hit(req, env, url), req);
    } catch (e) {
      console.error("api 500", M, p, e instanceof Error ? e.message : String(e));
      return apiErr(req, 500, "erro_interno");
    }
  },
};
