// Persistência local (localStorage, prefixo cs-*). Sem login/D1 no v1: dado
// financeiro pessoal fica no dispositivo, como o ts-pos do trading-stock.
// Validação na leitura: estado corrompido volta à carteira nova, nunca quebra o boot.
import { newState } from "./portfolio.js";
import { DEFAULT_BOT_CFG, BOT_MODES } from "./bot.js";
import { canon } from "./symbols.js";
import { normalizeMarkets } from "./market.js";
import { CLS_VERSION } from "./config.js";

export const DEFAULT_WATCH = ["BTCUSD", "ETHUSD", "SOLUSDT", "DOGEUSDT", "BNBUSDT", "BTCBRL", "GOLD", "PETR4", "VALE3", "ITUB4", "BBAS3", "WEGE3", "MGLU3", "ABEV3", "BPAC11", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA"];

const load = (k, fallback) => {
  try {
    const raw = localStorage.getItem(k);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};
export const save = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};

export function loadState() {
  const s = load("cs-state", null);
  if (!s || typeof s !== "object" || !Number.isFinite(s.cash) || s.cash < 0 || !Array.isArray(s.trades) || typeof s.positions !== "object" || !s.positions)
    return newState();
  const clean = newState(Number.isFinite(s.initialCash) && s.initialCash > 0 ? s.initialCash : 100000);
  clean.cash = s.cash;
  for (const [sym, p] of Object.entries(s.positions)) {
    if (p && Number.isFinite(p.qty) && p.qty > 0 && Number.isFinite(p.avgBRL) && p.avgBRL > 0)
      clean.positions[canon(sym)] = {
        qty: p.qty, avgBRL: p.avgBRL, cur: p.cur || null,
        openedAt: Number.isFinite(p.openedAt) ? p.openedAt : undefined, // time stop
        peakBRL: Number.isFinite(p.peakBRL) ? p.peakBRL : undefined, // trailing
        taken: p.taken === true ? true : undefined, // parcial no alvo
      };
  }
  clean.trades = s.trades.filter((t) =>
    t && (t.side === "buy" || t.side === "sell") && t.sym &&
    Number.isFinite(t.t) && Number.isFinite(t.qty) && t.qty > 0 &&
    Number.isFinite(t.priceBRL) && t.priceBRL > 0 && Number.isFinite(t.valueBRL) &&
    (t.realizedBRL == null || Number.isFinite(t.realizedBRL)),
  );
  return clean;
}
export const saveState = (s) => save("cs-state", s);

export function loadWatch() {
  const w = load("cs-watch", null);
  return Array.isArray(w) && w.length && w.every((x) => typeof x === "string") ? w.map(canon) : [...DEFAULT_WATCH];
}
export const saveWatch = (w) => save("cs-watch", w);

export function loadCls() {
  const c = load("cs-cls", null);
  // Versão diverge = mapa de fontes guardado pode estar errado p/ símbolo novo.
  return c && c.v === CLS_VERSION && typeof c.map === "object" && c.map ? c.map : {};
}
export const saveCls = (m) => save("cs-cls", { v: CLS_VERSION, map: m });

export function loadBotCfg() {
  const c = load("cs-botcfg", null);
  const mode = BOT_MODES.includes(c?.mode) ? c.mode : DEFAULT_BOT_CFG.mode;
  return { ...DEFAULT_BOT_CFG, ...(c && typeof c === "object" ? c : {}), mode, markets: normalizeMarkets(c?.markets) };
}
export const saveBotCfg = (c) => save("cs-botcfg", c);

export function loadBotLog() {
  const l = load("cs-botlog", null);
  return Array.isArray(l) ? l.filter((x) => x && x.sym && x.action).slice(-50) : [];
}
export const saveBotLog = (l) => save("cs-botlog", l.slice(-50));

export const loadTok = () => {
  try {
    return localStorage.getItem("cs-tok") || "";
  } catch {
    return "";
  }
};
export const saveTok = (t) => {
  try {
    t ? localStorage.setItem("cs-tok", t) : localStorage.removeItem("cs-tok");
  } catch {}
};
