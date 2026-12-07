// Backtest simulado sobre histórico OHLC — reusa bot.js + portfolio.js, ZERO rede no núcleo.
// NÃO é promessa de lucro; mede o comportamento da regra num histórico dado, com custos.
//
// Núcleo puro testado: runBacktest(bars, opts) -> relatório. CLI no fim.
//
// Uso:
//   node scripts/backtest.mjs SYMBOL [--range 3M] [--mode trend|intraday]
//        [--spread 0.1] [--slippage 0.1] [--cash 100000] [--file bars.json]
//   --file: JSON [{t,o,h,l,c,v},...] (ou [{t,o,h,l,c,v}] salvo; c in native unit).
//
// Preço unitário: asset native (BRL p/ B3; USD p/ cripto/EUA) tratado como a moeda
// interna do backtest — não há conversão de FX aqui; compare com buy-and-hold na
// MESMA série. Custos em % aplicados por lado (spread metade + slippage).
import { evaluate, DEFAULT_BOT_CFG, modePreset } from "../public/src/bot.js";
import { newState, buyByValue, sellQty, valuation, MIN_ORDER_BRL, openShort, coverShortQty } from "../public/src/portfolio.js";

// bars: [{t?,o?,h?,l?,c,v?}]. Sem h/l -> = c. Devolve série normalizada.
function normBars(bars) {
  return (bars || [])
    .map((b, i) => {
      const c = Number(Array.isArray(b) ? b[4] : b?.c); // aceita [t,o,h,l,c,v] (formato Binance) ou {c}
      if (!Number.isFinite(c) || c <= 0) return null;
      const o = Number(Array.isArray(b) ? b[1] : b?.o), h = Number(Array.isArray(b) ? b[2] : b?.h), l = Number(Array.isArray(b) ? b[3] : b?.l);
      const t = Array.isArray(b) ? b[0] : b?.t;
      return {
        t: Number.isFinite(Number(t)) ? Number(t) : i,
        o: Number.isFinite(o) && o > 0 ? o : c,
        h: Number.isFinite(h) && h > 0 ? Math.max(h, c) : c,
        l: Number.isFinite(l) && l > 0 ? Math.min(l, c) : c,
        c,
        v: Number(Array.isArray(b) ? b[5] : b?.v) || 0,
      };
    })
    .filter(Boolean);
}

// Simula a estratégia barra a barra sobre `bars`. sym fictício; preço = c da barra.
// Devolve métricas + curva de patrimônio + comparação buy-and-hold (mesmo histórico, mesmos custos).
export function runBacktest(bars, opts = {}) {
  const {
    sym = "SYM",
    cfg = {},
    costs = {},
    initialCash = 100000,
    warmup = 30, // barras mínimas antes de operar (evaluate exige >=30)
  } = opts;
  const B = normBars(bars);
  const COSTS = { spreadPct: Number(costs.spreadPct) || 0, slippagePct: Number(costs.slippagePct) || 0, feePct: Number(costs.feePct) || 0 };
  // cfg.spreadPct/slippagePct/feePct refletem os COSTS (evaluate usa no risk sizing; execução usa COSTS)
  const C = { ...DEFAULT_BOT_CFG, enabled: true, ...cfg, spreadPct: COSTS.spreadPct, slippagePct: COSTS.slippagePct, feePct: COSTS.feePct };
  const state = newState(initialCash);
  const closes = B.map((b) => b.c);
  const highs = B.map((b) => b.h);
  const lows = B.map((b) => b.l);
  const equityCurve = [];
  let lastSellAt = null;
  let maxEquity = initialCash, maxDrawdownPct = 0;

  for (let i = warmup; i < B.length; i++) {
    const bar = B[i];
    const now = bar.t;
    const pos = state.positions[sym] || null;
    if (pos?.qty > 0) pos.peakBRL = Math.max(pos.peakBRL ?? bar.c, bar.c);
    if (pos?.qty < 0) pos.troughBRL = Math.min(pos.troughBRL ?? bar.c, bar.c);
    const equityNow = valuation(state, { [sym]: bar.c }, COSTS).equity;
    const ev = evaluate({
      cfg: C,
      sym,
      closes: closes.slice(0, i + 1),
      highs: highs.slice(0, i + 1),
      lows: lows.slice(0, i + 1),
      priceBRLNow: bar.c,
      position: pos ? { ...pos, qty: Math.abs(pos.qty), short: pos.qty < 0 } : null,
      positionCount: Object.keys(state.positions).length,
      cashBRL: state.cash,
      equityBRL: equityNow,
      classExposureBRL: pos ? Math.abs(pos.qty) * bar.c : 0, // classe única no backtest = a própria posição
      lastSellAt,
      now,
    });

    if (ev.action === "cover" && pos && pos.qty < 0) {
      const shortQty = -pos.qty;
      const qty = Math.min(ev.sellQty ?? shortQty, shortQty);
      const r = coverShortQty(state, sym, qty, bar.c, { cur: "BRL", origin: "bot", reason: ev.reason, at: now }, COSTS);
      if (r.ok) {
        lastSellAt = now;
        if (state.positions[sym] && qty < shortQty) state.positions[sym].taken = true;
      }
    } else if (ev.action === "sell" && pos && pos.qty > 0) {
      const qty = Math.min(ev.sellQty ?? pos.qty, pos.qty);
      const r = sellQty(state, sym, qty, bar.c, { cur: "BRL", origin: "bot", reason: ev.reason, at: now }, COSTS);
      if (r.ok) {
        lastSellAt = now;
        if (state.positions[sym] && qty < pos.qty) state.positions[sym].taken = true;
      }
    } else if ((ev.action === "buy" || ev.action === "short") && state.cash >= MIN_ORDER_BRL) {
      const value = Math.min(ev.valueBRL ?? 0, state.cash);
      if (value >= MIN_ORDER_BRL) {
        if (ev.action === "short") openShort(state, sym, value, bar.c, { cur: "BRL", origin: "bot", reason: ev.reason, at: now }, COSTS);
        else {
          const r = buyByValue(state, sym, value, bar.c, { cur: "BRL", origin: "bot", reason: ev.reason, at: now }, COSTS);
          if (r.ok && ev.bounce) state.positions[sym].bounce = true;
        }
      }
    }

    const eq = valuation(state, { [sym]: bar.c }, COSTS).equity;
    equityCurve.push({ t: now, equity: eq, close: bar.c });
    maxEquity = Math.max(maxEquity, eq);
    if (maxEquity > 0) maxDrawdownPct = Math.max(maxDrawdownPct, ((maxEquity - eq) / maxEquity) * 100);
  }

  // fecha posição aberta no último close p/ patrimônio final comparável
  const last = B[B.length - 1];
  let closeTrade = null;
  if (last && state.positions[sym]?.qty > 0) {
    const r = sellQty(state, sym, state.positions[sym].qty, last.c, { cur: "BRL", origin: "bot", reason: "fim do backtest", at: last.t }, COSTS);
    closeTrade = r.ok ? r.trade : null;
    if (equityCurve.length) equityCurve[equityCurve.length - 1].equity = valuation(state, { [sym]: last.c }, COSTS).equity;
  } else if (last && state.positions[sym]?.qty < 0) {
    const r = coverShortQty(state, sym, -state.positions[sym].qty, last.c, { cur: "BRL", origin: "bot", reason: "fim do backtest", at: last.t }, COSTS);
    closeTrade = r.ok ? r.trade : null;
    if (equityCurve.length) equityCurve[equityCurve.length - 1].equity = valuation(state, { [sym]: last.c }, COSTS).equity;
  }
  const val = valuation(state, last ? { [sym]: last.c } : {}, COSTS);

  // buy-and-hold: tudo no 1º close simulável, mesmo custo por lado, segura até o fim
  let buyHoldReturnPct = null;
  if (last && B.length > warmup) {
    const holdState = newState(initialCash);
    const entryC = B[warmup].c;
    buyByValue(holdState, sym, initialCash, entryC, { cur: "BRL", at: B[warmup].t }, COSTS);
    const holdVal = valuation(holdState, { [sym]: last.c }, COSTS);
    buyHoldReturnPct = ((holdVal.equity - initialCash) / initialCash) * 100;
  }

  return {
    sym,
    bars: B.length,
    trades: state.trades,
    numTrades: state.trades.length,
    numBuys: state.trades.filter((t) => t.side === "buy").length,
    numSells: state.trades.filter((t) => t.side === "sell").length,
    realizedBRL: val.realized,
    finalEquity: val.equity,
    returnPct: ((val.equity - initialCash) / initialCash) * 100,
    maxDrawdownPct,
    buyHoldReturnPct,
    vsBuyHoldPct: buyHoldReturnPct != null ? ((val.equity - initialCash) / initialCash) * 100 - buyHoldReturnPct : null,
    closeTrade,
    equityCurve,
    costs: COSTS,
  };
}

// ---------- CLI ----------
async function main(argv) {
  const args = argv.slice(2);
  const flag = (name, fb) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fb; };
  const sym = args.find((a) => !a.startsWith("--")) || "BTCUSD";
  const mode = flag("mode", "trend");
  const spreadPct = Number(flag("spread", "0.1")) || 0;
  const slippagePct = Number(flag("slippage", "0.1")) || 0;
  const feePct = Number(flag("fee", "0.1")) || 0; // taxa da corretora por lado (Binance spot 0,1%)
  const initialCash = Number(flag("cash", "100000")) || 100000;
  const file = flag("file", null);
  const range = flag("range", modePreset(mode).range);

  let bars;
  if (file) {
    const { readFile } = await import("node:fs/promises");
    bars = JSON.parse(await readFile(file, "utf8"));
  } else {
    const { resolve, hist } = await import("../public/src/providers.js");
    const state = { cls: {}, tok: process.env.BRAPI_TOKEN || "" };
    await resolve(state, sym); // sem classe resolvida o hist não acha a fonte do símbolo
    const pts = await hist({ ...state, range, sel: sym }, sym);
    bars = pts || [];
  }

  const r = runBacktest(bars, { sym, cfg: modePreset(mode), costs: { spreadPct, slippagePct, feePct }, initialCash });
  const pct = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`);
  console.log(`Backtest simulado · ${sym} · ${r.bars} barras · range ${range} · modo ${mode}`);
  console.log(`custo/simulado por lado: spread ${spreadPct}% + slippage ${slippagePct}% + taxa ${feePct}%`);
  console.log(`operações: ${r.numTrades} (${r.numBuys} compras / ${r.numSells} vendas)`);
  console.log(`realizado: ${r.realizedBRL.toFixed(2)} · patrimônio final: ${r.finalEquity.toFixed(2)}`);
  console.log(`retorno: ${pct(r.returnPct)} · max drawdown: ${r.maxDrawdownPct.toFixed(2)}%`);
  console.log(`buy-and-hold: ${pct(r.buyHoldReturnPct)} · vs buy-and-hold: ${pct(r.vsBuyHoldPct)}`);
  console.log("não é promessa de lucro; histórico passado não garante futuro.");
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv).catch((e) => { console.error(e?.message || e); process.exit(1); });
}
