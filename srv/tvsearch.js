// Busca de símbolos (TradingView) + cotação de CFD sem scanner (Yahoo Finance).
// Server-side porque os dois travam o browser: a busca só aceita
// Origin=tradingview.com (403 fora dele) e o Yahoo não expõe CORS.
// Slash de cache: MEM guarda a Promise — reject é lembrado junto, então cada
// t TTL re-tenta automaticamente (sem cache-veneno de erro velho).
import { json } from "./http.js";
import { yahooDe } from "../public/src/yahoo.js"; // tabela CFD->futuro compartilhada com o frontend

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const MEM = new Map();
const memo = (k, ms, fn) => {
  const h = MEM.get(k);
  const now = Date.now();
  if (h) {
    if (now - h.t < ms) return h.p;
    MEM.delete(k);
  }
  const p = fn().catch((e) => {
    if (MEM.get(k)?.p === p) MEM.delete(k); // falha antiga não apaga cache novo
    throw e;
  });
  MEM.set(k, { t: now, p });
  if (MEM.size > 500) for (const [key, hit] of MEM) if (now - hit.t > 60 * 60000) MEM.delete(key);
  return p;
};

// O endpoint de busca ecoa CORS só para o próprio tradingview.com; no Worker o
// fetch ignora CORS do destino — basta o Origin certo (chance de bloqueio
// servidor-side existe; senão o frontend mostra "busca indisponível").
const TSEARCH = "https://symbol-search.tradingview.com/symbol_search/?";

// Puro e testado: payload da busca TV -> [{s,d,t,e}×16], sem números repetidos.
export function buscaFor(json, n = 16) {
  const listo = [];
  const visto = new Set();
  for (const x of Array.isArray(json) ? json : []) {
    if (!x?.symbol || !x?.exchange || listo.length >= n) continue;
    const s = `${x.exchange}:${String(x.symbol).replace(/<em>|<\/em>/g, "")}`;
    if (visto.has(s)) continue;
    visto.add(s);
    listo.push({ s, d: x.description || "", t: x.type || "", e: x.exchange, cur: x.currency_code || null });
  }
  return listo;
}

const buscaTV = async (q) => {
  const r = await fetch(TSEARCH + `text=${encodeURIComponent(q)}&hl=1&lang=pt&search_source=friendliness&sort_by=relevance`, {
    headers: { "User-Agent": UA, Origin: "https://www.tradingview.com", Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error("tv_busca_" + r.status);
  return buscaFor(await r.json());
};

export const tssearch = (req) => {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 60);
  if (!q) return json({ hits: [] });
  return memo("bs:" + q.toLowerCase(), 10 * 60000, () => buscaTV(q)).then(
    (hits) => json({ hits }),
    () => json({ hits: null }), // rede/limite batedo: cliente mostra "indisponível"
  );
};

const yahQuote = async (y, range = "1d", interval = "1d", wantCandles = false) => {
  const r = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(y)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error("yahoo_" + r.status); // 429 do Yahoo cai aqui e re-tenta no próximo tick
  const j = await r.json();
  const res = j?.chart?.result?.[0];
  const m = res?.meta;
  if (m?.regularMarketPrice == null) return null;
  const out = { p: +m.regularMarketPrice, prev: m.chartPreviousClose == null ? null : +m.chartPreviousClose, cur: m.currency || null };
  if (wantCandles) {
    const ts = res.timestamp || [];
    const q = res.indicators?.quote?.[0] || {};
    const candles = [];
    for (let i = 0; i < ts.length; i++) {
      const c = q.close?.[i];
      if (c == null) continue;
      candles.push({
        t: ts[i] * 1000,
        o: +(q.open?.[i] ?? c),
        h: +(q.high?.[i] ?? c),
        l: +(q.low?.[i] ?? c),
        c: +c,
        v: +(q.volume?.[i] ?? 0),
      });
    }
    out.candles = candles;
  }
  return out;
};

// GET /api/tsq?s=IG:OILUK,IG:XTIUSD -> {FULL:{p,prev,cur}|null}. `prev` é o
// fechamento anterior (base do pc%/v$ que o cliente calcula).
// Puro: aliases que resolvem para o mesmo ticker Yahoo dividem 1 fetch.
export function yahooKeys(syms) {
  const pairs = syms.map((full) => [full, yahooDe(full)]);
  return { pairs, keys: [...new Set(pairs.map(([, y]) => y).filter(Boolean))] };
}

export const tsq = (req) => {
  const url = new URL(req.url);
  const syms = (url.searchParams.get("s") || "")
    .split(",")
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 20);
  if (!syms.length) return json({});
  const range = url.searchParams.get("range") || "1d";
  const interval = url.searchParams.get("interval") || "1d";
  const wantCandles = url.searchParams.get("candles") === "1";
  const { pairs, keys } = yahooKeys(syms);
  return Promise.all(keys.map(async (y) => [
    y,
    await memo("yq:" + y + ":" + range + ":" + interval + (wantCandles ? "c" : ""), 10000, () => yahQuote(y, range, interval, wantCandles)).catch(() => null),
  ])).then((fetched) => {
    const byKey = new Map(fetched);
    const out = {};
    for (const [full, y] of pairs) out[full] = y ? byKey.get(y) ?? null : null;
    return json(out);
  });
};
