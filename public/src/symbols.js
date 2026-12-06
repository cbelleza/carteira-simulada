// Símbolos: normalização (digitação->código de exibição) + formatação. Puro — testado.
import { REGISTRY } from "./registry.js";
export const FXS = { USDBRL: 1, EURBRL: 1 };

const ALIAS = {
  BITCOIN: "BTCUSD", ETHEREUM: "ETHUSD", OURO: "GOLD",
  DOLAR: "USDBRL", EURO: "EURBRL",
  BTC: "BTCUSD", ETH: "ETHUSD", IRUS: "MOEX",
  "WIN1!": "IBOVFUT", "YM1!": "DJIFUT", "ES1!": "SP500FUT", "NQ1!": "NDXFUT", // tickers antigos digitados viram rótulo legível
};
const SPECIAL = new Set(["SILVER", "GOLD", "IBOV", "DJI", "NDX", "SPX", "SP500", "MOEX", "IBOVFUT", "DJIFUT", "SP500FUT", "NDXFUT"]);

export function norm(s) {
  s = (s || "").trim().toUpperCase().replace(/[\s/-]/g, "").replace(/\.SA$/, "");
  if (!s) return null;
  s = ALIAS[s] || s;
  let out;
  if (FXS[s] || SPECIAL.has(s)) out = s;
  else if (/^[A-Z]{2,10}(USDT|USD|BRL)$/.test(s)) out = s; // par explícito: DOGEUSDT, USDCBRL…
  else if (/^[A-Z]{2,10}$/.test(s)) out = /\d/.test(s) ? s : s + "USDT"; // B3/BDR; cripto nua -> *USDT
  else if (/^[\^A-Z.=0-9]+$/.test(s)) out = s;
  else return null;
  return canon(out); // BTCUSDT->BTCUSD, ETHUSDT->ETHUSD; chave de exibição/operação canônica
}

const DEC = Object.fromEntries(REGISTRY.filter((r) => r.dec).map((r) => [r.code, r.dec]));
export const dec = (s) => DEC[s] ?? 2;

// Preço com casas suficientes para cripto de baixo valor (PEPE ~0,0000035).
// `dec` do registry dá 2 para quase tudo; sem isto a cotação aparece "0,00".
export function priceDec(s, p) {
  const d = dec(s);
  if (!(p > 0)) return d;
  if (p >= 1000) return 2;
  if (p >= 1) return Math.max(d, 4);
  if (p >= 0.01) return Math.max(d, 6);
  if (p >= 0.0001) return 8;
  return Math.min(12, Math.max(8, Math.ceil(-Math.log10(p)) + 2));
}

// Códigos de exibição legados -> canônico atual (BTCUSD/ETHUSD; tv segue BINANCE:*USDT). Evita sonda.
const LEGACY = { BTC: "BTCUSD", ETH: "ETHUSD", BTCUSDT: "BTCUSD", ETHUSDT: "ETHUSD", IRUS: "MOEX", EMBR3: "EMBJ3", "WIN1!": "IBOVFUT", "YM1!": "DJIFUT", "ES1!": "SP500FUT", "NQ1!": "NDXFUT" };
export const canon = (s) => LEGACY[s] || s;

export const fmt = (v, d = 2) => {
  if (v == null || Number.isNaN(v)) return "—";
  const neg = v < 0;
  const fixed = Math.abs(v).toFixed(d);
  const [int, frac] = fixed.split(".");
  const intFmt = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return (neg ? "-" : "") + intFmt + (frac ? "," + frac : "");
};

// Formato US (80,831.84): só mobile, p/ espelhar o app de referência.
export const fmtU = (v, d = 2) => {
  if (v == null || Number.isNaN(v)) return "—";
  const neg = v < 0;
  const fixed = Math.abs(v).toFixed(d);
  const [int, frac] = fixed.split(".");
  const intFmt = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + intFmt + (frac ? "." + frac : "");
};

// Número p/ tela: US no mobile, pt-BR no desktop (ui + gráfico compartilham).
export const F = (v, d) => (globalThis.matchMedia?.("(max-width:900px)").matches ? fmtU(v, d) : fmt(v, d));
// Percentual com duas casas, mesma régua do trading-stock (6,87%, não 7%).
export const fmtPct = (v, d = 2) => (v == null || Number.isNaN(v) ? "—" : (v > 0 ? "+" : "") + F(v, d) + "%");
// Máscara do campo de valor em R$: dígitos viram reais/centavos (500000 -> 5.000,00).
export const formatBRLInput = (raw) => {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits ? fmt(Number(digits) / 100, 2) : "";
};

// Matiz estável por símbolo p/ avatar (0-359).
export const hue = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

// Seção da watchlist estilo Trading Stock: GERAL (cripto/metais/câmbio), STOCKS, ÍNDICES.
const IDX = new Set(REGISTRY.filter((r) => r.sec === "ÍNDICES").map((r) => r.code));
const SECTIONS = ["GERAL", "STOCKS", "ÍNDICES"];
export function sectionOf(s, full) {
  if (IDX.has(s)) return "ÍNDICES";
  const ex = (full || "").slice(3).split(":")[0];
  if (["BMFBOVESPA", "NASDAQ", "NYSE", "AMEX", "DJ", "SP"].includes(ex)) return "STOCKS";
  if (ex) return "GERAL";
  return /\d/.test(s) ? "STOCKS" : "GERAL"; // sem sonda ainda: dígitos ~= B3
}
// Achata símbolos legados {name,symbols[]} nas seções (migração).
export function groupSections(symbols) {
  const secs = SECTIONS.map((n) => ({ name: n, symbols: [] }));
  symbols.forEach((s) => secs[SECTIONS.indexOf(sectionOf(s, null))].symbols.push(s));
  return secs.filter((x) => x.symbols.length);
}

// Sparkline da coluna de tendência: área + linha dos últimos preços, dot na
// ponta e tracejado na base. Puro — testado. Sem dados (<2 pontos) devolve "".
// `base` (fechamento anterior / abertura do dia) ancora a escala: simétrica em
// torno dela com piso de 0,5%. Sem isso toda linha preenche a caixa e duas
// amplitudes bem diferentes ficam idênticas na vertical — a coluna deixa de
// servir pra comparar. Mesma caixa (40px) no desktop e no mobile.
export function sparklineSVG(points, dir, base = null) {
  const a = (points || []).filter((v) => Number.isFinite(v));
  if (a.length < 2) return "";
  const w = 40, h = 16, pt = 1, pb = 2;
  const b = Number.isFinite(base) ? base : null;
  const mn = Math.min(...a), mx = Math.max(...a);
  const rg = (b != null ? Math.max(mx - b, b - mn, Math.abs(b) * 0.005) : mx - mn) || 1;
  const n = a.length;
  const X = (i) => 1 + (i / (n - 1)) * (w - 2);
  // com base, a caixa vai de b-rg a b+rg: o denominador é o vão inteiro (2*rg),
  // senão a escala sai 2x maior e a linha escapa pela borda.
  const lo = b != null ? b - rg : mn, span = b != null ? rg * 2 : rg;
  const Y = (v) => pt + (1 - (v - lo) / span) * (h - pt - pb);
  const f = (v) => v.toFixed(1);
  const up = dir !== "dn";
  const col = up ? "#0b7d69" : "#c8102e";
  const lx = f(X(n - 1)), ly = f(Y(a[n - 1]));
  const y0 = b != null ? f(Y(b)) : String(h - pb); // área fecha na base, não no fundo da caixa
  const line = a.map((v, i) => `${f(X(i))},${f(Y(v))}`).join(" ");
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">` +
    `<path d="M ${f(X(0))} ${y0} L ${line.split(" ").join(" L ")} L ${lx} ${y0} Z" fill="${col}" opacity="0.15"/>` +
    (b != null ? `<line x1="1" y1="${y0}" x2="${f(w - 1)}" y2="${y0}" stroke="${col}" stroke-width="1" stroke-dasharray="2 2" opacity="0.6"/>` : "") +
    `<polyline points="${line}" fill="none" stroke="${col}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<circle cx="${lx}" cy="${ly}" r="1.6" fill="${col}"/></svg>`;
}
