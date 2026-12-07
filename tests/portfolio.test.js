import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { newState, buyByValue, sellQty, valuation, priceBRL, realizedOf, currencyOf, execCost, buyPriceBRL, sellPriceBRL, DEFAULT_COSTS, MIN_ORDER_BRL, INITIAL_CASH, addValueBRL, openShort, coverShortQty } from "../public/src/portfolio.js";

describe("currencyOf", () => {
  it("B3 com dígito é BRL; sem cur, o resto é USD; cur explícito manda", () => {
    assert.equal(currencyOf("PETR4", {}), "BRL");
    assert.equal(currencyOf("AAPL", {}), "USD");
    assert.equal(currencyOf("AAPL", { cur: "BRL" }), "BRL");
  });
});

describe("priceBRL", () => {
  it("BRL explícito não converte", () => assert.equal(priceBRL("PETR4", { p: 40, cur: "BRL" }, 5.5), 40));
  it("USD converte pelo fx", () => assert.equal(priceBRL("AAPL", { p: 200, cur: "USD" }, 5.5), 1100));
  it("USD sem fx = null (nada inventado)", () => assert.equal(priceBRL("AAPL", { p: 200, cur: "USD" }, null), null));
  it("sem cur: B3 (dígito) é BRL, resto é USD", () => {
    assert.equal(priceBRL("PETR4", { p: 40 }, null), 40);
    assert.equal(priceBRL("IBOV", { p: 120000 }, null), 120000);
    assert.equal(priceBRL("AAPL", { p: 200 }, 5.5), 1100);
  });
  it("preço inválido = null", () => {
    assert.equal(priceBRL("PETR4", { p: 0 }, 5), null);
    assert.equal(priceBRL("PETR4", null, 5), null);
    assert.equal(priceBRL("PETR4", { p: "x" }, 5), null);
  });
});

describe("compra por valor", () => {
  it("qty = valor/preço, caixa descontado, PM = preço na 1ª compra", () => {
    const s = newState(10000);
    const r = buyByValue(s, "PETR4", 1000, 40);
    assert.equal(r.ok, true);
    assert.equal(r.trade.side, "buy");
    assert.equal(r.trade.qty, 25);
    assert.equal(s.cash, 9000);
    assert.equal(s.positions.PETR4.qty, 25);
    assert.equal(s.positions.PETR4.avgBRL, 40);
    assert.equal(s.positions.PETR4.cur, null);
    assert.ok(s.positions.PETR4.openedAt > 0); // p/ time stop
    assert.equal(s.positions.PETR4.peakBRL, 40); // p/ trailing stop
  });

  it("2ª compra recalcula o preço médio ponderado", () => {
    const s = newState(10000);
    buyByValue(s, "PETR4", 1000, 40); // 25 @ 40
    buyByValue(s, "PETR4", 1000, 60); // +16,666… @ 60
    const pos = s.positions.PETR4;
    assert.ok(Math.abs(pos.qty - 41.66666667) < 1e-6);
    assert.ok(Math.abs(pos.avgBRL - 48) < 1e-9); // 2000 / 41,666…
  });

  it("erro não muta: saldo insuficiente, valor inválido, sem preço", () => {
    const s = newState(500);
    const antes = JSON.stringify(s);
    assert.equal(buyByValue(s, "PETR4", 501, 40).error, "saldo_insuficiente");
    assert.equal(buyByValue(s, "PETR4", 0, 40).error, "valor_invalido");
    assert.equal(buyByValue(s, "PETR4", -1, 40).error, "valor_invalido");
    assert.equal(buyByValue(s, "PETR4", 100, 0).error, "sem_preco");
    assert.equal(JSON.stringify(s), antes);
  });

  it("comprar exatamente o caixa inteiro é permitido", () => {
    const s = newState(1000);
    assert.equal(buyByValue(s, "PETR4", 1000, 40).ok, true);
    assert.equal(s.cash, 0);
  });
});

describe("venda", () => {
  it("realizado = (preço − PM) × qty; PM não muda; caixa volta maior no lucro", () => {
    const s = newState(10000);
    buyByValue(s, "PETR4", 1000, 40);
    const r = sellQty(s, "PETR4", 10, 50);
    assert.equal(r.ok, true);
    assert.equal(r.trade.realizedBRL, 100); // (50−40)×10
    assert.equal(s.cash, 9500); // 9000 + 500
    assert.equal(s.positions.PETR4.qty, 15);
    assert.equal(s.positions.PETR4.avgBRL, 40);
  });

  it("prejuízo realizado negativo; vender tudo remove a posição", () => {
    const s = newState(10000);
    buyByValue(s, "PETR4", 1000, 40);
    const r = sellQty(s, "PETR4", 25, 30);
    assert.equal(r.trade.realizedBRL, -250); // (30−40)×25
    assert.equal(s.positions.PETR4, undefined);
    assert.equal(realizedOf(s), -250);
  });

  it("erros não mutam: sem posição, qty maior que a posição, qty inválida", () => {
    const s = newState(10000);
    buyByValue(s, "PETR4", 1000, 40);
    const antes = JSON.stringify(s);
    assert.equal(sellQty(s, "VALE3", 1, 10).error, "posicao_insuficiente");
    assert.equal(sellQty(s, "PETR4", 26, 10).error, "posicao_insuficiente");
    assert.equal(sellQty(s, "PETR4", 0, 10).error, "quantidade_invalida");
    assert.equal(sellQty(s, "PETR4", 1, 0).error, "sem_preco");
    assert.equal(JSON.stringify(s), antes);
  });
});

describe("valuation", () => {
  it("patrimônio = caixa + posições a mercado; total vs saldo inicial", () => {
    const s = newState(10000);
    buyByValue(s, "PETR4", 1000, 40); // 25 @ 40, caixa 9000
    sellQty(s, "PETR4", 5, 44); // realizado +20, caixa 9220, restam 20
    const v = valuation(s, { PETR4: 48 });
    assert.equal(v.cash, 9220);
    assert.equal(v.invested, 960); // 20 × 48
    assert.equal(v.equity, 10180);
    assert.equal(v.realized, 20);
    assert.equal(v.unrealized, 160); // (48−40) × 20
    assert.equal(v.totalPnl, 180);
    assert.equal(v.priced, true);
  });

  it("posição sem preço: pnl null (nunca 0) e priced=false", () => {
    const s = newState(INITIAL_CASH);
    buyByValue(s, "PETR4", 1000, 40);
    const v = valuation(s, {});
    assert.equal(v.rows[0].pnlBRL, null);
    assert.equal(v.rows[0].pnlPct, null);
    assert.equal(v.priced, false);
  });

  it("carteira vazia: patrimônio = caixa, P&L zero", () => {
    const v = valuation(newState(100000), {});
    assert.equal(v.equity, 100000);
    assert.equal(v.totalPnl, 0);
    assert.equal(v.rows.length, 0);
  });
});

describe("custos de execução simulados (spread + slippage)", () => {
  it("zero-cost compatibility: sem costs, idêntico ao mercado perfeito", () => {
    assert.deepEqual(DEFAULT_COSTS, { spreadPct: 0, slippagePct: 0, feePct: 0 });
    assert.equal(execCost(), 0);
    assert.equal(buyPriceBRL(100), 100);
    assert.equal(sellPriceBRL(100), 100);
    const a = newState(10000), b = newState(10000);
    buyByValue(a, "X", 1000, 40);
    buyByValue(b, "X", 1000, 40, {}, {});
    assert.equal(a.positions.X.qty, b.positions.X.qty);
    assert.equal(a.positions.X.avgBRL, b.positions.X.avgBRL);
  });
  it("execCost: metade do spread + slippage por lado", () => {
    assert.ok(Math.abs(execCost({ spreadPct: 1, slippagePct: 0.5 }) - 0.01) < 1e-12); // 0.5%+0.5%
    assert.ok(Math.abs(buyPriceBRL(100, { spreadPct: 1, slippagePct: 0.5 }) - 101) < 1e-9);
    assert.ok(Math.abs(sellPriceBRL(100, { spreadPct: 1, slippagePct: 0.5 }) - 99) < 1e-9);
    assert.equal(execCost({ spreadPct: -5, slippagePct: -5 }), 0); // nunca negativo
  });
  it("compra com custo: qty efetiva cai, PM sobe, caixa sai pelo valor pedido", () => {
    const s = newState(10000);
    const r = buyByValue(s, "X", 1000, 40, {}, { spreadPct: 1, slippagePct: 0.5 }); // exec=40,3
    assert.equal(r.ok, true);
    assert.equal(s.cash, 9000); // sai 1000
    const exec = 40 * 1.01; // metade spread(0,5%) + slippage(0,5%) = 1%
    assert.ok(Math.abs(s.positions.X.qty - 1000 / exec) < 1e-6);
    assert.ok(Math.abs(s.positions.X.avgBRL - exec) < 1e-6); // PM=total gasto/qty
    assert.ok(Math.abs(r.trade.execPriceBRL - exec) < 1e-9);
    assert.ok(Math.abs(r.trade.valueBRL - 1000) < 1e-6); // valor efetivo = valor pedido na compra
  });
  it("venda com custo: proceeds efetivos caem e realizado reflete o round trip", () => {
    const s = newState(10000);
    buyByValue(s, "X", 1000, 40); // avg=40, qty=25
    const r = sellQty(s, "X", 25, 44, {}, { spreadPct: 1, slippagePct: 0.5 }); // exec=43,56 (1%)
    assert.equal(r.ok, true);
    const exec = 44 * 0.99;
    assert.ok(Math.abs(r.trade.execPriceBRL - exec) < 1e-9);
    assert.ok(Math.abs(s.cash - (9000 + 25 * exec)) < 1e-6);
    assert.ok(Math.abs(r.trade.realizedBRL - (25 * exec - 1000)) < 1e-6); // PM=40,qty=25
  });
  it("venda parcial com custo preserva o resto + campos extras; PM não muda", () => {
    const s = newState(10000);
    buyByValue(s, "X", 1000, 40);
    const avg = s.positions.X.avgBRL, openedAt = s.positions.X.openedAt;
    sellQty(s, "X", 10, 44, {}, { spreadPct: 1 });
    assert.ok(Math.abs(s.positions.X.qty - 15) < 1e-9);
    assert.equal(s.positions.X.avgBRL, avg);
    assert.equal(s.positions.X.openedAt, openedAt);
  });
  it("valuation com custo marca valor de liquidação; zero default inalterado", () => {
    const s = newState(1000);
    buyByValue(s, "X", 1000, 100); // qty=10, avg=100
    const plain = valuation(s, { X: 110 });
    const withCost = valuation(s, { X: 110 }, { spreadPct: 1, slippagePct: 0.5 }); // mark=108,9
    assert.equal(plain.rows[0].valueBRL, 1100);
    assert.ok(Math.abs(withCost.rows[0].markBRL - 108.9) < 1e-9);
    assert.ok(withCost.rows[0].valueBRL < plain.rows[0].valueBRL);
    assert.ok(withCost.totalPnl < plain.totalPnl); // P&L reflete custo
    assert.ok(withCost.equity < plain.equity);
  });
});

describe("addValueBRL (Aumentar posição por %)", () => {
  it("% do valor atual, com piso MIN_ORDER_BRL e `raw` preservando o pedido", () => {
    assert.deepEqual(addValueBRL(1000, 10), { raw: 100, value: 100 });
    assert.deepEqual(addValueBRL(10000, 10), { raw: 1000, value: 1000 });
    const small = addValueBRL(50, 10); // abaixo do piso: compra o mínimo, mas raw avisa
    assert.equal(small.raw, 5);
    assert.equal(small.value, MIN_ORDER_BRL);
  });
  it("pct/valor inválido = raw 0, value no piso (nunca negativo)", () => {
    for (const pct of [0, -10, NaN, null, undefined]) {
      const v = addValueBRL(1000, pct);
      assert.equal(v.raw, 0);
      assert.equal(v.value, MIN_ORDER_BRL);
    }
    assert.deepEqual(addValueBRL(null, 10), { raw: 0, value: MIN_ORDER_BRL });
  });
});

describe("short (venda a descoberto)", () => {
  it("abre short: caixa recebe a venda, posição fica negativa, PM = preço efetivo", () => {
    const s = newState(10000);
    const r = openShort(s, "X", 1000, 100, { cur: "BRL" });
    assert.ok(r.ok);
    assert.ok(s.positions.X.qty < 0);
    assert.ok(Math.abs(-s.positions.X.qty * 100 - 1000) < 1e-9);
    assert.ok(Math.abs(s.cash - 11000) < 1e-9);
    assert.equal(r.trade.short, true);
  });
  it("cobre: realizado = (PM − recompra) × qty; posição some; caixa desconta", () => {
    const s = newState(10000);
    openShort(s, "X", 1000, 100);
    const cashAfterOpen = s.cash;
    const r = coverShortQty(s, "X", -s.positions.X.qty, 90);
    assert.ok(r.ok);
    assert.equal(s.positions.X, undefined);
    assert.ok(Math.abs(r.trade.realizedBRL - 100) < 1e-9); // (100−90)×10
    assert.ok(Math.abs(s.cash - (cashAfterOpen - 900)) < 1e-9);
    assert.equal(s.trades.at(-1).short, true);
    assert.ok(Math.abs(realizedOf(s) - 100) < 1e-9); // realizado soma cobertura
  });
  it("cobertura parcial preserva o resto e o PM", () => {
    const s = newState(10000);
    openShort(s, "X", 1000, 100);
    const avg = s.positions.X.avgBRL;
    coverShortQty(s, "X", 4, 100);
    assert.ok(Math.abs(s.positions.X.qty + 6) < 1e-9);
    assert.equal(s.positions.X.avgBRL, avg);
  });
  it("valuation marca short como passivo; patrimônio = caixa − dívida", () => {
    const s = newState(10000);
    openShort(s, "X", 1000, 100);
    const v = valuation(s, { X: 100 });
    assert.equal(v.rows[0].short, true);
    assert.ok(v.rows[0].valueBRL < 0);
    assert.ok(Math.abs(v.equity - 10000) < 1e-6); // sem custo: abre e marca no mesmo preço
    assert.ok(valuation(s, { X: 110 }).equity < v.equity); // preço subiu: short perde
    assert.ok(valuation(s, { X: 90 }).equity > v.equity); // caiu: short ganha
    assert.ok(Math.abs(v.committed - Math.abs(s.positions.X.qty) * s.positions.X.avgBRL) < 1e-9);
    assert.equal(valuation(s, { X: 50 }).committed, v.committed); // a custo: não muda com o preço
  });
  it("guardas: não compra com short aberto, não vende short, não cobre sem short", () => {
    const s = newState(10000);
    openShort(s, "X", 1000, 100);
    assert.equal(buyByValue(s, "X", 500, 100).error, "posicao_vendida");
    assert.equal(sellQty(s, "X", 1, 100).error, "posicao_vendida");
    assert.equal(coverShortQty(newState(10000), "X", 1, 100).error, "sem_posicao_vendida");
    assert.equal(coverShortQty(s, "X", -s.positions.X.qty, 100).ok, true);
    assert.equal(openShort(s, "X", 1000, 100).ok, true); // sem posição, abre de novo
    buyByValue(s, "Y", 500, 50);
    assert.equal(openShort(s, "Y", 500, 50).error, "posicao_aberta");
  });
  it("taxa entra no PM do short e no realizado", () => {
    const s = newState(10000);
    const costs = { feePct: 0.1 };
    openShort(s, "X", 1000, 100, {}, costs);
    assert.ok(s.positions.X.avgBRL < 100); // vendeu com custo: recebeu menos por unidade
    const r = coverShortQty(s, "X", -s.positions.X.qty, 100, {}, costs);
    assert.ok(r.trade.realizedBRL < 0); // recompra mais caro + custo dos dois lados
  });
});

describe("short sem caixa p/ cobrir", () => {
  it("cobertura usa margem (caixa negativo) em vez de travar o stop", () => {
    const s = newState(1000);
    openShort(s, "X", 1000, 100);
    s.cash = 0; // caixa gasto em outra posição
    const r = coverShortQty(s, "X", -s.positions.X.qty, 110); // preço subiu: recompra custa mais
    assert.ok(r.ok, r.error);
    assert.equal(s.positions.X, undefined);
    assert.ok(s.cash < 0);
    assert.ok(r.trade.realizedBRL < 0);
  });
});

describe("quantidade mínima arredondada", () => {
  it("fração abaixo de 1e-8 é recusada sem mutar caixa nem criar trade qty=0", () => {
    const s = newState(1000);
    buyByValue(s, "X", 100, 100);
    const cash = s.cash, qty = s.positions.X.qty, trades = s.trades.length;
    assert.equal(sellQty(s, "X", 1e-9, 100).error, "quantidade_invalida");
    assert.equal(s.cash, cash);
    assert.equal(s.positions.X.qty, qty);
    assert.equal(s.trades.length, trades);
    const t = newState(1000);
    openShort(t, "X", 100, 100);
    assert.equal(coverShortQty(t, "X", 1e-9, 100).error, "quantidade_invalida");
  });
});
