// Quotes: scanner de cotações (tudo sem token, com nome+moeda). Histórico: CoinGecko
// + Yahoo + Binance (cripto diário; Binance intraday), Frankfurter (câmbio), Brapi
// (B3 parcial sem token — várias B3 puras passaram a exigir token em 10/2026;
// EUA/BDR/IBOV só com token). Stooq/CNBC/Nasdaq/Investing/Bloomberg: bloqueio.
import { TV, BN, BR, FX, AW, TV_COLS, RANGES, TV_MAP } from "./config.js";
import { FXS } from "./symbols.js";
import { yahooDe, CFD_NAME } from "./yahoo.js";

const MEM = new Map();
// Tudo com timeout: fetch pendurado = app morto (skeleton "…" eterno).
const fetchJ = (url, opts, ms = 15000) => fetch(url, { ...opts, signal: AbortSignal.timeout(ms) }).then((r) => r.json());
// Guarda a Promise, não o resultado: 2 chamadores no mesmo instante (tick de
// 20s + poll forçado do sel) dividem 1 fetch em vez de dobrar o request.
// Falha remove a entrada (re-tenta na próxima; sem cache-veneno de erro velho).
const cached = (k, ttl, fn) => {
  const h = MEM.get(k);
  if (h && Date.now() - h.t < ttl) return h.p;
  const p = fn().catch((e) => {
    MEM.delete(k);
    throw e;
  });
  MEM.set(k, { p, t: Date.now() });
  return p;
};

const tokQ = (t) => (t ? `&token=${t}` : "");
// Binance: só cripto e ouro (PAXG); símbolo BV do scanner -> par da exchange.
const bnSym = (full) => (full === "OANDA:XAUUSD" ? "PAXGUSDT" : full?.startsWith("BINANCE:") ? full.slice(8) : null);

// Display -> candidatos TV em prioridade (primeiro com close vence a sonda).
export function tvCandidates(s) {
  if (FXS[s]) return [`FX_IDC:${s}`];
  if (s === "GOLD") return ["OANDA:XAUUSD"];
  if (s === "SILVER") return ["TVC:SILVER"];
  if (s === "IBOV") return ["BMFBOVESPA:IBOV"];
  if (s === "DJI") return ["DJ:DJI"];
  if (s === "NDX") return ["NASDAQ:NDX"];
  if (s === "SPX" || s === "SP500") return ["SP:SPX"];
  const base = s.replace(/(USDT|USD|BRL)$/, "");
  const c = [];
  // Display *USD costuma ser alias do par *USDT da Binance (XRPUSD -> XRPUSDT).
  if (/USD$/.test(s) && !/USDT$/.test(s)) c.push(`BINANCE:${base}USDT`);
  if (/(USDT|USD|BRL)$/.test(s)) c.push(`BINANCE:${s}`);
  c.push(`BINANCE:${base}USDT`, `BINANCE:${base}BRL`, `NASDAQ:${base}`, `NYSE:${base}`, `AMEX:${base}`, `BMFBOVESPA:${s}`);
  return [...new Set(c)];
}

export const scanRegion = (full) => {
  const ex = full.split(":")[0];
  // Contínuos de futuro (terminam em 1!) só vivem em /futures/scan — nem
  // /america/scan, /brazil/scan ou /cfd/scan os encontram (BMFBOVESPA:WIN1! inclusive).
  if (full?.endsWith("1!")) return "futures";
  if (["NASDAQ", "NYSE", "AMEX", "DJ", "SP"].includes(ex)) return "america";
  if (ex === "BMFBOVESPA") return "brazil";
  if (ex === "BINANCE") return "crypto";
  if (ex === "FX_IDC") return "forex";
  return "cfd"; // OANDA, TVC…
};

// Puro e testado: payload AwesomeAPI -> {USDBRL, EURBRL} com bid/ask.
export function awesomeQuotes(json) {
  const o = {};
  for (const k of ["USDBRL", "EURBRL"]) {
    const x = json[k];
    if (x?.bid) o[k] = { p: +x.bid, v: +(x.varBid || 0), pc: +(x.pctChange || 0), n: x.name || null, ask: +(x.ask || 0) };
  }
  return o;
}

// Puro e testado: bookTicker Binance -> {BTCUSDT: {bid, ask}} (1 request p/ todos).
export function bookQuotes(json) {
  const o = {};
  for (const x of Array.isArray(json) ? json : [json]) {
    if (x?.symbol && +x.bidPrice > 0 && +x.askPrice > 0) o[x.symbol] = { bid: +x.bidPrice, ask: +x.askPrice };
  }
  return o;
}

// Puro e testado: quote Brapi -> {CODE: {p,v,pc,n}} (o scanner às vezes omite B3 líquida, ex. EMBR3).
// Brapi pode renomear o ticker (EMBR3->EMBJ3): com resposta completa casa por
// ÍNDICE do pedido. Se vier menos linha que pedido, índice desloca preço p/ o
// símbolo errado (pior que velho) — aí só preenche o que casa pelo código.
export function brapiQuotes(json, syms) {
  const o = {};
  const rows = json?.results || [];
  const porIndice = rows.length === syms.length;
  syms.forEach((s, i) => {
    const x = porIndice ? rows[i] : rows.find((r) => String(r?.symbol || "").toUpperCase() === String(s).toUpperCase());
    if (x?.regularMarketPrice != null) {
      o[s] = { p: +x.regularMarketPrice, v: +(x.regularMarketChange ?? 0), pc: +(x.regularMarketChangePercent ?? 0), n: x.shortName || x.longName || null };
    }
  });
  return o;
}

// Puro e testado: /api/tsq (Worker) -> shape de quote {p,v,pc,n,cur}.
export function cfdQuote(q) {
  if (q?.p == null) return { err: 1 };
  const base = q.prev != null ? q.prev : q.p;
  return { p: q.p, v: q.p - base, pc: base ? ((q.p - base) / base) * 100 : 0, n: null, cur: q.cur || "USD" };
}

// CFDs de commodity (IG/OANDA brent, wti, gás): o scanner TV não carrega — o
// /api/tsq do Worker responde pela tabela yahooDe (srv/tvsearch.js). Outro
// full desconhecido NÃO vai ao Worker (poupa request para ticker inexistente).
export const origemCfd = (full) => yahooDe(full) != null;

// ATENÇÃO: /api/tsq (Worker) cotam CFDs que o scanner TV não carrega (Brent et
// al.); histórico desses também via Yahoo (mesmo /api/tsq com &candles=1).
async function cfdViaWorker(s, full) {
  try {
    const r = await fetchJ(`/api/tsq?s=${encodeURIComponent(full)}`);
    const q = cfdQuote(r?.[full]);
    if (!q.err) q.n = CFD_NAME[full] || q.n || null;
    return q;
  } catch {
    return { err: 1 };
  }
}

// Descobre o ticker TV 1x por símbolo (cache em state.cls, versionado).
// Mapa cobre o seed (zero requests); sonda paralela só p/ símbolo novo;
// negativo cacheado 5min p/ não martelar a API a cada poll.
const NEG = new Map();
export async function resolve(state, s) {
  if (TV_MAP[s]) return (state.cls[s] = "tv:" + TV_MAP[s]); // mapa autoritativo: corrige cls guardado errado sem wipe de listas
  if (state.cls[s]) return state.cls[s];
  if (NEG.get(s) && Date.now() - NEG.get(s) < 300000) return null;
  const cands = tvCandidates(s);
  const rs = await Promise.all(
    cands.map(async (f) => {
      try {
        const r = await fetchJ(`${TV}/symbol?symbol=${encodeURIComponent(f)}&fields=name,close`);
        return r?.close != null ? f : null;
      } catch {
        return null;
      }
    }),
  );
  const hit = cands.find((_, i) => rs[i]);
  if (!hit) NEG.set(s, Date.now());
  return hit ? (state.cls[s] = "tv:" + hit) : null;
}

// {simb: {p,v,pc,n,cur} | {err}} — nunca throw.
export async function quotes(state, syms, force = false) {
  const out = {};
  const fulls = await Promise.all(syms.map((s) => resolve(state, s)));
  const byRegion = {};
  syms.forEach((s, i) => {
    if (!fulls[i]) return void (out[s] = { err: 1 });
    const full = fulls[i].slice(3), r = scanRegion(full);
    (byRegion[r] ||= []).push([s, full]);
  });
  const jobs = [];
  if (syms.includes("USDBRL") || syms.includes("EURBRL")) {
    // AwesomeAPI: câmbio realtime com bid/ask em paralelo (FX_IDC de fallback).
    jobs.push(
      (async () => {
        try {
          Object.assign(out, awesomeQuotes(await fetchJ(`${AW}/USD-BRL,EUR-BRL`)));
        } catch {}
      })(),
    );
  }
  const bnPairs = syms.map((s, i) => [s, bnSym(fulls[i]?.slice(3))]).filter(([, b]) => b);
  if (bnPairs.length) {
    // bookTicker: bid/ask realtime das criptos (1 request; mescla sem apagar nada).
    jobs.push(
      (async () => {
        try {
          const bq = bookQuotes(await fetchJ(`${BN}/ticker/bookTicker?symbols=${encodeURIComponent(JSON.stringify(bnPairs.map(([, b]) => b)))}`));
          bnPairs.forEach(([s, b]) => {
            if (bq[b]) out[s] = { ...(out[s] || {}), ...bq[b] };
          });
        } catch {}
      })(),
    );
  }
  jobs.push(
    ...Object.entries(byRegion).map(async ([r, pairs]) => {
      const key = "tv:" + r + ":" + pairs.map((p) => p[1]).sort().join(",");
      const fetchScan = async () => {
        try {
          const res = await fetchJ(
            `${TV}/${r}/scan`,
            {
              method: "POST",
              // text/plain = CORS-safelisted (sem preflight; o scanner não lista content-type no allow-headers)
              headers: { "Content-Type": "text/plain" },
              body: JSON.stringify({ symbols: { tickers: pairs.map((p) => p[1]) }, columns: TV_COLS }),
            },
          );
          return res.data || [];
        } catch {
          return null; // cai p/ individual
        }
      };
      const rows = force ? await fetchScan() : await cached(key, 10000, fetchScan);      const got = new Set();
      const keepBook = (s) => (out[s]?.ask ? { bid: out[s].bid, ask: out[s].ask } : {});
      (rows || []).forEach((row) => {
        const pair = pairs.find((p) => p[1] === row.s);
        if (!pair || row.d[2] == null || out[pair[0]]?.p != null) return; // quote completa (Awesome) tem preferência; stub só-bid/ask mescla
        got.add(pair[0]);
        out[pair[0]] = { p: row.d[2], v: row.d[4] ?? 0, pc: row.d[3] ?? 0, n: row.d[1] || null, cur: row.d[5] || null, ...keepBook(pair[0]) };
      });
      await Promise.all(
        pairs.filter((p) => !got.has(p[0]) && out[p[0]]?.p == null).map(async ([s, full]) => {
          try {
            const r = await fetchJ(`${TV}/symbol?symbol=${encodeURIComponent(full)}&fields=${TV_COLS.join(",")}`);
            if (r?.close != null) out[s] = { p: r.close, v: r.change_abs ?? 0, pc: r.change ?? 0, n: r.description || null, cur: r.currency || null, ...keepBook(s) };
            else if (out[s]?.p == null) out[s] = origemCfd(full) ? await cfdViaWorker(s, full) : { err: 1 };
          } catch {
            if (out[s]?.p == null) out[s] = { err: 1 };
          }
        }),
      );
    }),
  );
  await Promise.all(jobs);
  // Fallback Brapi p/ o que o TV omitiu ou errou (ex. EMBR3; rede que bloqueia
  // o scanner mas alcança a Brapi): 1 request POR símbolo — o plano free da
  // Brapi limita a 1 ativo por request (`QUOTES_PER_REQUEST_EXCEEDED` no
  // 11/2026) e o batch rejeitado matava o fallback inteiro do lote. Cache
  // 15min por símbolo (B3 já tem delay; protege a cota). B3 pura vai sem
  // token; EUA/BDR/IBOV exigem token.
  const miss = syms.filter((s, i) => out[s]?.err && fulls[i]);
  const fullOf = (s) => fulls[syms.indexOf(s)].slice(3);
  const batches = [miss.filter((s) => !needsBrapiToken(fullOf(s)))];
  if (state.tok) batches.push(miss.filter((s) => needsBrapiToken(fullOf(s))));
  await Promise.all(batches.flat().map(async (s) => {
    try {
      const bq = await cached(
        "bq:" + brapiSymbolFor(fullOf(s)),
        300000,        () => fetchJ(`${BR}/${brapiSymbolFor(fullOf(s))}?range=5d&interval=1d${tokQ(state.tok)}`).then((r) => brapiQuotes(r, [s])),
      );
      if (bq[s]) out[s] = { ...bq[s], ...(out[s]?.ask ? { bid: out[s].bid, ask: out[s].ask } : {}) };
    } catch {}
  }));
  return out;
}

// Diagnóstico de rede no próprio browser (rode quando nada carrega).
export async function diag() {
  const tests = [
    ["TV-scan", () => fetchJ(`${TV}/america/scan`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ symbols: { tickers: ["NASDAQ:AAPL"] }, columns: ["name", "close"] }) }).then((r) => r.totalCount)],
    ["Awesome", () => fetchJ(`${AW}/USD-BRL`).then((r) => r.USDBRL?.bid)],
    ["Binance", () => fetchJ(`${BN}/ticker/price?symbol=BTCUSDT`).then((r) => r.price)],
    ["Brapi", () => fetchJ(`${BR}/PETR4?range=5d&interval=1d`).then((r) => r.results?.[0]?.regularMarketPrice)],
    ["Frankfurter", () => fetchJ(`${FX}/2024-01-02..2024-01-05?base=USD&symbols=BRL`).then((r) => !!r.rates)],
  ];
  // Paralelo: 5 fontes com timeout de 15s cada. Em sequência eram 75s —
  // justamente quando a rede está ruim e o diag é mais necessário.
  return Promise.all(
    tests.map(async ([name, fn]) => {
      const t0 = Date.now();
      try {
        const v = await fn();
        return { name, ok: v != null && v !== false, ms: Date.now() - t0, info: String(v).slice(0, 28) };
      } catch (e) {
        return { name, ok: false, ms: Date.now() - t0, info: String((e && e.name) || e).slice(0, 44) };
      }
    }),
  );
}

// Símbolo brapi p/ histórico (EUA/BDR/IBOV exigem token — ver tokQ).
export function brapiSymbolFor(full) {
  const code = full.split(":")[1];
  if (code === "IBOV") return "^BVSP";
  if (full === "DJ:DJI") return "^DJI";
  if (full === "NASDAQ:NDX") return "^NDX";
  if (full === "SP:SPX") return "^GSPC";
  if (full === "BME:IBC") return "^IBEX";
  if (full === "XETR:DAX") return "^GDAXI";
  if (full === "TVC:NI225") return "^N225";
  if (full === "SSE:000300") return "000300.SS";
  return code;
}
export const needsBrapiToken = (full) => {
  const [ex, code] = full.split(":");
  return ex !== "BMFBOVESPA" || code === "IBOV" || /34$/.test(code);
};

// Série pura p/ teste: {data:{BRL,EUR}} -> [{t,c}].
export function fxSeriesFromRates(rates, sym) {
  return Object.entries(rates)
    .sort()
    .map(([d, v]) => ({ t: new Date(d + "T12:00Z").getTime(), c: sym === "USDBRL" ? v.BRL : v.BRL / v.EUR }));
}

// Pura e testada: dobra a busca p/ arrastar p/ trás (teto da fonte).
const preload2 = (n, cap) => Math.min(cap, n * 2);

const COINGECKO_IDS = {
  BTC: "bitcoin", ETH: "ethereum", BNB: "binancecoin", XRP: "ripple", SOL: "solana", TRX: "tron",
  ZEC: "zcash", DOGE: "dogecoin", ADA: "cardano", LINK: "chainlink", PAXG: "pax-gold", GOLD: "pax-gold",
};

async function fetchCoinGeckoKlines(symbol, limit) {
  const base = symbol.toUpperCase().replace(/(USDT|USD)$/, "");
  const id = COINGECKO_IDS[base];
  if (!id) throw new Error(`CoinGecko sem mapa para ${symbol}`);
  const response = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/ohlc?vs_currency=usd&days=365`, { signal: AbortSignal.timeout(15000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}; body=${text.slice(0, 180)}`);
  let rows;
  try { rows = JSON.parse(text); }
  catch (error) { throw new Error(`HTTP ${response.status}; body=${text.slice(0, 180)}; ${error instanceof Error ? error.message : String(error)}`); }
  if (!Array.isArray(rows)) throw new Error("resposta CoinGecko não é lista");
  return rows
    .filter((row) => Array.isArray(row) && row.slice(1, 5).every((value) => Number.isFinite(+value) && +value > 0))
    .sort((a, b) => a[0] - b[0])
    .slice(-Math.max(1, Number(limit) || 1))
    .map(([t, o, h, l, c]) => [t, String(o), String(h), String(l), String(c), "0"]);
}

async function fetchYahooCryptoKlines(symbol, limit) {
  const base = symbol.toUpperCase().replace(/(USDT|USD)$/, "");
  const yahooSymbol = `${base}-USD`;
  const response = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=3mo&interval=1d`, {
    headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}; body=${text.slice(0, 180)}`);
  let json;
  try { json = JSON.parse(text); }
  catch (error) { throw new Error(`HTTP ${response.status}; body=${text.slice(0, 180)}; ${error instanceof Error ? error.message : String(error)}`); }
  const result = json?.chart?.result?.[0];
  const timestamps = Array.isArray(result?.timestamp) ? result.timestamp : [];
  const quote = result?.indicators?.quote?.[0] || {};
  const rows = timestamps.map((t, i) => {
    const c = +quote.close?.[i];
    if (!(c > 0)) return null;
    const o = +quote.open?.[i] > 0 ? +quote.open?.[i] : c;
    const h = +quote.high?.[i] > 0 ? +quote.high?.[i] : c;
    const l = +quote.low?.[i] > 0 ? +quote.low?.[i] : c;
    return [t * 1000, String(o), String(h), String(l), String(c), String(+quote.volume?.[i] || 0)];
  }).filter(Boolean).slice(-Math.max(1, Number(limit) || 1));
  if (!rows.length) throw new Error(`Yahoo sem candles; chartError=${JSON.stringify(json?.chart?.error || null)}`);
  return rows;
}

export async function fetchBinanceKlines(symbol, interval, limit) {
  const query = `klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  const bases = [BN, "https://api.binance.com/api/v3"];
  const errors = [];
  if (interval === "1d") {
    try { return await fetchCoinGeckoKlines(symbol, limit); }
    catch (error) { errors.push(`coingecko: ${error instanceof Error ? error.message : String(error)}`); }
    try { return await fetchYahooCryptoKlines(symbol, limit); }
    catch (error) { errors.push(`yahoo: ${error instanceof Error ? error.message : String(error)}`); }
  }
  for (const base of [...new Set(bases)]) {
    try {
      const response = await fetch(`${base}/${query}`, { signal: AbortSignal.timeout(15000) });
      const text = await response.text();
      const contentType = response.headers.get("content-type") || "";
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}; content-type=${contentType}; body=${text.slice(0, 180)}`);
      let parsed;
      try { parsed = JSON.parse(text); }
      catch (error) { throw new Error(`HTTP ${response.status}; content-type=${contentType}; body=${text.slice(0, 180)}; ${error instanceof Error ? error.message : String(error)}`); }
      if (!Array.isArray(parsed)) throw new Error(`HTTP ${response.status}; body não é lista; body=${text.slice(0, 180)}`);
      return parsed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${new URL(base).hostname}: ${message.replace(/;.*$/, "")}`);
    }
  }
  throw new Error(`Binance klines ${symbol} ${interval}; ${errors.join(" | ")}`.slice(0, 1200));
}

// Lazy-load p/ trás no pan (a fonte pagina ao arrastar). Sem cache: cada ponta chama 1x.
// Retorna barras ANTERIORES a chartPts[0] (ou [] se esgotou/sem paginação). Nunca throw.
export async function fetchOlder(state, sym, n = 500) {
  try {
    const c = state.cls[sym], full = c?.slice(3);
    const first = state.chartPts?.[0]?.t;
    if (!first) return [];
    const bn = bnSym(full);
    if (bn) {
      const intv = RANGES[state.range]?.bn[0];
      if (!intv) return [];
      const r = await fetchJ(`${BN}/klines?symbol=${bn}&interval=${intv}&endTime=${first - 1}&limit=${Math.min(1000, n)}`);
      return r.map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] })).filter((p) => p.t < first);
    }
    if (full === "FX_IDC:USDBRL" || full === "FX_IDC:EURBRL") {
      const span = RANGES[state.range]?.fxDays;
      const days = span === "YTD" ? ytdDays() : span;
      if (!days) return [];
      const to = new Date(first - 864e5).toISOString().slice(0, 10);
      const from = new Date(first - (days + 1) * 864e5).toISOString().slice(0, 10);
      const r = await fetchJ(`${FX}/${from}..${to}?base=USD&symbols=BRL,EUR`);
      return fxSeriesFromRates(r.rates, sym).filter((p) => p.t < first);
    }
    return [];
  } catch {
    return [];
  }
}

// [{t,c}] p/ o gráfico. Throw = sem histórico (prata) ou sem token (EUA/BDR/IBOV).
const ytdDays = () => {
  const now = new Date();
  return Math.max(2, Math.round((now.getTime() - Date.UTC(now.getUTCFullYear(), 0, 1)) / 864e5));
};
export async function hist(state, sym = state.sel) {
  return cached(`h:${sym}:${state.range}:${state.tok}`, 300000, () => histUncached(state, sym));
}
async function histUncached(state, sym = state.sel) {
  const c = state.cls[sym];
  const full = c?.slice(3);
  const R = RANGES[state.range];
  const bnSymFull = bnSym(full);
  if (bnSymFull) {
    const lim0 = R.bn[1] === "YTD" ? ytdDays() : R.bn[1];
    const lim = preload2(lim0, 1000);
    const r = await fetchBinanceKlines(bnSymFull, R.bn[0], lim);
    const pts = r.map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    if (pts.length > lim0) pts.visCount = lim0; // exibe a janela pedida; resto é margem p/ o pan
    return pts;
  }
  if (full === "FX_IDC:USDBRL" || full === "FX_IDC:EURBRL") {
    const days = R.fxDays === "YTD" ? ytdDays() : R.fxDays;
    const pre = R.fxDays === "YTD" || days >= 1825 ? 1 : 2;
    const from = new Date(Date.now() - Math.min(1825, days * pre) * 864e5).toISOString().slice(0, 10);
    const r = await fetchJ(`${FX}/${from}..?base=USD&symbols=BRL,EUR`);
    const pts = fxSeriesFromRates(r.rates, sym);
    if (pre === 2) {
      const cutoff = Date.now() - days * 864e5;
      const vis = pts.filter((p) => p.t >= cutoff).length;
      if (vis > 0 && vis < pts.length) pts.visCount = vis;
    }
    return pts;
  }
  const ex = full?.split(":")[0];
  if (["BMFBOVESPA", "NASDAQ", "NYSE", "AMEX", "DJ", "SP", "BME", "XETR", "SSE"].includes(ex) || full === "TVC:NI225") {
    const bsym = brapiSymbolFor(full);
    if (needsBrapiToken(full) && !state.tok) throw "token";
    const FREE = ["1d", "5d", "1mo", "3mo"]; // teto do plano gratuito
    let [rng, intv] = FREE.includes(R.b3[0]) ? R.b3 : ["3mo", "1d"];
    // Free: EUA/BDR/IBOV (com token) só aceitam interval=1d — 15m é plano pago (B3 pura aceita)
    if (intv !== "1d" && needsBrapiToken(full)) intv = "1d";
    const msgOf = (x) => String(x?.code || "") + " " + String(x?.message || "");
    const url = (iv) => `${BR}/${bsym}?range=${rng}&interval=${iv}${tokQ(state.tok)}`;
    let r = await fetchJ(url(intv));
    // Com token o free nega intraday (INVALID_INTERVAL, só 1d) mesmo em B3 pura —
    // sem token a mesma B3 aceita 15m. Retry 1x com 1d em vez de falhar o gráfico.
    if (r?.error && /invalid_interval/i.test(msgOf(r)) && intv !== "1d") r = await fetchJ(url("1d"));
    if (r?.error) {
      // Brapi passou a exigir token em várias B3 puras (ex. BPAC11 10/2026: MISSING_TOKEN sem token).
      // Sem isso cai no "Falha ao carregar" genérico e parece bug de range.
      if (/token|unauthor|forbidden|\b401\b/i.test(msgOf(r))) throw "token";
      throw 0;
    }
    const x = r.results?.[0];
    if (!x) throw 0;
    // Brapi manda o dia atual como stub (o/h/l zerados, só close) e em índices
    // repete o timestamp do dia: barra inválida esvazia o gráfico sem erro
    // (foi o IBOV vazio em 1D/1M). Zero vira close, timestamp duplicado vale o último.
    const seen = new Map();
    for (const h of x.historicalDataPrice || []) {
      if (h?.date == null || h?.close == null || !Number.isFinite(+h.close)) continue;
      const c = +h.close;
      seen.set(h.date * 1000, { t: h.date * 1000, o: +h.open || c, h: +h.high || c, l: +h.low || c, c, v: h.volume });
    }
    const pts = [...seen.values()];
    if (x.regularMarketPrice && pts.length && Date.now() - pts[pts.length - 1].t < 3 * 864e5)
      pts[pts.length - 1].c = x.regularMarketPrice;
    if (rng !== R.b3[0]) pts.clamped = true; // pediu além do free: veio 3M
    return pts;
  }
  // CFD de commodity (Brent/WTI/gás via /api/tsq): preço tem fonte (Yahoo),
  // histórico também — velas diárias/intraday do Yahoo (mesma escala do Brapi).
  if (origemCfd(full)) {
    const R = RANGES[state.range];
    const rng = R?.b3?.[0] || "1mo";
    const iv = R?.b3?.[1] || "1d";
    const r = await fetchJ(`/api/tsq?s=${encodeURIComponent(full)}&range=${encodeURIComponent(rng)}&interval=${encodeURIComponent(iv)}&candles=1`);
    const q = r?.[full];
    if (Array.isArray(q?.candles) && q.candles.length) return q.candles;
  }
  throw 0; // prata e resto: sem histórico gratuito
}
