// Tabela única CFD->futuro Yahoo (compartilhada: frontend usa para decidir o
// fallback no /api/tsq, Worker para saber a quem pedir em query2.finance.yahoo).
// O scanner TV não carrega CFD de IG/OANDA (Brent/WTI/gás) — preço via contrato
// futuro Yahoo server-side (o browser não alcança o Yahoo: sem CORS).
// Mapa exato, não palavras-chave soltas: ticker errado custa linha sem preço
// e difícil de achar. Novo CFD = 1 linha aqui.
export const YAHOO = {
  "IG:OILUK": "BZ=F", // Oil - Brent Crude (IG CFD)
  "IG:XTIUSD": "CL=F", // WTI (IG CFD)
  "IG:OILUSD": "CL=F", // WTI (IG CFD, nome alternativo)
  "IG:BRENT": "BZ=F",
  "IG:WTI": "CL=F",
  "TVC:USOIL": "CL=F", // US Oil - WTI Crude (TradingView CFD)
  "TVC:UKOIL": "BZ=F", // UK Oil - Brent Crude (TradingView CFD)
  "OANDA:XBRUSD": "BZ=F",
  "OANDA:XTIUSD": "CL=F",
  "OANDA:NGAS": "NG=F", // Natural Gas
  "IG:NATGAS": "NG=F",
  "TVC:NATGAS": "NG=F",
  // Futuros de índice: cotação e velas via Yahoo quando o scanner TV falha.
  "CME_MINI:ES1!": "ES=F",
  "CME_MINI:NQ1!": "NQ=F",
  "CBOT_MINI:YM1!": "YM=F",
  // BMFBOVESPA:WIN1! não existe no Yahoo — fica só a cota do scanner, sem histórico.
};
export const CFD_NAME = {
  "TVC:USOIL": "WTI Crude Oil",
  "TVC:UKOIL": "Brent Crude Oil",
  "IG:OILUK": "Oil - Brent Crude",
  "IG:XTIUSD": "WTI Crude",
  "IG:OILUSD": "WTI Crude",
  "IG:BRENT": "Brent Crude",
  "IG:WTI": "WTI Crude",
  "OANDA:XBRUSD": "Brent Crude",
  "OANDA:XTIUSD": "WTI Crude",
  "OANDA:NGAS": "Natural Gas",
  "IG:NATGAS": "Natural Gas",
  "TVC:NATGAS": "Natural Gas",
  "CME_MINI:ES1!": "E-mini S&P 500 Futures",
  "CME_MINI:NQ1!": "E-mini Nasdaq-100 Futures",
  "CBOT_MINI:YM1!": "E-mini Dow Jones Futures",
};
export const yahooDe = (full) => {
  if (YAHOO[full]) return YAHOO[full];
  const [ex, sym] = String(full).split(":");
  const crypto = /mexc|btse|binance|kucoin|okx|bybit|kraken|uniswap|pancake/i.test(ex || "");
  if (crypto) return null;
  if (/OILUSD|WTI|XTIUSD|USOIL|UKOIL/i.test(sym || "")) return /UKOIL|BRENT|XBRUSD/i.test(sym || "") ? "BZ=F" : "CL=F";
  if (/BRENT|XBRUSD/i.test(sym || "")) return "BZ=F";
  if (/NATGAS|NGAS/i.test(sym || "")) return "NG=F";
  return null;
}; // puro p/ testes
