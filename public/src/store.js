// Persistência local (localStorage, prefixo cs-*). Sem login/D1 no v1: dado
// financeiro pessoal fica no dispositivo, como o ts-pos do trading-stock.
// Validação na leitura: estado corrompido volta à carteira nova, nunca quebra o boot.
import { newState, INITIAL_CASH, MIN_ORDER_BRL } from "./portfolio.js";
import { DEFAULT_BOT_CFG, BOT_MODES } from "./bot.js";
import { canon } from "./symbols.js";
import { normalizeMarkets } from "./market.js";
import { CLS_VERSION } from "./config.js";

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
    return true;
  } catch (e) {
    console.warn(`falha ao salvar ${k}`, e);
    try { globalThis.dispatchEvent?.(new CustomEvent("cs-save-error", { detail: k })); } catch {}
    return false;
  }
};

export function loadState() {
  const s = load("cs-state", null);
  if (!s || typeof s !== "object" || !Number.isFinite(s.cash) || !Array.isArray(s.trades) || typeof s.positions !== "object" || !s.positions)
    return newState();
  const clean = newState(Number.isFinite(s.initialCash) && s.initialCash > 0 ? s.initialCash : 100000);
  clean.cash = s.cash;
  const posOf = (p) => ({
    qty: p.qty, avgBRL: p.avgBRL, cur: p.cur || null,
    openedAt: Number.isFinite(p.openedAt) ? p.openedAt : undefined, // time stop
    peakBRL: Number.isFinite(p.peakBRL) ? p.peakBRL : undefined, // trailing (long)
    troughBRL: Number.isFinite(p.troughBRL) ? p.troughBRL : undefined, // trailing (short)
    taken: p.taken === true ? true : undefined, // parcial no alvo
    bounce: p.bounce === true ? true : undefined, // entrada de repique
  });
  const best = (a, b, pick) => {
    const x = Number.isFinite(a) ? a : null, y = Number.isFinite(b) ? b : null;
    return x == null ? (y ?? undefined) : y == null ? x : pick(x, y);
  };
  for (const [sym, p] of Object.entries(s.positions)) {
    if (p && p.qty === 0) continue; // sobra de posição zerada: ignora
    // Posição inválida com caixa válido inflaria o patrimônio: estado inconsistente volta ao zero.
    if (!(p && Number.isFinite(p.qty) && p.qty !== 0 && Number.isFinite(p.avgBRL) && p.avgBRL > 0)) return newState();
    const key = canon(sym), old = clean.positions[key];
    if (!old) { clean.positions[key] = posOf(p); continue; }
    // Aliases legados (BTC/BTCUSD) viram a mesma chave: fundir, nunca descartar uma compra.
    const qty = old.qty + p.qty;
    if (Math.abs(qty) < 1e-9) { delete clean.positions[key]; continue; }
    clean.positions[key] = {
      ...posOf(p),
      qty,
      avgBRL: (old.qty * old.avgBRL + p.qty * p.avgBRL) / qty,
      cur: old.cur || p.cur || null,
      openedAt: best(old.openedAt, p.openedAt, Math.min),
      peakBRL: best(old.peakBRL, p.peakBRL, Math.max),
      troughBRL: best(old.troughBRL, p.troughBRL, Math.min),
      taken: old.taken || p.taken === true ? true : undefined,
      bounce: old.bounce || p.bounce === true ? true : undefined,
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
const KEEP_FULL_TRADES = 500;
export const saveState = (s) =>
  save("cs-state", {
    ...s,
    // Trades antigos guardam só contabilidade (realizado soma todos; o Histórico mostra 30).
    // Sem isso o localStorage enche e os saves passam a falhar em silêncio.
    trades: s.trades.map((t, i) => i < s.trades.length - KEEP_FULL_TRADES
      ? { t: t.t, sym: t.sym, side: t.side, qty: t.qty, priceBRL: t.priceBRL, valueBRL: t.valueBRL, realizedBRL: t.realizedBRL, origin: t.origin, short: t.short }
      : t),
  });

// Capital inicial editável: persistido à parte para sobreviver ao reset simbólico.
export const loadCapital = () => {
  const v = load("cs-capital", null);
  return Number.isFinite(v) && v >= MIN_ORDER_BRL && v <= 1e12 ? v : INITIAL_CASH;
};
export const saveCapital = (v) => save("cs-capital", v);

export function loadWatch() {
  const w = load("cs-watch", null);
  return Array.isArray(w) && w.every((x) => typeof x === "string") ? [...new Set(w.map(canon))] : [];
}
export const saveWatch = (w, auto = false) => { save("cs-watch", w); save("cs-watch-auto", auto); };
export const loadWatchAuto = () => load("cs-watch-auto", false) === true;

export function loadCls() {
  const c = load("cs-cls", null);
  // Versão diverge = mapa de fontes guardado pode estar errado p/ símbolo novo.
  return c && c.v === CLS_VERSION && typeof c.map === "object" && c.map ? c.map : {};
}
export const saveCls = (m) => save("cs-cls", { v: CLS_VERSION, map: m });

export function loadBotCfg() {
  const c = load("cs-botcfg", null);
  const mode = BOT_MODES.includes(c?.mode) ? c.mode : DEFAULT_BOT_CFG.mode;
  const cfg = { ...DEFAULT_BOT_CFG, ...(c && typeof c === "object" ? c : {}), mode, markets: normalizeMarkets(c?.markets) };
  if (cfg.maxPositions === 6) cfg.maxPositions = 0; // migra o default antigo p/ automático
  if (cfg.atrStopMult === 0) cfg.atrStopMult = DEFAULT_BOT_CFG.atrStopMult; // default antigo (stop fixo) -> ATR
  return cfg;
}
export const saveBotCfg = (c) => save("cs-botcfg", c);
// Reset limpo: sem top-up, sem limite fixo de posições, sem short e modo diário.
export const safeBotConfig = (cfg) => ({ ...cfg, mode: "trend", robotTopUp: false, maxPositions: 0, shortEnabled: false });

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
// Token do robô do servidor: o usuário digita o mesmo valor do secret ROBOT_TOKEN; fica só neste navegador.
export const loadRobotTok = () => {
  try {
    return localStorage.getItem("cs-rtok") || "";
  } catch {
    return "";
  }
};
export const saveRobotTok = (t) => {
  try {
    t ? localStorage.setItem("cs-rtok", t) : localStorage.removeItem("cs-rtok");
  } catch {}
};
