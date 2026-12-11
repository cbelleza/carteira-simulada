// Robô simulado server-side. Estado separado da carteira/monitor localStorage no navegador.
import { json } from "./http.js";
import {
  BOT_MODES,
  DEFAULT_BOT_CFG,
  evaluate,
  modePreset,
  orderBuys,
  orderSells,
} from "../public/src/bot.js";
import {
  INITIAL_CASH,
  MIN_ORDER_BRL,
  buyByValue,
  coverShortQty,
  currencyOf,
  newState,
  openShort,
  priceBRL,
  sellQty,
  valuation,
} from "../public/src/portfolio.js";
import { marketOf, normalizeMarkets, sessionStatus } from "../public/src/market.js";
import { norm } from "../public/src/symbols.js";
import { composeWatchlist, discoverWatchlist } from "../public/src/discovery.js";
import { bnSym, fetchYahooCryptoKlines, hist, quotes } from "../public/src/providers.js";
import { BN, RANGES, TV_MAP } from "../public/src/config.js";

const FRESH_MS = 600000;
const DISCOVERY_MS = 300000;
// Teto de fetches de histórico por rodada: a invocação free tem 50 subrequests
// somando discovery (~3) + quotes (~5) + histórico. Conta FETCHES, não chamadas:
// símbolo cripto com Binance fora gasta 2 (direto + fallback Yahoo), então 16
// chamadas viram ≤32 fetches no pior caso e a conta fecha. Com cache de barras
// no DO, o teto só morde na 1ª rodada (fria).
export const HIST_FETCH_BUDGET = 16;
// Entradas novas por rodada: sem teto, o restart abre a cesta inteira de uma vez
// e o custo ida+volta vira um prejuízo automático de abertura (~0,5% do notional).
export const MAX_NEW_PER_ROUND = 2;
const histTtlMs = (cfg) => (cfg.mode === "intraday" ? 5 * 60000 : 15 * 60000);
const SERVER_MIN_INTERVAL_SEC = 60;
const ROBOT_KEY = "robot";
const MARKETS = new Set(["all", "crypto", "b3", "us", "cfd", "none"]);
const NUMERIC_LIMITS = {
  stopPct: [0.5, 50],
  takePct: [0.5, 100],
  maxPositions: [0, 20],
  cooldownMin: [0, 10000],
  maxVolPct: [0.5, 100],
  trailPct: [0, 100],
  takeSellPct: [0, 100],
  atrStopMult: [0.25, 50],
  minRet20Pct: [0, 20],
  maxDistSlowPct: [0, 100],
  timeStopMin: [0, 10000],
  riskPct: [0, 100],
  maxOrderPct: [1, 100],
  maxClassPct: [1, 100],
  robotBudgetPct: [1, 1000],
  topUpMinPct: [0, 100],
  spreadPct: [0, 100],
  slippagePct: [0, 100],
  feePct: [0, 100],
};
const BOOLEAN_KEYS = ["robotTopUp", "bounceEnabled", "shortEnabled"];

const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const round2 = (value) => Math.round(value * 100) / 100;
const money = (value) => `${value >= 0 ? "+" : "-"}R$ ${Math.abs(value).toFixed(2).replace(".", ",")}`;

function safeError(error, secret = "") {
  let message = error instanceof Error ? error.message : String(error);
  if (secret) message = message.split(secret).join("***");
  return message.replace(/([?&](?:token|apikey|key)=)[^&\s]+/gi, "$1***").slice(0, 1500);
}

function mergeCfg(...configs) {
  const out = { ...DEFAULT_BOT_CFG };
  for (const cfg of configs) {
    if (!cfg || typeof cfg !== "object") continue;
    if (BOT_MODES.includes(cfg.mode)) out.mode = cfg.mode;
    if (Array.isArray(cfg.markets)) out.markets = normalizeMarkets(cfg.markets);
    if (cfg.intervalSec != null) out.intervalSec = clamp(Math.round(finite(cfg.intervalSec, out.intervalSec)), SERVER_MIN_INTERVAL_SEC, 3600);
    for (const key of BOOLEAN_KEYS) if (typeof cfg[key] === "boolean") out[key] = cfg[key];
    for (const [key, [lo, hi]] of Object.entries(NUMERIC_LIMITS)) {
      if (cfg[key] != null) out[key] = clamp(finite(cfg[key], out[key]), lo, hi);
    }
  }
  out.maxPositions = Math.round(out.maxPositions);
  return out;
}

function sanitizeWatch(value = []) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((s) => typeof s === "string").map(norm).filter(Boolean))];
}

function sanitizeCls(value = {}) {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value).filter(([, cls]) => typeof cls === "string"));
}

// Capital inicial vindo da tela: mesma régua do loadCapital local (piso MIN_ORDER_BRL, teto 1e12).
const validInitialCash = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= MIN_ORDER_BRL && n <= 1e12 ? Math.round(n) : null;
};
// Igual ao saveState local: trades antigos viram contabilidade enxuta (realizado preservado).
const KEEP_FULL_TRADES = 500;

export function newScheduledRobot(initialCash = INITIAL_CASH) {
  return {
    enabled: false,
    cfg: mergeCfg({ intervalSec: 60 }),
    market: "all",
    watch: [],
    cls: {},
    quotes: {},
    quoteTs: {},
    histCache: {},
    fx: null,
    fxTs: null,
    tok: "",
    sim: newState(initialCash),
    lastEvals: {},
    botLog: [],
    runs: 0,
    startedAt: null,
    lastRunAt: null,
    lastDiscoveryAt: 0,
    lastRound: null,
    lastError: "",
    epoch: 0, // sobe a cada start/stop/reset: alarme antigo descarta a própria gravação
  };
}

function costsOf(cfg) {
  return { spreadPct: cfg.spreadPct ?? 0, slippagePct: cfg.slippagePct ?? 0, feePct: cfg.feePct ?? 0 };
}

function pricesBRL(robot) {
  const out = {};
  const syms = [...new Set([...(robot.watch || []), ...Object.keys(robot.sim?.positions || {})])];
  for (const sym of syms) out[sym] = priceBRL(sym, robot.quotes?.[sym], robot.fx);
  return out;
}

function freshPrice(robot, sym, now = Date.now()) {
  const cls = robot.cls?.[sym];
  if (!sessionStatus(sym, cls, new Date(now)).open) return null;
  if (!(robot.quotes?.[sym]?.p > 0) || now - (robot.quoteTs?.[sym] || 0) > FRESH_MS) return null;
  if (currencyOf(sym, robot.quotes[sym]) !== "BRL" && (!(robot.fx > 0) || now - (robot.fxTs || 0) > FRESH_MS)) return null;
  return priceBRL(sym, robot.quotes[sym], robot.fx);
}

function logBot(robot, entry) {
  robot.botLog = [...(robot.botLog || []), entry].slice(-50);
}

function ensureCls(robot, sym) {
  robot.cls ||= {};
  if (!robot.cls[sym] && TV_MAP[sym]) robot.cls[sym] = `tv:${TV_MAP[sym]}`;
}

async function refreshWatchlist(robot, discover, now) {
  if (robot.lastDiscoveryAt && now - robot.lastDiscoveryAt < DISCOVERY_MS) return;
  robot.lastDiscoveryAt = now;
  let discovered = [];
  try {
    if (robot.market !== "none") discovered = (await discover(robot.market)) || [];
  } catch {}
  const base = sanitizeWatch(discovered);
  robot.watch = composeWatchlist(base, robot.sim.positions).filter((sym) => typeof sym === "string");
}

export async function runScheduledBotRound(robot, {
  now = Date.now(),
  discover = discoverWatchlist,
  quoteProvider,
  loadHist,
  evaluateFn = evaluate,
  refreshWatchlistEnabled = true,
} = {}) {
  robot.sim ||= newState();
  robot.sim.positions ||= {};
  robot.sim.trades ||= [];
  robot.sim.cash = Number.isFinite(robot.sim.cash) ? robot.sim.cash : 0;
  robot.sim.initialCash = Number.isFinite(robot.sim.initialCash) ? robot.sim.initialCash : INITIAL_CASH;
  robot.watch = sanitizeWatch(robot.watch);
  robot.cls ||= {};
  robot.quotes ||= {};
  robot.quoteTs ||= {};
  robot.lastEvals ||= {};
  robot.botLog ||= [];
  const cfg = mergeCfg(robot.cfg);
  robot.cfg = cfg;
  const costs = costsOf(cfg);
  const marketOfSym = (sym) => marketOf(sym, robot.cls[sym]);
  // Servidor: sem sonda por símbolo nem fallback Brapi por faltante — cada um
  // custaria 1 subrequest e a rodada estoura o teto antes do histórico.
  const getQuotes = quoteProvider || ((syms) => quotes(robot, syms, true, { noFallback: true }));
  let histFetchCount = 0; // fetches de histórico nesta rodada (o loop conta a 1ª chamada; o fallback Yahoo conta a sua)
  const histFor = loadHist || (async (sym) => {
    const pair = bnSym(robot.cls?.[sym]?.slice(3));
    const [interval, lim0] = RANGES[modePreset(cfg.mode).range].bn;
    const lim = Math.min(1000, lim0 * 2);
    if (pair) {
      const asBars = (rows) => rows.map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
      // Server-side: klines direto (1 subrequest). A cadeia CG→Yahoo→Binance do browser
      // queimava até 4/símbolo e estourava o teto da invocação antes do fim da fila;
      // aqui o fallback é UM fetch (Yahoo diário) e só no modo diário.
      try {
        const res = await fetch(`${BN}/klines?symbol=${encodeURIComponent(pair)}&interval=${interval}&limit=${lim}`, { signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`klines ${pair}: HTTP ${res.status}`);
        const rows = await res.json();
        if (!Array.isArray(rows) || !rows.length) throw new Error(`klines ${pair}: sem candles`);
        return asBars(rows);
      } catch (error) {
        if (/too many subrequests/i.test(error instanceof Error ? error.message : String(error))) throw error;
        if (interval !== "1d") return null;
        try {
          histFetchCount++;
          return asBars(await fetchYahooCryptoKlines(pair, lim));
        } catch (yahooError) {
          if (/too many subrequests/i.test(yahooError instanceof Error ? yahooError.message : String(yahooError))) throw yahooError;
          return null;
        }
      }
    }
    return hist({ cls: robot.cls, tok: robot.tok || "", range: modePreset(cfg.mode).range, sel: sym }, sym);
  });

  if (refreshWatchlistEnabled) await refreshWatchlist(robot, discover, now);
  for (const sym of [...robot.watch, ...Object.keys(robot.sim.positions), "USDBRL", "EURBRL"]) ensureCls(robot, sym);

  const syms = [...new Set([...robot.watch, ...Object.keys(robot.sim.positions), "USDBRL", "EURBRL"])];
  let fetched = {};
  try { fetched = (await getQuotes(syms, true)) || {}; } catch {}
  const quoteAt = now;
  for (const sym of syms) {
    if (fetched[sym]?.p > 0) {
      robot.quotes[sym] = fetched[sym];
      robot.quoteTs[sym] = quoteAt;
    }
  }
  if (fetched.USDBRL?.p > 0) {
    robot.fx = fetched.USDBRL.p;
    robot.fxTs = quoteAt;
  }

  const prices = pricesBRL(robot);
  const roundEquity = valuation(robot.sim, prices, costs).equity;
  const classExposureNow = (cls) => Object.entries(robot.sim.positions)
    .reduce((acc, [sym, pos]) => acc + (marketOfSym(sym) === cls ? Math.abs(pos.qty) * (prices[sym] ?? pos.avgBRL) : 0), 0);
  const classRoom = (cls) => Math.max(0, roundEquity * ((cfg.maxClassPct ?? 30) / 100) - classExposureNow(cls));
  const totalInvestedNow = () => Object.entries(robot.sim.positions)
    .reduce((acc, [sym, pos]) => acc + Math.abs(pos.qty) * (prices[sym] ?? pos.avgBRL), 0);
  const robotRoom = () => Math.max(0, roundEquity * ((cfg.robotBudgetPct ?? 100) / 100) - totalInvestedNow());
  const hasOppositeSide = (cls, side) => Object.entries(robot.sim.positions)
    .some(([sym, pos]) => marketOfSym(sym) === cls && Math.sign(pos.qty) === -side);

  const histQueue = robot.watch.filter((sym) =>
    sessionStatus(sym, robot.cls[sym], new Date(now)).open &&
    (robot.sim.positions[sym] || cfg.markets.includes(marketOfSym(sym))));
  // Barras persistem no DO entre rodadas: rodada morna não rebusca o que já tem
  // (diário vale 15min, intraday 15m vale 5min). Cache velho serve se o fetch da
  // vez falhar — indicador defasado é melhor que "sem histórico" do nada.
  robot.histCache ||= {};
  const vivos = new Set(syms);
  for (const sym of Object.keys(robot.histCache)) if (!vivos.has(sym)) delete robot.histCache[sym];
  const histTtl = histTtlMs(cfg);
  const histMap = new Map();
  const historyErrors = [];
  const historyEmpty = [];
  const historyCounts = {};
  let histCursor = 0;
  let histTruncated = 0;
  await Promise.all(Array.from({ length: Math.min(4, histQueue.length) }, async () => {
    while (histCursor < histQueue.length) {
      const sym = histQueue[histCursor++];
      const cached = robot.histCache[sym];
      const cachedBars = cached?.bars?.length ? cached.bars : null;
      const fresco = cachedBars && cached.mode === cfg.mode && now - cached.at < histTtl;
      if (fresco) {
        historyCounts[sym] = cachedBars.length;
        histMap.set(sym, cachedBars);
        continue;
      }
      if (histFetchCount >= HIST_FETCH_BUDGET) {
        histTruncated++;
        if (cachedBars) { historyCounts[sym] = cachedBars.length; histMap.set(sym, cachedBars); }
        else { historyEmpty.push(sym); histMap.set(sym, null); }
        continue;
      }
      histFetchCount++;
      try {
        const bars = await histFor(sym);
        if (!bars?.length) {
          historyEmpty.push(sym);
          if (cachedBars) { historyCounts[sym] = cachedBars.length; histMap.set(sym, cachedBars); }
          else histMap.set(sym, null);
        } else {
          robot.histCache[sym] = { bars, at: now, mode: cfg.mode };
          historyCounts[sym] = bars.length;
          histMap.set(sym, bars);
        }
      } catch (error) {
        historyErrors.push({ sym, error: safeError(error) });
        if (cachedBars) { historyCounts[sym] = cachedBars.length; histMap.set(sym, cachedBars); }
        else histMap.set(sym, null);
      }
    }
  }));

  const sells = [];
  const buys = [];
  let acts = 0;
  const tally = {};
  const bump = (key) => { tally[key] = (tally[key] || 0) + 1; };

  for (const sym of robot.watch) {
    const sess = sessionStatus(sym, robot.cls[sym], new Date(now));
    if (!sess.open) {
      robot.lastEvals[sym] = { action: "hold", reason: `pregão fechado (${sess.label})`, score: null, indicators: {} };
      bump("Pregão fechado");
      continue;
    }
    const market = marketOfSym(sym);
    const pos = robot.sim.positions[sym] || null;
    if (!pos && !cfg.markets.includes(market)) {
      robot.lastEvals[sym] = { action: "hold", reason: `fora do filtro (${market})`, score: null, indicators: {} };
      bump("Fora do filtro");
      continue;
    }
    const q = robot.quotes[sym];
    const pb = freshPrice(robot, sym, now);
    if (!(q?.p > 0) || pb == null) {
      robot.lastEvals[sym] = { action: "hold", reason: "cotação ausente/antiga", score: null, indicators: {} };
      bump("Sem cotação fresca");
      continue;
    }
    const bars = histMap.get(sym);
    if (bars == null) {
      robot.lastEvals[sym] = { action: "hold", reason: "sem histórico gratuito", score: null, indicators: {} };
      bump("Sem histórico");
      continue;
    }
    const closes = bars.map((p) => p.c);
    const highs = bars.map((p) => (Number(p.h) > 0 ? Number(p.h) : p.c));
    const lows = bars.map((p) => (Number(p.l) > 0 ? Number(p.l) : p.c));
    if (pos?.qty > 0) pos.peakBRL = Math.max(pos.peakBRL ?? pb, pb);
    if (pos?.qty < 0) pos.troughBRL = Math.min(pos.troughBRL ?? pb, pb);
    const lastSell = [...robot.sim.trades].reverse().find((t) =>
      t.sym === sym && t.origin === "bot" && ((t.side === "sell" && !t.short) || (t.side === "buy" && t.short)));
    const ev = evaluateFn({
      cfg,
      sym,
      closes,
      highs,
      lows,
      priceBRLNow: pb,
      position: pos ? { ...pos, qty: Math.abs(pos.qty), short: pos.qty < 0 } : null,
      positionCount: Object.keys(robot.sim.positions).length,
      cashBRL: robot.sim.cash,
      equityBRL: roundEquity,
      classExposureBRL: classExposureNow(market),
      lastSellAt: lastSell?.t || null,
      now,
    });
    robot.lastEvals[sym] = ev;
    if (ev.action === "hold") bump(ev.reason || "hold");
    if ((ev.action === "sell" || ev.action === "cover") && pos) sells.push({ sym, ev, pb, q, pos, market });
    else if (ev.action === "buy" || ev.action === "short") buys.push({ sym, ev, pb, q, market });
  }

  for (const { sym, ev, pb, q } of orderSells(sells)) {
    const cur = robot.sim.positions[sym];
    if (!cur || cur.qty === 0) continue;
    const meta = { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: now };
    if (ev.action === "cover") {
      if (cur.qty >= 0) continue;
      const shortQty = -cur.qty;
      const qty = Math.min(ev.sellQty ?? shortQty, shortQty);
      const result = coverShortQty(robot.sim, sym, qty, pb, meta, costs);
      if (result.ok) {
        acts++;
        bump("Coberturas");
        if (robot.sim.positions[sym] && qty < shortQty) robot.sim.positions[sym].taken = true;
        logBot(robot, { t: now, sym, action: "cover", detail: `${money(result.trade.realizedBRL)} · ${ev.reason}` });
      }
      continue;
    }
    if (!(cur.qty > 0)) continue;
    const originalQty = cur.qty;
    const qty = Math.min(ev.sellQty ?? cur.qty, cur.qty);
    const result = sellQty(robot.sim, sym, qty, pb, meta, costs);
    if (result.ok) {
      acts++;
      bump("Vendas");
      if (robot.sim.positions[sym] && qty < originalQty) robot.sim.positions[sym].taken = true;
      logBot(robot, { t: now, sym, action: "sell", detail: `${money(result.trade.realizedBRL)} · ${ev.reason}` });
    }
  }

  let novasEntradas = 0;
  for (const { sym, ev, pb, q, market } of orderBuys(buys)) {
    if (!robot.sim.positions[sym] && cfg.maxPositions > 0 && Object.keys(robot.sim.positions).length >= cfg.maxPositions) {
      ev.blocked = "Limite de posições"; bump("Limite de posições"); continue;
    }
    if (!robot.sim.positions[sym] && hasOppositeSide(market, ev.action === "short" ? -1 : 1)) {
      ev.blocked = "Lado oposto na classe"; bump("Lado oposto na classe"); continue;
    }
    const room = Math.min(robot.sim.cash, classRoom(market), robotRoom());
    const value = Math.min(ev.valueBRL, room);
    if (!(value >= MIN_ORDER_BRL)) { ev.blocked = "Caixa baixo"; bump("Caixa baixo"); continue; }
    if (!ev.addTo && novasEntradas >= MAX_NEW_PER_ROUND) { ev.blocked = "Limite de entradas na rodada"; bump("Limite de entradas na rodada"); continue; }
    const meta = { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: now };
    if (ev.action === "short") {
      if (!cfg.shortEnabled) { ev.blocked = "Short desativado"; bump("Short desativado"); continue; }
      const result = openShort(robot.sim, sym, value, pb, meta, costs);
      if (result.ok) {
        acts++; bump("Shorts");
        if (!ev.addTo) novasEntradas++;
        logBot(robot, { t: now, sym, action: "short", detail: `R$ ${result.trade.valueBRL.toFixed(2)} · ${ev.reason}` });
      } else { ev.blocked = `Falha short: ${result.error}`; bump(`Falha short: ${result.error}`); }
      continue;
    }
    const result = buyByValue(robot.sim, sym, value, pb, meta, costs);
    if (result.ok) {
      if (ev.bounce) robot.sim.positions[sym].bounce = true;
      acts++; bump("Compras");
      if (!ev.addTo) novasEntradas++;
      logBot(robot, { t: now, sym, action: "buy", detail: `R$ ${result.trade.valueBRL.toFixed(2)} · ${ev.reason}` });
    } else { ev.blocked = `Falha compra: ${result.error}`; bump(`Falha compra: ${result.error}`); }
  }

  const summary = {
    acts,
    analyzed: robot.watch.length,
    tally,
    at: now,
    historyErrors,
    historyEmpty,
    historyCounts,
    histFetches: histFetchCount,
    histTruncated,
    quoteCount: syms.filter((sym) => fetched[sym]?.p > 0).length,
    histQueueCount: histQueue.length,
  };
  robot.lastRound = summary;
  return summary;
}

export function scheduledRobotStatus(robot, now = Date.now()) {
  const sim = robot.sim || newState();
  const cfg = mergeCfg(robot.cfg);
  const value = valuation(sim, pricesBRL(robot), costsOf(cfg));
  return {
    enabled: robot.enabled === true,
    simulatedOnly: true,
    serverSide: true,
    mode: cfg.mode,
    market: robot.market || "all",
    markets: cfg.markets,
    intervalSec: cfg.intervalSec,
    watch: robot.watch || [],
    watchCount: (robot.watch || []).length,
    positions: sim.positions || {},
    trades: (sim.trades || []).slice(-50),
    botLog: (robot.botLog || []).slice(-50),
    quotes: robot.quotes || {},
    lastEvals: robot.lastEvals || {},
    cls: robot.cls || {},
    prices: pricesBRL(robot),
    costs: costsOf(cfg),
    runs: robot.runs || 0,
    startedAt: robot.startedAt || null,
    lastRunAt: robot.lastRunAt || null,
    lastRound: robot.lastRound || null,
    lastError: robot.lastError || "",
    initialCash: sim.initialCash || INITIAL_CASH,
    cash: round2(sim.cash || 0),
    invested: round2(value.invested || 0),
    equity: round2(value.equity || 0),
    realized: round2(value.realized || 0),
    unrealized: round2(value.unrealized || 0),
    totalPnl: round2(value.totalPnl || 0),
    pnlPct: sim.initialCash ? round2(((value.totalPnl || 0) / sim.initialCash) * 100) : null,
    priced: value.priced,
    checkedAt: now,
    disclaimer: "SIMULADO — sem ordem real; patrimônio não é promessa nem garantia de lucro.",
  };
}

export class ScheduledRobot {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env || {};
  }

  async read() {
    const stored = await this.ctx.storage.get(ROBOT_KEY);
    const base = newScheduledRobot();
    if (!stored || typeof stored !== "object") return base;
    return {
      ...base,
      ...stored,
      cfg: mergeCfg(stored.cfg),
      sim: { ...base.sim, ...(stored.sim || {}), positions: stored.sim?.positions || {}, trades: stored.sim?.trades || [] },
      cls: sanitizeCls(stored.cls),
      quotes: stored.quotes || {},
      quoteTs: stored.quoteTs || {},
      histCache: (stored.histCache && typeof stored.histCache === "object") ? stored.histCache : {},
      lastEvals: stored.lastEvals || {},
      botLog: Array.isArray(stored.botLog) ? stored.botLog.slice(-50) : [],
      tok: this.env.BRAPI_API_TOKEN || "",
    };
  }

  async write(robot) {
    const trades = robot.sim?.trades || [];
    const compact = trades.map((t, i) => i < trades.length - KEEP_FULL_TRADES
      ? { t: t.t, sym: t.sym, side: t.side, qty: t.qty, priceBRL: t.priceBRL, valueBRL: t.valueBRL, realizedBRL: t.realizedBRL, origin: t.origin, short: t.short }
      : t);
    await this.ctx.storage.put(ROBOT_KEY, { ...robot, tok: "", sim: { ...robot.sim, trades: compact } });
  }

  async schedule(robot, delayMs) { await this.ctx.storage.setAlarm(Date.now() + delayMs); }

  async fetch(req) {
    const url = new URL(req.url);
    const action = url.pathname.replace(/^\/api\/server-robot\/?/, "") || "status";
    const robot = await this.read();

    if (action === "status" && req.method === "GET") return json(scheduledRobotStatus(robot));

    if (action === "start" && req.method === "POST") {
      let body = {};
      try { body = await req.json(); } catch {}
      if (!robot.enabled) robot.startedAt = Date.now();
      // Capital da tela só vale em sim virgem: start sobre carteira com histórico nunca zera caixa na surpresa.
      const startCash = validInitialCash(body.initialCash);
      if (startCash != null && !(robot.sim.trades || []).length && !Object.keys(robot.sim.positions || {}).length) {
        robot.sim = newState(startCash);
      }
      robot.epoch = (robot.epoch || 0) + 1;
      robot.enabled = true;
      robot.cfg = mergeCfg(robot.cfg, body.cfg, { intervalSec: body.intervalSec ?? body.cfg?.intervalSec ?? robot.cfg.intervalSec });
      robot.market = MARKETS.has(body.market) ? body.market : robot.market || "all";
      robot.watch = composeWatchlist(sanitizeWatch(body.watch?.length ? body.watch : robot.watch), robot.sim.positions);
      robot.cls = { ...robot.cls, ...sanitizeCls(body.cls) };
      robot.lastDiscoveryAt = 0; // start explícito deve redescobrir na próxima rodada, mesmo dentro dos 5 min
      robot.lastEvals = {}; // evals do watch antigo não podem aparecer como se fossem atuais
      robot.lastError = "";
      await this.write(robot);
      await this.schedule(robot, 1000);
      return json(scheduledRobotStatus(robot));
    }

    if (action === "stop" && req.method === "POST") {
      robot.epoch = (robot.epoch || 0) + 1;
      robot.enabled = false;
      robot.lastError = "";
      await this.write(robot);
      await this.ctx.storage.deleteAlarm();
      return json(scheduledRobotStatus(robot));
    }

    if (action === "reset" && req.method === "POST") {
      let body = {};
      try { body = await req.json(); } catch {}
      const fresh = { ...newScheduledRobot(validInitialCash(body.initialCash) ?? INITIAL_CASH), epoch: (robot.epoch || 0) + 1 };
      await this.write(fresh);
      await this.ctx.storage.deleteAlarm();
      return json(scheduledRobotStatus(fresh));
    }

    return json({ error: "rota_nao_encontrada" }, 404);
  }

  // Cloudflare chama alarm(alarmInfo={retryCount,isRetry}): objeto não é a rodada; fn só existe em teste.
  async alarm(roundFn) {
    if (typeof roundFn !== "function") roundFn = runScheduledBotRound;
    const original = await this.read();
    if (!original.enabled) return;
    const epoch = original.epoch || 0;
    const working = structuredClone(original);
    let output = original;
    try {
      const round = await roundFn(working, { now: Date.now() });
      output = working;
      output.lastRound = round;
      output.lastError = "";
    } catch (error) {
      output = original;
      output.lastError = safeError(error, original.tok || "");
    }
    // start/stop/reset durante a rodada subiram o epoch e já cuidaram do alarme (agendaram/apagaram):
    // gravar a cópia velha ressuscitaria o robô parado ou a carteira resetada.
    const current = await this.read();
    if ((current.epoch || 0) !== epoch) return;
    output.runs = (original.runs || 0) + 1;
    output.lastRunAt = Date.now();
    await this.write(output);
    if (output.enabled) await this.schedule(output, (output.cfg.intervalSec || 60) * 1000);
  }
}
