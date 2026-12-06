// Universo inicial do monitor: código de exibição -> ticker (EXCHANGE:CÓDIGO),
// seção e decimais. TV_MAP e DEC derivam daqui (config.js/symbols.js).
// Símbolo novo digitado/buscado não precisa estar aqui: providers.resolve()
// sonda o scanner e guarda em cs-cls.
export const REGISTRY = [
  // Cripto / GERAL
  { code: "BTCUSD", tv: "BINANCE:BTCUSDT", list: "monitor", sec: "GERAL" },
  { code: "ETHUSD", tv: "BINANCE:ETHUSDT", list: "monitor", sec: "GERAL" },
  { code: "SOLUSDT", tv: "BINANCE:SOLUSDT", list: "monitor", sec: "GERAL" },
  { code: "DOGEUSDT", tv: "BINANCE:DOGEUSDT", list: "monitor", sec: "GERAL" },
  { code: "BNBUSDT", tv: "BINANCE:BNBUSDT", list: "monitor", sec: "GERAL" },
  { code: "BTCBRL", tv: "BINANCE:BTCBRL", list: "monitor", sec: "GERAL" },
  { code: "GOLD", tv: "OANDA:XAUUSD", list: "monitor", sec: "GERAL", dec: 3 },
  // B3 / STOCKS
  { code: "PETR4", tv: "BMFBOVESPA:PETR4", list: "monitor", sec: "STOCKS" },
  { code: "VALE3", tv: "BMFBOVESPA:VALE3", list: "monitor", sec: "STOCKS" },
  { code: "ITUB4", tv: "BMFBOVESPA:ITUB4", list: "monitor", sec: "STOCKS" },
  { code: "BBAS3", tv: "BMFBOVESPA:BBAS3", list: "monitor", sec: "STOCKS" },
  { code: "WEGE3", tv: "BMFBOVESPA:WEGE3", list: "monitor", sec: "STOCKS" },
  { code: "MGLU3", tv: "BMFBOVESPA:MGLU3", list: "monitor", sec: "STOCKS" },
  { code: "ABEV3", tv: "BMFBOVESPA:ABEV3", list: "monitor", sec: "STOCKS" },
  { code: "BPAC11", tv: "BMFBOVESPA:BPAC11", list: "monitor", sec: "STOCKS" },
  // EUA / STOCKS
  { code: "AAPL", tv: "NASDAQ:AAPL", list: "monitor", sec: "STOCKS" },
  { code: "MSFT", tv: "NASDAQ:MSFT", list: "monitor", sec: "STOCKS" },
  { code: "NVDA", tv: "NASDAQ:NVDA", list: "monitor", sec: "STOCKS" },
  { code: "AMZN", tv: "NASDAQ:AMZN", list: "monitor", sec: "STOCKS" },
  { code: "GOOGL", tv: "NASDAQ:GOOGL", list: "monitor", sec: "STOCKS" },
  { code: "META", tv: "NASDAQ:META", list: "monitor", sec: "STOCKS" },
  { code: "TSLA", tv: "NASDAQ:TSLA", list: "monitor", sec: "STOCKS" },
  // Índices (só monitor; seguem fora da watchlist padrão)
  { code: "IBOV", tv: "BMFBOVESPA:IBOV", list: "monitor", sec: "ÍNDICES" },
  { code: "SP500", tv: "SP:SPX", list: "monitor", sec: "ÍNDICES" },
];
