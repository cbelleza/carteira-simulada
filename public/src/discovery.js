// Carteira oportunista: descobre ativos no scanner público do TradingView
// (mesma fonte/CSP das cotações). Puro: pickUniverse(rows, market) filtra e limita; o fetch fica à parte.
import { TV, TV_COLS } from "./config.js";

// Um mercado por carteira recomendada. "all" = três mercados, teto por mercado.
export const WATCH_PRESETS = {
  crypto: { label: "Cripto 24h", counts: { crypto: 10 } },
  b3: { label: "B3", counts: { brazil: 10 } },
  us: { label: "EUA", counts: { america: 10 } },
  all: { label: "Mista (cripto + B3 + EUA)", counts: { crypto: 8, brazil: 6, america: 4 } },
};
export const universeFor = (market) => WATCH_PRESETS[market] ? market : "all";

// Posições abertas nunca saem do monitor (precisam de cotação para marcar/fechar).
// O resto da lista é substituído pela descoberta do mercado. Puro e testado.
export function composeWatchlist(discovered = [], positions = {}) {
  const held = Object.keys(positions || {}).filter((s) => positions[s]?.qty !== 0);
  return [...new Set([...held, ...(discovered || [])])];
}

// Uma moeda conhecida por base: aceita par USDT/USD, tira stablecoins, alavancados,
// perpétuos e duplicados (WBTC/WETH são a mesma aposta de BTC/ETH).
const QUOTE = /(USDT|USD)$/;
const baseOf = (s) => s.replace(QUOTE, "").replace(/^W(BTC|ETH)$/, "$1");
const STABLES = new Set(["USDT", "USDC", "FDUSD", "TUSD", "BUSD", "DAI", "USDP", "USDD", "PYUSD", "USD1"]);
const LEVERAGED = /(UP|DOWN|BULL|BEAR|3L|3S|5L|5S|PERP)USDT$/;

const cryptoOk = (s) => /^[A-Z0-9]+(USDT|USD)$/.test(s) && !STABLES.has(baseOf(s)) && !LEVERAGED.test(s);
const brazilOk = (s) => /^[A-Z]{3,4}[3-6]$/.test(s);
// EUA: ticker curto, preço acima de US$ 5 e sem ETF/fundo (o volume deles domina o ranking).
const americaOk = (s, row) =>
  /^[A-Z]{1,5}$/.test(s) && Number(row?.d?.[2]) > 5 && !/ETF|Trust|Fund|ETN/i.test(String(row?.d?.[1] || ""));

// rows = data do scanner ({s, d:[name, description, close, change, volume]}); já vêm por volume.
// `market` escolhe a carteira (WATCH_PRESETS); padrão = mista.
export function pickUniverse({ crypto = [], brazil = [], america = [] } = {}, market = "all") {
  const counts = (WATCH_PRESETS[universeFor(market)] || WATCH_PRESETS.all).counts;
  const pick = (rows, ok, n, key = (s) => s) => {
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      const s = String(r?.d?.[0] || "");
      if (!ok(s, r) || seen.has(key(s))) continue;
      seen.add(key(s));
      out.push(s);
      if (out.length >= n) break;
    }
    return out;
  };
  return [...new Set([
    ...(counts.crypto ? pick(crypto, cryptoOk, counts.crypto, baseOf) : []),
    ...(counts.brazil ? pick(brazil, brazilOk, counts.brazil) : []),
    ...(counts.america ? pick(america, americaOk, counts.america) : []),
  ])];
}

const scanBody = (extra) => ({
  options: { lang: "pt" },
  symbols: { query: { types: [] }, tickers: [] },
  columns: ["name", "description", "close", "change", "volume"],
  sort: { sortBy: "volume", sortOrder: "desc" },
  range: [0, 60],
  ...extra,
});
const SCANS = {
  crypto: {
    url: `${TV}/crypto/scan`,
    // ordena por valor de mercado (não volume): volume puxa meme/poeira; market cap puxa moeda conhecida
    body: scanBody({
      filter: [{ left: "exchange", operation: "equal", right: "BINANCE" }],
      markets: ["crypto"],
      columns: [...TV_COLS, "volume", "market_cap_calc"],
      sort: { sortBy: "market_cap_calc", sortOrder: "desc" },
    }),
  },
  brazil: { url: `${TV}/brazil/scan`, body: scanBody({ markets: ["brazil"] }) },
  america: { url: `${TV}/america/scan`, body: scanBody({ filter: [{ left: "exchange", operation: "in_range", right: ["NASDAQ", "NYSE"] }], markets: ["america"] }) },
};

// Só consulta os mercados da carteira escolhida; erro num mercado esvazia aquele mercado.
// Devolve lista de símbolos ou null se nada veio (chamador usa o monitor padrão).
export async function discoverWatchlist(market = "all", fetchImpl = fetch) {
  const preset = WATCH_PRESETS[universeFor(market)] || WATCH_PRESETS.all;
  const keys = Object.keys(preset.counts);
  const one = async (k) => {
    try {
      const r = await fetchImpl(SCANS[k].url, {
        method: "POST",
        headers: { "Content-Type": "text/plain" }, // CORS-safelisted, igual às cotações
        body: JSON.stringify(SCANS[k].body),
        signal: AbortSignal.timeout(15000), // sem prazo, scanner pendurado trava a rodada/boot
      });
      if (!r.ok) return [];
      return (await r.json())?.data || [];
    } catch {
      return [];
    }
  };
  const rows = await Promise.all(keys.map(one));
  const byKey = Object.fromEntries(keys.map((k, i) => [k, rows[i]]));
  const list = pickUniverse(byKey, market);
  return list.length ? list : null;
}
