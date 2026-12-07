import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runBacktest } from "../scripts/backtest.mjs";

// tendência de alta limpa, h/l ±0,5 em torno do close
function uptrendBars(n = 120, start = 100) {
  const out = [];
  let c = start;
  for (let i = 0; i < n; i++) {
    c += (i % 7 === 0 ? -1.2 : 0.5);
    out.push({ t: 1_000_000 + i * 864e5, o: c - 0.2, h: c + 0.5, l: c - 0.5, c, v: 1000 });
  }
  return out;
}
// tendência de baixa
function downtrendBars(n = 120, start = 200) {
  const out = [];
  let c = start;
  for (let i = 0; i < n; i++) {
    c += (i % 7 === 0 ? 1.2 : -0.5);
    out.push({ t: 1_000_000 + i * 864e5, o: c + 0.2, h: c + 0.5, l: c - 0.5, c, v: 1000 });
  }
  return out;
}

describe("backtest", () => {
  it("simula barra a barra reusando evaluate + portfolio; fecha posição no fim", () => {
    const r = runBacktest(uptrendBars(), { sym: "X", initialCash: 100000 });
    assert.ok(r.bars >= 120);
    assert.ok(r.numTrades >= 1, `numTrades=${r.numTrades}`);
    assert.ok(r.numBuys >= 1);
    assert.equal(typeof r.returnPct, "number");
    assert.ok(r.maxDrawdownPct >= 0);
    assert.ok(r.maxDrawdownPct <= 100);
    assert.ok(Array.isArray(r.equityCurve) && r.equityCurve.length > 0);
    // não deixa posição aberta no fim (comparável ao buy-and-hold)
    assert.ok(r.closeTrade || r.trades[r.trades.length - 1].side === "sell");
  });
  it("compara com buy-and-hold na mesma série", () => {
    const r = runBacktest(uptrendBars(), { initialCash: 100000 });
    assert.equal(typeof r.buyHoldReturnPct, "number");
    assert.equal(typeof r.vsBuyHoldPct, "number");
    assert.ok(Math.abs(r.returnPct - r.buyHoldReturnPct - r.vsBuyHoldPct) < 1e-6);
  });
  it("custos (spread/slippage) nunca melhoram o resultado vs custo zero", () => {
    const bars = uptrendBars();
    const free = runBacktest(bars, { initialCash: 100000, costs: { spreadPct: 0, slippagePct: 0 } });
    const costly = runBacktest(bars, { initialCash: 100000, costs: { spreadPct: 1, slippagePct: 0.5 } });
    assert.ok(costly.finalEquity <= free.finalEquity + 1e-6, `free=${free.finalEquity} costly=${costly.finalEquity}`);
    assert.ok(costly.buyHoldReturnPct <= free.buyHoldReturnPct + 1e-6);
    assert.equal(costly.costs.spreadPct, 1);
    assert.equal(costly.costs.slippagePct, 0.5);
  });
  it("tendência de baixa abre short (não compra) e cobre no fim", () => {
    const r = runBacktest(downtrendBars(), { initialCash: 100000 });
    assert.ok(!r.trades.some((t) => t.side === "buy" && !t.short), "não abre posição comprada");
    assert.ok(r.trades.some((t) => t.side === "sell" && t.short), "abre short");
    assert.ok(r.trades.some((t) => t.side === "buy" && t.short), "cobre");
  });
  it("shortEnabled=false não abre short em baixa", () => {
    const r = runBacktest(downtrendBars(), { initialCash: 100000, cfg: { shortEnabled: false } });
    assert.ok(!r.trades.some((t) => t.short));
  });
  it("histórico curto = sem operação, nada inventado", () => {
    const r = runBacktest(uptrendBars(10), { initialCash: 100000 });
    assert.equal(r.numTrades, 0);
    assert.equal(r.finalEquity, 100000);
    assert.equal(r.buyHoldReturnPct, null);
  });
  it("aceita formato Binance [t,o,h,l,c,v] e barras sem h/l", () => {
    const bars = uptrendBars(80).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]);
    const r = runBacktest(bars, { initialCash: 50000 });
    assert.ok(r.numTrades >= 0);
    const noHL = runBacktest(uptrendBars(80).map((b) => ({ t: b.t, c: b.c })), { initialCash: 50000 });
    assert.ok(Number.isFinite(noHL.finalEquity));
  });
});
