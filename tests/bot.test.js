import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluate, sma, rsi, retPct, volatilityPct, atrPct, reasonBucket, autoOrderBRL, riskOrderBRL, modePreset, BOT_MODES, DEFAULT_BOT_CFG, regimeOf, orderBuys, orderSells } from "../public/src/bot.js";
import { MIN_ORDER_BRL } from "../public/src/portfolio.js";

// Série de tendência de alta com respiros: +0,6 em 6 de 7 barras, −2,4 na 7ª.
// Sobe no conjunto, RSI fica na zona 50–65 e a volatilidade é baixa.
function uptrend(n = 80, start = 100) {
  const out = [start];
  for (let i = 1; i < n; i++) out.push(out[i - 1] + (i % 7 === 0 ? -2.4 : 0.6));
  return out;
}
// Série de queda: espelho da de alta (mais inclinada: ret20 precisa passar do corte de entrada).
function downtrend(n = 80, start = 200) {
  const out = [start];
  for (let i = 1; i < n; i++) out.push(out[i - 1] + (i % 7 === 0 ? 3.6 : -0.9));
  return out;
}
const base = { position: null, positionCount: 0, cashBRL: 50000, lastSellAt: null, now: 1000000000 };

describe("indicadores", () => {
  it("sma: média das últimas n; null sem barras bastas", () => {
    assert.equal(sma([1, 2, 3, 4], 2), 3.5);
    assert.equal(sma([1, 2], 9), null);
  });
  it("rsi: série alternada fica perto de 50; null sem 15 barras", () => {
    const cs = Array.from({ length: 30 }, (_, i) => 100 + (i % 2 ? 1 : -1));
    const v = rsi(cs, 14);
    assert.ok(v > 35 && v < 65, `rsi=${v}`);
    assert.equal(rsi([1, 2, 3], 14), null);
    assert.equal(rsi(Array(30).fill(100), 14), null);
  });
  it("retPct e volatilidade com janela curta = null", () => {
    assert.equal(retPct([100, 110], 20), null);
    assert.equal(volatilityPct([100, 101], 20), null);
    assert.ok(Math.abs(retPct(uptrend(), 20)) > 0);
  });
});

describe("resumo da rodada", () => {
  it("agrupa motivos em buckets curtos", () => {
    assert.equal(reasonBucket("pregão fechado (Fim de semana)"), "Pregão fechado");
    assert.equal(reasonBucket("fora do filtro (B3)"), "Fora do filtro");
    assert.equal(reasonBucket("cotação ausente/antiga"), "Sem cotação fresca");
    assert.equal(reasonBucket("sem histórico gratuito"), "Sem histórico");
    assert.equal(reasonBucket("limite de posições do robô"), "Limite de posições");
    assert.equal(reasonBucket("cooldown pós-venda"), "Cooldown");
    assert.equal(reasonBucket("regime de baixa (repique desligado)"), "Regime de baixa");
    assert.equal(reasonBucket("repique concluído (MM21/RSI normalizou)"), "Repique em baixa");
    assert.equal(reasonBucket("caixa insuficiente p/ ordem mínima"), "Caixa baixo");
    assert.equal(reasonBucket("sem tendência de alta (MM9 × MM21)"), "Sem sinal de entrada");
    assert.equal(reasonBucket("posição mantida (+1,2%)"), "Posição mantida");
    assert.equal(reasonBucket("tendência de alta · retorno 20b +3%"), "Outros");
  });
});

describe("configuração", () => {
  it("default cobre todas as classes e o filtro não muda a decisão pura", () => {
    assert.deepEqual(DEFAULT_BOT_CFG.markets, ["crypto", "b3", "us", "cfd", "unknown"]);
    assert.equal(DEFAULT_BOT_CFG.enabled, false);
    assert.equal(DEFAULT_BOT_CFG.intervalSec, 60);
    assert.equal(DEFAULT_BOT_CFG.mode, "trend");
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, cfg: { markets: ["crypto"] } });
    assert.equal(ev.action, "buy");
  });
});

describe("estratégia", () => {
  it("presets: tendência usa 3M, intraday usa 1D com risco curto", () => {
    assert.deepEqual(BOT_MODES, ["trend", "intraday"]);
    assert.equal(modePreset("trend").range, "3M");
    assert.equal(modePreset("intraday").range, "1D");
    assert.ok(modePreset("intraday").stopPct < modePreset("trend").stopPct);
    assert.equal(modePreset("desconhecida").range, "3M");
  });
});

describe("ATR-14", () => {
  it("TR=2 em série plana com ±1 -> 2% do último close", () => {
    const c = Array(40).fill(100);
    const h = c.map(() => 101), l = c.map(() => 99);
    assert.ok(Math.abs(atrPct(c, h, l, 14) - 2) < 1e-9);
  });
  it("null sem h/l ou barras bastas; nada inventado", () => {
    const c = Array(40).fill(100);
    assert.equal(atrPct(c, null, null), null);
    assert.equal(atrPct([100, 101], [101, 102], [99, 100]), null);
  });
  it("evaluate expõe indicators.atrPct quando há highs/lows", () => {
    const cs = Array(40).fill(100);
    const ev = evaluate({ ...base, closes: cs, highs: cs.map(() => 100.5), lows: cs.map(() => 99.5), priceBRLNow: 100 });
    assert.ok(Math.abs(ev.indicators.atrPct - 1) < 1e-9, `atrPct=${ev.indicators.atrPct}`);
  });
});

describe("risco por operação", () => {
  it("order = risco% patrimônio ÷ distância-stop; caps por ordem/classe/caixa; piso MIN_ORDER", () => {
    assert.equal(riskOrderBRL({ equityBRL: 100000, cashBRL: 100000, riskPct: 1, stopPct: 8 }), 12500); // 1% risco / 8% stop = 12,5% ordem
    assert.equal(riskOrderBRL({ equityBRL: 100000, cashBRL: 100000, riskPct: 1, stopPct: 2 }), 25000); // stop apertado -> ordem maior, cap 25%
    assert.equal(riskOrderBRL({ equityBRL: 100000, cashBRL: 100000, riskPct: 10, stopPct: 2 }), 25000); // cap maxOrderPct=25
    assert.equal(riskOrderBRL({ equityBRL: 100000, cashBRL: 100000, riskPct: 10, stopPct: 2, maxOrderPct: 10 }), 10000);
    assert.equal(riskOrderBRL({ equityBRL: 100000, cashBRL: 100000, riskPct: 1, stopPct: 8, classExposureBRL: 29500, maxClassPct: 30 }), 500); // room da classe
    assert.equal(riskOrderBRL({ equityBRL: 100000, cashBRL: 50, riskPct: 1, stopPct: 8 }), 50); // cap caixa
    assert.equal(riskOrderBRL({ equityBRL: 1000, cashBRL: 1000, riskPct: 1, stopPct: 8 }), 125); // piso MIN_ORDER vs cap
  });
  it("cap maxClassPct por classe bloqueia ordem quando classe já cheia", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, equityBRL: 10000, classExposureBRL: 9990, cfg: { maxClassPct: 30 } });
    assert.equal(ev.action, "hold");
    assert.match(ev.reason, /caixa insuficiente/);
  });
  it("riskPct>0 dimensiona pela distância do stop", () => {
    const tight = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, equityBRL: 100000, cashBRL: 100000, cfg: { riskPct: 1, stopPct: 2, maxVolPct: 100 } });
    const wide = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, equityBRL: 100000, cashBRL: 100000, cfg: { riskPct: 1, stopPct: 20, maxVolPct: 100 } });
    assert.equal(tight.action, "buy");
    assert.equal(wide.action, "buy");
    assert.ok(tight.valueBRL >= wide.valueBRL, `tight=${tight.valueBRL} wide=${wide.valueBRL}`); // stop apertado -> ordem maior (com caps)
  });
});

describe("ordem automática", () => {
  it("5% do caixa, ajuste por retorno/volatilidade, piso e teto", () => {
    assert.equal(autoOrderBRL({ cashBRL: 100000, ret20: 0, vol: 0, maxVolPct: 6 }), 5000);
    assert.equal(autoOrderBRL({ cashBRL: 100000, ret20: 10, vol: 0, maxVolPct: 6 }), 7500);
    assert.equal(autoOrderBRL({ cashBRL: 100000, ret20: 0, vol: 6, maxVolPct: 6 }), 1250);
    assert.equal(autoOrderBRL({ cashBRL: 50, ret20: 10, vol: 0, maxVolPct: 6 }), 50);
  });
});

describe("entrada", () => {
  it("tendência de alta + momentum + RSI ok = compra com ordem automática", () => {
    const cs = uptrend();
    const ev = evaluate({ ...base, closes: cs, priceBRLNow: 120, cfg: DEFAULT_BOT_CFG });
    assert.equal(ev.action, "buy", ev.reason);
    assert.ok(ev.valueBRL >= MIN_ORDER_BRL && ev.valueBRL <= base.cashBRL);
    assert.ok(ev.indicators.smaFast > ev.indicators.smaSlow);
  });

  it("score ranqueia tendência de alta acima de baixa", () => {
    const up = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120 });
    const down = evaluate({ ...base, closes: downtrend(), priceBRLNow: 90 });
    assert.ok(up.score > down.score, `${up.score} > ${down.score}`);
  });

  it("ordem respeita o caixa e a ordem mínima", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, cashBRL: 1000 });
    assert.equal(ev.action, "buy");
    assert.ok(ev.valueBRL >= MIN_ORDER_BRL && ev.valueBRL <= 1000, `valueBRL=${ev.valueBRL}`);
  });
  it("riskPct=0 volta ao sizing automático 5% caixa", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, cashBRL: 1000, cfg: { riskPct: 0 } });
    assert.equal(ev.action, "buy");
    assert.equal(ev.valueBRL, MIN_ORDER_BRL); // 5% de 1000=50, piso MIN_ORDER_BRL=100, teto caixa=1000
  });
  it("taxa da corretora (feePct) entra no risco: mesma entrada, ordem menor", () => {
    const a = evaluate({ ...base, closes: uptrend(), priceBRLNow: 105, cfg: { feePct: 0 } });
    const b = evaluate({ ...base, closes: uptrend(), priceBRLNow: 105, cfg: { feePct: 1 } });
    assert.equal(a.action, "buy");
    assert.equal(b.action, "buy");
    assert.ok(b.valueBRL < a.valueBRL, `sem taxa ${a.valueBRL} vs com taxa ${b.valueBRL}`);
  });

  it("tendência de baixa = short (sem repique)", () => {
    const ev = evaluate({ ...base, closes: downtrend(), priceBRLNow: 90 });
    assert.equal(ev.action, "short");
    assert.match(ev.reason, /tendência de baixa/);
  });

  it("portões de entrada: retorno fraco ou sinal esticado não entram (long e short)", () => {
    // alta fraca: ret20 ~+1,4% < minRet20Pct — tendência existe, momentum não paga o custo
    const fraco = Array.from({ length: 80 }, (_, i) => 100 + i * 0.08);
    const evFraco = evaluate({ ...base, closes: fraco, priceBRLNow: fraco.at(-1) });
    assert.equal(evFraco.action, "hold");
    assert.match(evFraco.reason, /momentum/);
    // esticado: vol liberada por cfg, mas preço 20% acima da MM21 — não persegue
    const csVol = Array.from({ length: 60 }, (_, i) => 100 + i * 3 + (i % 2 ? 22 : -22));
    const evEsticado = evaluate({ ...base, closes: csVol, priceBRLNow: 400, cfg: { maxVolPct: 100 } });
    assert.equal(evEsticado.action, "hold");
    assert.match(evEsticado.reason, /esticado/);
    // espelho short: queda vertical já capitulou (dist < -15% da MM21) — não vende o fundo
    const csDown = Array.from({ length: 80 }, (_, i) => 600 - i * 6);
    const evDown = evaluate({ ...base, closes: csDown, priceBRLNow: csDown.at(-1) });
    assert.equal(evDown.action, "hold");
    assert.match(evDown.reason, /esticado/);
  });

  it("regime de baixa opera repique: RSI cruza 30 + preço na MM9 compra", () => {
    const cs = [];
    for (let i = 0; i < 80; i++) cs.push(200 - i); // 200..121, regime de baixa
    cs.push(123, 125, 127); // RSI sai de <30 e o preço recupera a MM9
    assert.equal(regimeOf(cs), "down");
    assert.ok(rsi(cs.slice(0, -1), 14) < 30 && rsi(cs, 14) >= 30, `rsi=${rsi(cs, 14)}`);
    const ev = evaluate({ ...base, closes: cs, priceBRLNow: cs[cs.length - 1], cfg: { bounceEnabled: true } });
    assert.equal(ev.action, "buy", ev.reason);
    assert.match(ev.reason, /repique/);
    assert.equal(ev.bounce, true);
    // repique é opt-in: com o padrão, regime de baixa abre short
    assert.equal(evaluate({ ...base, closes: cs, priceBRLNow: cs[cs.length - 1] }).action, "short");
  });

  it("bounce ligado sem cruzamento na barra não abre short (troca, não soma)", () => {
    const cs = [];
    for (let i = 0; i < 80; i++) cs.push(200 - i); // 200..121, regime de baixa
    cs.push(122, 125, 127, 126, 124); // cruzou 2 barras atrás; agora RSI já caiu de novo sem virada nova
    assert.equal(regimeOf(cs), "down");
    const ev = evaluate({ ...base, closes: cs, priceBRLNow: cs[cs.length - 1], cfg: { bounceEnabled: true } });
    assert.equal(ev.action, "hold", ev.reason);
    assert.match(ev.reason, /aguardando virada/);
    assert.equal(evaluate({ ...base, closes: cs, priceBRLNow: cs[cs.length - 1] }).action, "short");
  });

  it("histórico curto ou sem cotação = hold (nada inventado)", () => {
    assert.equal(evaluate({ ...base, closes: [1, 2, 3], priceBRLNow: 10 }).action, "hold");
    assert.equal(evaluate({ ...base, closes: uptrend(), priceBRLNow: null }).action, "hold");
  });

  it("limite de posições e cooldown bloqueiam a compra", () => {
    const now = 1000000000;
    const over = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, positionCount: 20, cfg: { maxPositions: 20 }, now });
    assert.equal(over.action, "hold");
    assert.match(over.reason, /limite de posições/);
    // padrão automático (0): sem teto fixo; caps de risco/caixa/classe decidem
    const auto = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, positionCount: 20, now });
    assert.equal(auto.action, "buy", auto.reason);
    const cool = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, lastSellAt: now - 5 * 60000, now });
    assert.equal(cool.action, "hold");
    assert.match(cool.reason, /cooldown/);
    const afterCool = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, lastSellAt: now - 61 * 60000, now });
    assert.equal(afterCool.action, "buy", afterCool.reason);
  });

  it("RSI estourado (>75) não persegue: série monótona vira hold", () => {
    const cs = Array.from({ length: 60 }, (_, i) => 100 + i * 2);
    assert.equal(rsi(cs), 100);
    const ev = evaluate({ ...base, closes: cs, priceBRLNow: 300 });
    assert.equal(ev.action, "hold");
    assert.match(ev.reason, /RSI/);
  });

  it("caixa abaixo da ordem mínima = hold", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 120, cashBRL: 50 });
    assert.equal(ev.action, "hold");
    assert.match(ev.reason, /caixa/);
  });

  it("maxVolPct customizado libera entrada que o default barra por volatilidade", () => {
    const cs = Array.from({ length: 60 }, (_, i) => 100 + i * 1.2 + (i % 2 ? 10 : -10));
    const blocked = evaluate({ ...base, closes: cs, priceBRLNow: 400 });
    assert.equal(blocked.action, "hold");
    assert.match(blocked.reason, /volatilidade/);
    const allowed = evaluate({ ...base, closes: cs, priceBRLNow: 400, cfg: { maxVolPct: 100 } });
    assert.equal(allowed.action, "buy", allowed.reason);
  });
});

describe("saída", () => {
  const pos = { qty: 10, avgBRL: 100 };
  it("stop loss vence qualquer sinal de compra", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 91, position: pos }); // −9%
    assert.equal(ev.action, "sell");
    assert.match(ev.reason, /stop loss/);
    assert.equal(ev.sellQty, 10);
  });
  it("alvo de lucro vende parcial (takeSellPct=50) por padrão", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 116, position: pos }); // +16%
    assert.equal(ev.action, "sell");
    assert.match(ev.reason, /alvo de lucro/);
    assert.equal(ev.sellQty, 5); // metade; o resto segue trailing/tendência/tempo
  });
  it("takeSellPct=0 ou 100 no alvo vende tudo", () => {
    for (const takeSellPct of [0, 100]) {
      const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 116, position: pos, cfg: { takeSellPct } });
      assert.equal(ev.action, "sell");
      assert.equal(ev.sellQty, 10, `takeSellPct=${takeSellPct}`);
    }
  });
  it("tendência rompeu (MM9 < MM21) vende mesmo perto do zero a zero", () => {
    const ev = evaluate({ ...base, closes: downtrend(), priceBRLNow: 102, position: pos });
    assert.equal(ev.action, "sell");
    assert.match(ev.reason, /tendência rompeu/);
  });
  it("limites exatos: -8% stop e +15% alvo já vendem", () => {
    assert.match(evaluate({ ...base, closes: uptrend(), priceBRLNow: 92, position: pos }).reason, /stop loss/);
    assert.match(evaluate({ ...base, closes: uptrend(), priceBRLNow: 115, position: pos }).reason, /alvo de lucro/);
  });
  it("trailing stop: % abaixo do pico, só protege ganho acima da entrada", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 123, position: { qty: 10, avgBRL: 100, peakBRL: 130 }, cfg: { trailPct: 5 } });
    assert.equal(ev.action, "sell");
    assert.match(ev.reason, /trailing stop/);
    assert.equal(ev.sellQty, 10);
    // sem pico acima da entrada, trailing não dispara
    const noPeak = evaluate({ ...base, closes: uptrend(), priceBRLNow: 99, position: { qty: 10, avgBRL: 100, peakBRL: 100 }, cfg: { trailPct: 5 } });
    assert.ok(!/trailing stop/.test(noPeak.reason));
    // trailPct=0 desliga
    const off = evaluate({ ...base, closes: uptrend(), priceBRLNow: 123, position: { qty: 10, avgBRL: 100, peakBRL: 130 }, cfg: { trailPct: 0 } });
    assert.ok(!/trailing stop/.test(off.reason));
  });
  it("saídas ancoradas no stop (R): alvo >= 1,5x stop e trailing >= meio stop", () => {
    // stop fixo de 25% (sem ATR): alvo efetivo = max(15, 37,5) — +16% não é mais "alvo"
    const posR = { qty: 10, avgBRL: 100, peakBRL: 116 };
    const cfgR = { atrStopMult: 0, stopPct: 25, takePct: 15, trailPct: 5, takeSellPct: 100 };
    const ev16 = evaluate({ ...base, closes: uptrend(), priceBRLNow: 116, position: posR, cfg: cfgR });
    assert.ok(!/alvo de lucro/.test(ev16.reason), ev16.reason);
    assert.ok(!/trailing stop/.test(ev16.reason), ev16.reason); // trailing virou 12,5%: 116 está acima do nível
    const ev38 = evaluate({ ...base, closes: uptrend(), priceBRLNow: 138, position: { ...posR, peakBRL: 138 }, cfg: cfgR });
    assert.match(ev38.reason, /alvo de lucro/); // +38% >= 1,5R dispara
    assert.equal(ev38.action, "sell");
  });
  it("parcial no alvo marca taken; alvo não revende a mesma parte", () => {
    const pos = { qty: 10, avgBRL: 100, taken: true };
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 116, position: pos });
    assert.ok(!/alvo de lucro/.test(ev.reason), ev.reason); // já realizado; cai p/ trailing/tendência/tempo/mantida
  });
  it("time stop: posição aberta há mais que N min sai; off por padrão", () => {
    const now = 1_000_000_000_000;
    const pos = { qty: 10, avgBRL: 100, openedAt: now - 61 * 60000 };
    const on = evaluate({ ...base, closes: uptrend(), priceBRLNow: 100, position: pos, now, cfg: { timeStopMin: 60 } });
    assert.equal(on.action, "sell");
    assert.match(on.reason, /time stop/);
    assert.equal(on.sellQty, 10);
    const off = evaluate({ ...base, closes: uptrend(), priceBRLNow: 100, position: pos, now }); // timeStopMin=0
    assert.ok(!/time stop/.test(off.reason));
    const noOpenedAt = evaluate({ ...base, closes: uptrend(), priceBRLNow: 100, position: { qty: 10, avgBRL: 100 }, now, cfg: { timeStopMin: 60 } });
    assert.ok(!/time stop/.test(noOpenedAt.reason)); // sem openedAt não inventa
  });
  it("stop calibrado por ATR (atrStopMult) pode apertar o stop fixo", () => {
    const cs = Array(40).fill(100);
    const h = cs.map(() => 100.5), l = cs.map(() => 99.5); // ATR ~1%
    const pos = { qty: 1, avgBRL: 100 };
    const atr = evaluate({ ...base, closes: cs, highs: h, lows: l, priceBRLNow: 93, position: pos, cfg: { atrStopMult: 1, stopPct: 8 } });
    assert.equal(atr.action, "sell");
    assert.match(atr.reason, /stop loss/); // −7% <= −1% (ATR), mas > −8% fixo
    const fixed = evaluate({ ...base, closes: cs, highs: h, lows: l, priceBRLNow: 93, position: pos, cfg: { atrStopMult: 0, stopPct: 8 } });
    assert.equal(fixed.action, "hold"); // sem ATR, stop 8 não dispara
  });
  it("posição saudável em tendência de alta = hold mantida (robotTopUp=false)", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 105, position: pos, cfg: { robotTopUp: false } });
    assert.equal(ev.action, "hold");
    assert.match(ev.reason, /mantida/);
  });
  it("robotTopUp (padrão on): robô SOMA capital numa posição aberta sem revenda", () => {
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 105, position: pos, cashBRL: 50000, equityBRL: 50000, classExposureBRL: 1000 });
    assert.equal(ev.action, "buy", ev.reason);
    assert.equal(ev.addTo, true);
    assert.match(ev.reason, /aumentar posição/);
    assert.ok(ev.valueBRL >= MIN_ORDER_BRL);
    // não soma se já houve parcial (taken) nem se robotTopUp=false
    assert.ok(!/aumentar/.test(evaluate({ ...base, closes: uptrend(), priceBRLNow: 105, position: { ...pos, taken: true }, cashBRL: 50000 }).reason));
    // top-up só com lucro >= topUpMinPct (3%): +1% não soma
    const smallGain = evaluate({ ...base, closes: uptrend(), priceBRLNow: 101, position: { qty: 10, avgBRL: 100 }, cashBRL: 50000, equityBRL: 50000, classExposureBRL: 1000 });
    assert.equal(smallGain.action, "hold", smallGain.reason);
    // NUNCA injeta capital numa posição com prejuízo (pnlPct < 0)
    const losing = evaluate({ ...base, closes: uptrend(), priceBRLNow: 95, position: { qty: 10, avgBRL: 100 }, cashBRL: 50000, equityBRL: 50000, classExposureBRL: 1000 });
    assert.notEqual(losing.action, "buy", losing.reason);
    assert.ok(!/aumentar/.test(losing.reason));
  });
  it("posição de repique sai na MM21 e não recebe top-up", () => {
    const cs = [];
    for (let i = 0; i < 80; i++) cs.push(200 - i); // 200..121, regime de baixa
    cs.push(cs[cs.length - 1] + 10); // 131: acima da MM21, ainda abaixo da média longa
    assert.equal(regimeOf(cs), "down");
    assert.ok(cs[cs.length - 1] >= sma(cs, 21));
    const exit = evaluate({ ...base, closes: cs, priceBRLNow: cs[cs.length - 1], position: { qty: 10, avgBRL: 128, bounce: true } });
    assert.equal(exit.action, "sell");
    assert.match(exit.reason, /repique concluído/);
    // virada confirmada + lucro, mas saída de repique não dispara: top-up é proibido em regime de baixa
    const cs2 = [];
    for (let i = 0; i < 80; i++) cs2.push(200 - i);
    cs2.push(123, 125, 127); // RSI cruza 30: seria entrada de repique
    const held = evaluate({ ...base, closes: cs2, priceBRLNow: 110, position: { qty: 10, avgBRL: 100, bounce: true } });
    assert.equal(held.action, "hold", held.reason);
  });
  it("robotBudgetPct: total investido não passa de % do patrimônio", () => {
    // equity=100000, caixa=90000 (já investido=10000); pct=50 -> robotRoom=40000; maxClassPct=100 p/ não bater classe
    const ev = evaluate({ ...base, closes: uptrend(), priceBRLNow: 100, positionCount: 1, cashBRL: 90000, equityBRL: 100000, classExposureBRL: 0, cfg: { robotBudgetPct: 50, maxClassPct: 100 } });
    assert.equal(ev.action, "buy", ev.reason);
    assert.ok(ev.valueBRL <= 40000, `valueBRL=${ev.valueBRL}`); // só até robotRoom
    // pct=50 mas já investido=60000 -> robotRoom=-10000->0 -> hold
    const full = evaluate({ ...base, closes: uptrend(), priceBRLNow: 100, positionCount: 1, cashBRL: 40000, equityBRL: 100000, classExposureBRL: 0, cfg: { robotBudgetPct: 50, maxClassPct: 100 } });
    assert.equal(full.action, "hold"); // robotBudgetPct atingido
  });
});

describe("short", () => {
  const downCloses = () => { const cs = []; for (let i = 0; i < 80; i++) cs.push(200 - i); return cs; }; // regime de baixa
  it("em regime de baixa abre short", () => {
    const cs = downtrend();
    const ev = evaluate({ ...base, closes: cs, priceBRLNow: cs[cs.length - 1] });
    assert.equal(ev.action, "short", ev.reason);
    assert.match(ev.reason, /tendência de baixa/);
    assert.ok(ev.valueBRL >= MIN_ORDER_BRL);
  });
  it("shortEnabled=false bloqueia short nova em baixa", () => {
    const cs = downtrend();
    const ev = evaluate({ ...base, closes: cs, priceBRLNow: cs[cs.length - 1], cfg: { shortEnabled: false } });
    assert.equal(ev.action, "hold", ev.reason);
    assert.match(ev.reason, /short desativado/);
  });
  it("shortEnabled=false não impede cobrir short já aberto", () => {
    const ev = evaluate({ ...base, closes: downCloses(), priceBRLNow: 108, position: { qty: 10, avgBRL: 100, short: true }, cfg: { shortEnabled: false } });
    assert.equal(ev.action, "cover");
    assert.match(ev.reason, /stop loss/);
  });
  it("stop do short dispara quando o preço sobe contra", () => {
    const ev = evaluate({ ...base, closes: downCloses(), priceBRLNow: 108, position: { qty: 10, avgBRL: 100, short: true } });
    assert.equal(ev.action, "cover");
    assert.match(ev.reason, /stop loss/);
  });
  it("trailing do short usa o fundo e não devolve acima do PM", () => {
    const ev = evaluate({ ...base, closes: downCloses(), priceBRLNow: 85, position: { qty: 10, avgBRL: 100, short: true, troughBRL: 80 } });
    assert.equal(ev.action, "cover");
    assert.match(ev.reason, /trailing stop/);
  });
  it("short cobre quando a tendência vira", () => {
    const cs = uptrend();
    const last = cs[cs.length - 1];
    const ev = evaluate({ ...base, closes: cs, priceBRLNow: last, position: { qty: 10, avgBRL: last, short: true } });
    assert.equal(ev.action, "cover");
    assert.match(ev.reason, /tendência virou/);
  });
  it("short em lucro soma (top-up) em regime de baixa", () => {
    const ev = evaluate({ ...base, closes: downtrend(), priceBRLNow: 95, position: { qty: 10, avgBRL: 100, short: true }, cashBRL: 50000, equityBRL: 50000, classExposureBRL: 1000 });
    assert.equal(ev.action, "short", ev.reason);
    assert.equal(ev.addTo, true);
  });
});

describe("ordem de execução da rodada", () => {
  it("saídas: venda de long antes de cobertura de short", () => {
    const sell = { ev: { action: "sell", score: 1 } }, cover = { ev: { action: "cover", score: 5 } };
    assert.deepEqual(orderSells([cover, sell]).map((x) => x.ev.action), ["sell", "cover"]);
  });
  it("entradas: novas antes de top-ups; dentro do grupo, maior |score| primeiro", () => {
    const mk = (addTo, score) => ({ ev: { addTo, score } });
    const list = [mk(true, 30), mk(false, 5), mk(true, 9), mk(false, -20)];
    assert.deepEqual(orderBuys(list).map((x) => [x.ev.addTo, x.ev.score]), [[false, -20], [false, 5], [true, 30], [true, 9]]);
    assert.equal(list[0].ev.score, 30); // não muta a lista original
  });
});
