// Fonte única de constantes. Mesmas fontes do trading-stock (ver README dele):
// Quotes: scanner de cotações (tudo, sem token). Histórico: Binance (cripto),
// Frankfurter (câmbio), Brapi (B3 sem token; EUA/BDR/IBOV só com token).
export const TV = "https://scanner.tradingview.com"; // quotes, CORS ok (origin ecoado)
export const BN = "https://data-api.binance.vision/api/v3"; // klines + WS cripto
export const FX = "https://api.frankfurter.dev/v1"; // histórico câmbio D-1
export const BR = "https://brapi.dev/api/quote"; // histórico B3 (token p/ EUA/BDR/IBOV)
export const AW = "https://economia.awesomeapi.com.br/json/last"; // câmbio realtime (bid/ask), CORS *
export const WS_URL = "wss://data-stream.binance.vision"; // push ~1s cripto

export const TV_COLS = ["name", "description", "close", "change", "change_abs", "currency"];

// Bump quando mudar o mapeamento símbolo->fonte (invalida o cs-cls guardado).
export const CLS_VERSION = 4; // seed B3/*USDT/*USD sem sonda no resolve: descarta cs-cls antigo

import { REGISTRY } from "./registry.js";

// Display -> ticker TV (evita a sonda no 1º acesso; sonda só p/ símbolo novo).
export const TV_MAP = Object.fromEntries(REGISTRY.map((r) => [r.code, r.tv]));

// CFD de commodity adicionáveis via busca: o scanner TV não traz esses tickers.
Object.assign(TV_MAP, {
  USOIL: "TVC:USOIL",
  UKOIL: "TVC:UKOIL",
  BRENT: "TVC:UKOIL",
  WTI: "TVC:USOIL",
});

export const RANGES = {
  "1D": { bn: ["15m", 96], b3: ["1d", "15m"], fxDays: 7 },
  "1W": { bn: ["1h", 120], b3: ["5d", "15m"], fxDays: 7 },
  "1M": { bn: ["4h", 180], b3: ["1mo", "1d"], fxDays: 30 },
  "3M": { bn: ["1d", 90], b3: ["3mo", "1d"], fxDays: 90 },
  "YTD": { bn: ["1d", "YTD"], b3: ["ytd", "1d"], fxDays: "YTD" },
  "1Y": { bn: ["1d", 365], b3: ["1y", "1wk"], fxDays: 365 },
  "5Y": { bn: ["1w", 260], b3: ["5y", "1wk"], fxDays: 1825 },
  "All": { bn: ["1w", 260], b3: ["5y", "1wk"], fxDays: 1825 },
};
