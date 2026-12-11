// Robô simulado — regras puras (sem DOM/rede), testadas em tests/bot.test.js.
// Estratégia tendência+momentum com freio de risco, só no simulador:
//   entrada: MM9 > MM21 (tendência), preço acima da MM21, retorno 20 barras > 0,
//            RSI-14 ≤ 75 (não perseguir topo) e volatilidade ≤ máx configurado;
//   saída:   precedência stop loss → trailing stop → alvo → tendência rompeu
//            → tempo (todos simulados); alvo pode vender só parte (parcial).
// Sem garantia nenhuma: regra técnica simples perde em mercado lateral/ruim.
// O executor (main.js) só chama evaluate() e aplica via portfolio.js; trocar
// a estratégia = trocar evaluate(), o resto não muda. Integração futura com
// corretora/Binance entraria como outro executor sobre a mesma decisão.
import { MIN_ORDER_BRL, execCost } from "./portfolio.js";
import { MARKET_KINDS } from "./market.js";

// Estratégia: tendência em velas diárias (3M) ou intraday em velas de 15m (1D).
// O preset só muda janela dos dados e parâmetros de risco sugeridos; evaluate()
// continua a mesma função pura para os dois.
export const BOT_MODES = ["trend", "intraday"];
const MODE_PRESETS = {
  trend: { range: "3M", label: "Tendência (diário)", stopPct: 8, takePct: 15, maxVolPct: 6 },
  intraday: { range: "1D", label: "Intraday (15m)", stopPct: 1.5, takePct: 3, maxVolPct: 1 },
};
export const modePreset = (mode) => MODE_PRESETS[mode] || MODE_PRESETS.trend;

export const DEFAULT_BOT_CFG = {
  enabled: false, // opt-in explícito: nada opera sem o autopiloto
  mode: "trend",
  stopPct: 8, // stop loss (% sobre o preço médio)
  takePct: 15, // alvo mínimo de lucro (%); o efetivo é máx(alvo, 1,5×stop)
  minRet20Pct: 2, // retorno mínimo de 20 barras p/ entrar (%); abaixo disso o custo ida+volta come o sinal
  maxDistSlowPct: 15, // distância máxima do preço p/ MM21 p/ entrar (%); além disso é perseguir sinal esticado
  maxPositions: 0, // 0 = automático: o limite é o risco/caps/classe/caixa, não um número fixo
  cooldownMin: 60, // pausa antes de recomprar o mesmo ativo após venda do robô
  intervalSec: 60, // rodada server-side (piso de 60s no merge/load); o sinal segue em velas diárias
  maxVolPct: 6, // volatilidade máxima p/ entrar (% por barra, desvio das últimas 20)
  markets: [...MARKET_KINDS], // classes de ativo que o executor pode operar
  // saídas (todas simuladas; precedência stop → trailing → alvo → tendência → tempo):
  trailPct: 5, // trailing stop: % abaixo do topo desde o topo (só protege ganho; 0 = só stop fixo)
  takeSellPct: 50, // % da posição vendida no alvo (parcial; 0 ou 100 = tudo; resto segue trailing/tendência)
  atrStopMult: 3, // stop calibrado por ATR-14: stop = mult × ATR% (0 = stopPct fixo; exige highs/lows). Medido em 10 criptos: melhor que o stop fixo.
  timeStopMin: 0, // vende posição aberta há mais que N min (0 = desligado)
  // risco por operação (dimensionamento; ver riskOrderBRL) + caps de exposição:
  riskPct: 1, // % do patrimônio arriscado por trade (0 = volta ao sizing automático 5% caixa); order = risco ÷ distância-stop
  maxOrderPct: 25, // cap: uma ordem ≤ % do patrimônio
  maxClassPct: 30, // cap: exposição total numa classe ≤ % do patrimônio
  robotBudgetPct: 100, // cap: total investido pelo robô ≤ % do patrimônio (não só caixa); pode ajustar com robô rodando
  robotTopUp: true, // robô também SOMA numa posição aberta (injeção de capital), não só abre nova
  topUpMinPct: 3, // top-up só quando a posição já está neste lucro (%): soma em vencedor, não no zero a zero
  bounceEnabled: false, // repique em regime de baixa: opt-in (medição não mostrou vantagem sobre ficar fora)
  shortEnabled: true, // permite short em regime de baixa; false = só compra, mas short aberto pode ser coberto
  spreadPct: 0.1, // custo simulado: spread total % (metade por lado)
  slippagePct: 0.1, // custo simulado: derrapagem % por lado
  feePct: 0.1, // taxa da corretora por lado (Binance spot 0,1%; 0,075% com BNB)
};

export const sma = (vals, n) => {
  if (!vals?.length || vals.length < n) return null;
  let acc = 0;
  for (let i = vals.length - n; i < vals.length; i++) acc += vals[i];
  return acc / n;
};

// Regime do ativo pela média longa: acima = alta, abaixo = baixa.
// Sem 200 barras (janela 3M diária), usa a média de tudo que existe: aproximação, não ideal.
export function regimeOf(closes, n = 200) {
  const cs = (closes || []).filter((v) => Number.isFinite(v) && v > 0);
  if (!cs.length) return null;
  const m = sma(cs, Math.min(n, cs.length));
  return m == null ? null : cs[cs.length - 1] >= m ? "up" : "down";
}

// RSI de Wilder sobre os fechamentos. <n+1 barras ou série plana = null (nunca 0/100 inventado).
export function rsi(closes, n = 14) {
  if (!closes || closes.length < n + 1) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= n; loss /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (loss === 0) return gain > 0 ? 100 : null;
  return 100 - 100 / (1 + gain / loss);
}

export function retPct(closes, lookback = 20) {
  if (!closes?.length || closes.length <= lookback) return null;
  const prev = closes[closes.length - 1 - lookback], last = closes[closes.length - 1];
  return prev > 0 ? ((last - prev) / prev) * 100 : null;
}

// Desvio padrão dos retornos simples das últimas `lookback` barras, em %.
export function volatilityPct(closes, lookback = 20) {
  if (!closes || closes.length <= lookback) return null;
  const rets = [];
  for (let i = closes.length - lookback; i < closes.length; i++) {
    if (closes[i - 1] > 0) rets.push(((closes[i] - closes[i - 1]) / closes[i - 1]) * 100);
  }
  if (rets.length < 5) return null;
  const m = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.sqrt(rets.reduce((a, r) => a + (r - m) ** 2, 0) / rets.length);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ATR-14 como % do último fechamento. highs/lows alinhados com closes (mesma barra);
// barra com c inválido é descartada; h/l ausente/ inválido vira = c.
// Sem arrays de h/l ou barras bastas = null (nunca 0 inventado; ATR cai no stopPct fixo).
export function atrPct(closes, highs, lows, n = 14) {
  if (!Array.isArray(highs) || !Array.isArray(lows)) return null;
  const bars = [];
  for (let i = 0; i < (closes?.length || 0); i++) {
    const c = Number(closes[i]);
    if (!Number.isFinite(c) || c <= 0) continue;
    const h = Number(highs[i]), l = Number(lows[i]);
    bars.push({ c, h: Number.isFinite(h) && h > 0 ? h : c, l: Number.isFinite(l) && l > 0 ? l : c });
  }
  if (bars.length < n + 1) return null;
  const trs = [];
  for (let i = bars.length - n; i < bars.length; i++) {
    const { h, l } = bars[i], pc = bars[i - 1].c;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const atr = trs.reduce((a, b) => a + b, 0) / trs.length;
  const last = bars[bars.length - 1].c;
  return last > 0 ? (atr / last) * 100 : null;
}

// Ordem automática: 5% do caixa, mais momentum e menos volatilidade.
// Piso de R$ 100 (menor que isso é hold) e teto no caixa disponível.
export function autoOrderBRL({ cashBRL = 0, ret20 = null, vol = null, maxVolPct = 6 } = {}) {
  const cash = Number.isFinite(cashBRL) && cashBRL > 0 ? cashBRL : 0;
  const momentum = clamp(Number.isFinite(ret20) ? ret20 / 20 : 0, -0.5, 0.5);
  const risk = Number.isFinite(vol) && maxVolPct > 0 ? clamp(1 - vol / maxVolPct, 0.25, 1) : 1;
  const raw = cash * 0.05 * (1 + momentum) * risk;
  return Math.round(Math.min(cash, Math.max(MIN_ORDER_BRL, raw)));
}

// Risco por operação: order = risco% do patrimônio ÷ distância-até-o-stop (fracionada,
// inclui custo de ida+volta). Caps: ordem ≤ maxOrderPct% patrimônio, ≤ caixa,
// e exposição da classe + ordem ≤ maxClassPct% patrimônio (classExposureBRL = já investido na classe).
// Piso MIN_ORDER_BRL; pode voltar abaixo dele quando não há espaço (caller faz hold).
export function riskOrderBRL({
  equityBRL = 0, cashBRL = 0, riskPct = 1, stopPct = 8,
  maxOrderPct = 25, maxClassPct = 30, classExposureBRL = 0, roundTripCost = 0,
} = {}) {
  const equity = Number.isFinite(equityBRL) && equityBRL > 0 ? equityBRL : 0;
  const cash = Number.isFinite(cashBRL) && cashBRL > 0 ? cashBRL : 0;
  const stopFrac = (stopPct / 100 > 0 ? stopPct / 100 : 0.08) + Math.max(0, roundTripCost);
  const raw = equity * (riskPct / 100) / stopFrac;
  const cap = Math.min(
    cash,
    equity * (maxOrderPct / 100),
    Math.max(0, equity * (maxClassPct / 100) - (classExposureBRL > 0 ? classExposureBRL : 0)),
  );
  return Math.round(Math.min(Math.max(raw, MIN_ORDER_BRL), cap));
}

// Motivos viram buckets curtos para o resumo da rodada; não afetam a decisão.
export function reasonBucket(reason = "") {
  const r = String(reason);
  if (/pregão fechado/.test(r)) return "Pregão fechado";
  if (/fora do filtro/.test(r)) return "Fora do filtro";
  if (/cotação|sem preço/.test(r)) return "Sem cotação fresca";
  if (/histórico/.test(r)) return "Sem histórico";
  if (/limite de posições/.test(r)) return "Limite de posições";
  if (/cooldown/.test(r)) return "Cooldown";
  if (/regime de baixa/.test(r)) return "Regime de baixa";
  if (/repique/.test(r)) return "Repique em baixa";
  if (/short|tendência de baixa|tendência virou/.test(r)) return "Short em baixa";
  if (/caixa/.test(r)) return "Caixa baixo";
  if (/posição mantida/.test(r)) return "Posição mantida";
  if (/sem tendência|momentum|RSI|volatilidade/.test(r)) return "Sem sinal de entrada";
  return "Outros";
}

// Ordem de execução da rodada (pura): saídas de long antes de coberturas; entradas novas
// antes de top-ups, cada grupo por força do score.
export const orderSells = (list) => [...list].sort((a, b) => (a.ev.action === "sell" ? 0 : 1) - (b.ev.action === "sell" ? 0 : 1));
export const orderBuys = (list) => [...list].sort((a, b) =>
  (a.ev.addTo ? 1 : 0) - (b.ev.addTo ? 1 : 0) || Math.abs(b.ev.score ?? 0) - Math.abs(a.ev.score ?? 0));

// Score 0-ish p/ rankear oportunidade (não é recomendação): spread MM9/MM21
// + momentum 20 barras + zona boa de RSI. Negativo = tendência de baixa.
function score(smaFast, smaSlow, ret20, rsiV) {
  let s = 0;
  if (smaFast != null && smaSlow) s += clamp(((smaFast - smaSlow) / smaSlow) * 100, -10, 10) * 2;
  if (ret20 != null) s += clamp(ret20, -25, 25) * 0.8;
  if (rsiV != null) {
    if (rsiV >= 50 && rsiV <= 65) s += 10;
    else if (rsiV >= 40 && rsiV < 50) s += 4;
    else if (rsiV > 65 && rsiV <= 75) s += 4;
    else if (rsiV > 80) s -= 15;
    else if (rsiV < 30) s -= 5;
  }
  return Math.round(s * 10) / 10;
}

// input: {cfg, sym, closes, highs, lows, priceBRLNow,
//         position:{qty,avgBRL,peakBRL?,openedAt?,taken?}|null,
//         positionCount, cashBRL, equityBRL?, classExposureBRL?,
//         lastSellAt (ms|null, última venda do robô), now}
// equityBRL default = cashBRL; classExposureBRL = R$ já investido na mesma classe (cap maxClassPct).
// highs/lows (alinhados com closes) alimentam o ATR; sem eles o stop cai no stopPct fixo.
// Devolve {action:'buy'|'sell'|'short'|'cover'|'hold', reason, score, indicators, valueBRL?, sellQty?}.
// sellQty = qty inteira (stop/trailing/reversão/tempo) ou parcial (alvo com takeSellPct 0<x<100);
// em 'cover' é a quantidade do short a recomprar.
// position.short = true para posição vendida (qty positiva aqui; a carteira guarda negativa),
// com troughBRL no lugar de peakBRL. NOTA: evaluate é pura; quem chama mantém peakBRL/troughBRL,
// e marca position.taken após venda parcial no alvo (não revende a mesma parte).
export function evaluate({
  cfg: rawCfg, closes, highs, lows, priceBRLNow, position,
  positionCount = 0, cashBRL = 0, equityBRL = null, classExposureBRL = 0,
  lastSellAt = null, now = Date.now(),
} = {}) {
  const cfg = { ...DEFAULT_BOT_CFG, ...(rawCfg || {}) };
  const cs = (closes || []).filter((v) => Number.isFinite(v) && v > 0);
  const smaFast = sma(cs, 9);
  const smaSlow = sma(cs, 21);
  const rsiV = rsi(cs, 14);
  const ret20 = retPct(cs, 20);
  const vol = volatilityPct(cs, 20);
  const lastClose = cs.length ? cs[cs.length - 1] : null;
  const atrP = atrPct(closes, highs, lows, 14);
  const regime = regimeOf(cs); // alta = segue tendência; baixa = short (ou repique opt-in)
  const indicators = { smaFast, smaSlow, rsi: rsiV, ret20, vol, atrPct: atrP, regime };
  const sc = score(smaFast, smaSlow, ret20, rsiV);
  const hold = (reason) => ({ action: "hold", reason, score: sc, indicators });

  if (cs.length < 30 || smaFast == null || smaSlow == null) return hold("histórico insuficiente");
  if (!(priceBRLNow > 0)) return hold("sem cotação válida");

  // stop efetivo: fixo ou calibrado por ATR-14 (sem ATR, volta ao fixo)
  const stopPct = (cfg.atrStopMult > 0 && atrP != null)
    ? clamp(cfg.atrStopMult * atrP, 0.25, 50)
    : cfg.stopPct;
  // Saídas ancoradas no stop (R): alvo nunca abaixo de 1,5R e trailing nunca
  // menor que meio stop — em vol alta o stop por ATR infla e o alvo fixo de
  // 15% virava arriscar 25% pra ganhar 15%.
  const takeEff = Math.max(cfg.takePct, stopPct * 1.5);
  const trailDist = cfg.trailPct > 0 ? Math.max(cfg.trailPct, stopPct * 0.5) : 0; // trailPct=0 desliga (não religa pelo stop)

  const held = !!(position && position.qty > 0);
  const isShort = held && position.short === true; // posição vendida: lucro quando o preço cai
  const dir = isShort ? -1 : 1;
  let heldPnl = null;
  if (held) {
    const avg = position.avgBRL > 0 ? position.avgBRL : null;
    const pnlPct = avg != null ? ((priceBRLNow - avg) / avg) * 100 * dir : null;
    heldPnl = pnlPct;
    const exit = (reason, sellQty) => ({ action: isShort ? "cover" : "sell", reason, score: sc, indicators, sellQty });
    // 1) stop loss (prejuízo sobre o preço médio; stop possivelmente calibrado por ATR)
    if (pnlPct != null && pnlPct <= -stopPct)
      return exit(`stop loss (${pnlPct.toFixed(1)}%)`, position.qty);
    // 2) trailing stop: % do topo (long) ou do fundo (short), só protege ganho acima da entrada.
    // Piso no preço médio: depois de ativar, o trailing não devolve o lucro abaixo da entrada.
    if (isShort) {
      const trough = Math.min(position.troughBRL ?? avg ?? Infinity, priceBRLNow, avg ?? Infinity);
      const trailLevel = Math.min(avg ?? Infinity, trough * (1 + trailDist / 100));
      if (trailDist > 0 && avg != null && trough < avg && priceBRLNow >= trailLevel)
        return exit(`trailing stop (${trailDist.toFixed(1)}% do fundo, fundo ${trough.toFixed(2)})`, position.qty);
    } else {
      const peak = Math.max(position.peakBRL ?? avg ?? 0, priceBRLNow, avg ?? 0);
      const trailLevel = Math.max(avg ?? 0, peak * (1 - trailDist / 100));
      if (trailDist > 0 && avg != null && peak > avg && priceBRLNow <= trailLevel)
        return exit(`trailing stop (${trailDist.toFixed(1)}% do topo, pico ${peak.toFixed(2)})`, position.qty);
    }
    // 3) alvo de lucro: venda parcial (takeSellPct 0<x<100) uma vez; resto segue trailing/tendência/tempo
    if (pnlPct != null && pnlPct >= takeEff) {
      const frac = clamp(cfg.takeSellPct, 0, 100);
      if (frac <= 0 || frac >= 100)
        return exit(`alvo de lucro (${pnlPct.toFixed(1)}%)`, position.qty);
      if (!position.taken)
        return exit(`alvo de lucro parcial (${pnlPct.toFixed(1)}%, vende ${frac}%)`, Math.round(position.qty * frac / 100 * 1e8) / 1e8);
      // alvo já realizado na parcial: cai para trailing/tendência/tempo/mantida
    }
    // 4) reversão: short sai quando a tendência vira; long de repique sai na MM21/RSI
    if (isShort) {
      if (smaFast > smaSlow && lastClose > smaSlow)
        return exit("tendência virou (MM9 acima da MM21)", position.qty);
    } else if (regime === "down" && position.bounce === true) {
      if (lastClose >= smaSlow || (rsiV != null && rsiV >= 60))
        return exit("repique concluído (MM21/RSI normalizou)", position.qty);
    } else if (smaFast < smaSlow && lastClose < smaSlow)
      return exit("tendência rompeu (MM9 abaixo da MM21)", position.qty);
    // 5) time stop (posição aberta há mais que N min)
    if (cfg.timeStopMin > 0 && position.openedAt && now - position.openedAt >= cfg.timeStopMin * 60000)
      return exit(`time stop (aberta há ${Math.round((now - position.openedAt) / 60000)}min)`, position.qty);
    // sem saída: se robotTopUp, pode somar mais capital na posição (fall-through p/ condições de entrada + caps)
    // ... MAS só com lucro >= topUpMinPct, no regime a favor (long em alta, short em baixa).
    const topUpRegimeOk = isShort ? regime !== "up" : regime !== "down";
    if (!(cfg.robotTopUp !== false && !position.taken && (pnlPct == null || pnlPct >= cfg.topUpMinPct) && topUpRegimeOk))
      return hold(pnlPct != null ? `posição mantida (${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%)` : "posição mantida");
  }
  const mantida = () => hold(heldPnl != null ? `posição mantida (${heldPnl >= 0 ? "+" : ""}${heldPnl.toFixed(1)}%)` : "posição mantida");

  if (!held && cfg.maxPositions > 0 && positionCount >= cfg.maxPositions) return hold("limite de posições do robô"); // 0 = sem teto fixo: caps decidem
  if (lastSellAt && now - lastSellAt < cfg.cooldownMin * 60000) return held ? mantida() : hold("cooldown pós-venda");
  const equity = Number.isFinite(equityBRL) && equityBRL > 0 ? equityBRL : cashBRL;
  const valueBRL = cfg.riskPct > 0
    ? riskOrderBRL({
        equityBRL: equity, cashBRL, riskPct: cfg.riskPct, stopPct,
        maxOrderPct: cfg.maxOrderPct, maxClassPct: cfg.maxClassPct, classExposureBRL,
        roundTripCost: 2 * execCost({ spreadPct: cfg.spreadPct, slippagePct: cfg.slippagePct, feePct: cfg.feePct }),
      })
    : autoOrderBRL({ cashBRL, ret20, vol, maxVolPct: cfg.maxVolPct });
  // caps de exposição (valem p/ os dois modos e p/ top-up):
  const classRoom = Math.max(0, equity * (cfg.maxClassPct / 100) - (classExposureBRL > 0 ? classExposureBRL : 0)); // por classe
  const invested = Math.max(0, equity - cashBRL); // total investido agora
  const robotRoom = Math.max(0, equity * ((cfg.robotBudgetPct ?? 100) / 100) - invested); // % patrimônio pro robô
  const capped = Math.min(valueBRL, cashBRL, classRoom, robotRoom);
  if (capped < MIN_ORDER_BRL) return held ? mantida() : hold("caixa insuficiente p/ ordem mínima");
  const distSlowPct = smaSlow > 0 ? ((lastClose - smaSlow) / smaSlow) * 100 : null;

  if (regime === "down") {
    // Repique (opt-in, só sem posição): compra exaustão confirmada, alvo na MM21.
    if (!held && cfg.bounceEnabled) {
      const rsiPrev = cs.length > 15 ? rsi(cs.slice(0, -1), 14) : null;
      const crossed = rsiPrev != null && rsiPrev < 30 && rsiV != null && rsiV >= 30;
      if (crossed && lastClose > smaFast)
        return { action: "buy", addTo: false, bounce: true, reason: `repique em baixa · RSI ${rsiV.toFixed(0)} · virada`, score: sc, indicators, valueBRL: Math.floor(capped) };
      return hold("repique: aguardando virada do RSI"); // bounce ligado troca o short: sem cruzamento, fica de fora
    }
    if (!cfg.shortEnabled) return held ? mantida() : hold("regime de baixa; short desativado");
    // Short de tendência (padrão em baixa): espelho da entrada comprada.
    if (!(smaFast < smaSlow && lastClose < smaSlow)) return held ? mantida() : hold("sem tendência de baixa (MM9 × MM21)");
    if (ret20 == null || ret20 > -cfg.minRet20Pct) return held ? mantida() : hold("momentum 20 barras sem força");
    if (distSlowPct != null && distSlowPct < -cfg.maxDistSlowPct) return held ? mantida() : hold("sinal esticado (longe da MM21)");
    if (rsiV != null && rsiV < 25) return held ? mantida() : hold(`RSI baixo demais (${rsiV.toFixed(0)}) — não perseguir queda`);
  } else {
    if (!(smaFast > smaSlow && lastClose > smaSlow)) return held ? mantida() : hold("sem tendência de alta (MM9 × MM21)");
    if (ret20 == null || ret20 < cfg.minRet20Pct) return held ? mantida() : hold("momentum 20 barras sem força");
    if (distSlowPct != null && distSlowPct > cfg.maxDistSlowPct) return held ? mantida() : hold("sinal esticado (longe da MM21)");
    if (rsiV != null && rsiV > 75) return held ? mantida() : hold(`RSI alto demais (${rsiV.toFixed(0)}) — não perseguir`);
  }
  if (vol != null && vol > cfg.maxVolPct) return held ? mantida() : hold(`volatilidade alta (${vol.toFixed(1)}%)`);

  const shortEntry = regime === "down" && cfg.shortEnabled;
  return {
    action: shortEntry ? "short" : "buy",
    addTo: held, // top-up numa posição já aberta vs nova entrada
    reason: shortEntry
      ? `${held ? "aumentar short · " : ""}tendência de baixa · retorno 20b ${ret20.toFixed(1)}%${rsiV != null ? ` · RSI ${rsiV.toFixed(0)}` : ""}`
      : `${held ? "aumentar posição · " : ""}tendência de alta · retorno 20b ${ret20 >= 0 ? "+" : ""}${ret20.toFixed(1)}%${rsiV != null ? ` · RSI ${rsiV.toFixed(0)}` : ""}`,
    score: sc,
    indicators,
    valueBRL: Math.floor(capped), // arredonda p/ baixo: nunca acima de caixa/cap da classe/patrimônio
  };
}
