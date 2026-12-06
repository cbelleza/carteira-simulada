// Carteira simulada — núcleo puro (sem DOM, sem rede), testado em tests/portfolio.test.js.
// Dinheiro interno sempre em BRL: preço de ativo em USD é convertido na entrada
// (priceBRL) e o preço médio guardado já é em BRL. Float sem arredondamento
// interno: arredondar a cada operação fazia o caixa derivar centavos a cada tick.
export const INITIAL_CASH = 100000;
export const MIN_ORDER_BRL = 100;

// Custos de execução simulados (não são taxas reais nem promessa de P&L real).
// spreadPct = spread total em %, metade paga a cada lado; slippagePct = derrapagem em % a cada lado.
// Zero = mercado perfeito (compatibilidade com quem chama sem costs).
export const DEFAULT_COSTS = { spreadPct: 0, slippagePct: 0 };
const posNum = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
// Custo total de um lado, em fração do preço.
export const execCost = (costs = {}) => posNum(costs.spreadPct) / 200 + posNum(costs.slippagePct) / 100;
// Preço efetivo de execução: compra paga mais, venda recebe menos.
export const buyPriceBRL = (pb, costs = {}) => pb * (1 + execCost(costs));
export const sellPriceBRL = (pb, costs = {}) => pb * (1 - execCost(costs));

export function newState(initialCash = INITIAL_CASH) {
  return { cash: initialCash, initialCash, positions: {}, trades: [] };
}

const round8 = (n) => Math.round(n * 1e8) / 1e8;

// Preço nativo -> BRL. cur explícito manda; sem cur, B3/BDR/IBOV (código com
// dígito ou IBOV) é BRL (fallback Brapi não traz cur) e o resto é USD via fx.
// fx ausente + ativo USD = null: sem câmbio, sem conversão inventada.
export function priceBRL(sym, q, fx) {
  const p = q?.p;
  if (!(p > 0) || !Number.isFinite(p)) return null;
  if (q.cur === "BRL") return p;
  if (q.cur === "USD") return fx > 0 ? p * fx : null;
  if (!q.cur) {
    if (/\d/.test(sym || "") || sym === "IBOV") return p;
    return fx > 0 ? p * fx : null;
  }
  return fx > 0 ? p * fx : null;
}

export const currencyOf = (sym, q) => q?.cur || (/\d/.test(sym || "") || sym === "IBOV" ? "BRL" : "USD");

function trade(state, sym, side, qty, pb, meta, realizedBRL, execPriceBRL) {
  const exec = execPriceBRL ?? pb;
  const t = {
    id: `${meta.at || Date.now()}:${state.trades.length}:${sym}:${side}`,
    t: meta.at || Date.now(),
    sym,
    side,
    qty,
    priceBRL: pb, // preço de mercado no momento
    execPriceBRL: exec, // preço efetivo após spread/slippage
    cur: meta.cur || null,
    valueBRL: qty * exec, // valor efetivo da operação (com custo simulado)
    realizedBRL: realizedBRL ?? null,
    origin: meta.origin || "manual",
    reason: meta.reason || null,
  };
  state.trades.push(t);
  return t;
}

// Compra pelo valor em BRL (o formulário pede R$, não quantidade).
// Muta state só em sucesso; erro não toca em nada.
// costs: {spreadPct, slippagePct} simulado — compra paga preço efetivo maior,
// então qty efetiva cai; o caixa sai pelo valor pedido (valueBRL).
// Posição existente preserva campos extras (openedAt, peakBRL, taken...).
export function buyByValue(state, sym, valueBRL, pb, meta = {}, costs = {}) {
  if (!(valueBRL > 0) || !Number.isFinite(valueBRL)) return { ok: false, error: "valor_invalido" };
  if (!(pb > 0) || !Number.isFinite(pb)) return { ok: false, error: "sem_preco" };
  if (valueBRL > state.cash + 1e-9) return { ok: false, error: "saldo_insuficiente" };
  const execP = buyPriceBRL(pb, costs);
  const qty = valueBRL / execP;
  const pos = state.positions[sym];
  const prevQty = pos?.qty || 0;
  const newQty = prevQty + qty;
  state.positions[sym] = {
    ...pos,
    qty: round8(newQty),
    avgBRL: (prevQty * (pos?.avgBRL || 0) + valueBRL) / newQty, // PM em BRL = total gasto / qty
    cur: meta.cur || pos?.cur || null,
    openedAt: pos?.openedAt ?? meta.at ?? Date.now(), // p/ time stop; não reseta ao somar
    peakBRL: Math.max(pos?.peakBRL ?? 0, pb), // p/ trailing stop; não baixa
  };
  state.cash = round8(state.cash - valueBRL);
  return { ok: true, trade: trade(state, sym, "buy", round8(qty), pb, meta, null, execP) };
}

// costs: {spreadPct, slippagePct} simulado — venda recebe preço efetivo menor;
// realizado = proceeds_efetivos − custo médio. PM não muda na venda.
// Venda parcial preserva campos extras da posição; o que sobra não é perdido.
export function sellQty(state, sym, qty, pb, meta = {}, costs = {}) {
  const pos = state.positions[sym];
  if (!(qty > 0) || !Number.isFinite(qty)) return { ok: false, error: "quantidade_invalida" };
  if (!(pb > 0) || !Number.isFinite(pb)) return { ok: false, error: "sem_preco" };
  if (!pos || qty > pos.qty + 1e-9) return { ok: false, error: "posicao_insuficiente" };
  const execP = sellPriceBRL(pb, costs);
  const proceeds = qty * execP;
  const realizedBRL = proceeds - pos.avgBRL * qty;
  const remaining = round8(pos.qty - qty);
  if (remaining <= 1e-9) delete state.positions[sym];
  else state.positions[sym] = { ...pos, qty: remaining };
  state.cash = round8(state.cash + proceeds);
  return { ok: true, trade: trade(state, sym, "sell", round8(qty), pb, meta, realizedBRL, execP) };
}

// Lucro realizado = soma dos trades de venda (derivado, nunca campo à parte
// que pode divergir do histórico).
export const realizedOf = (state) => state.trades.reduce((a, t) => a + (t.side === "sell" ? t.realizedBRL || 0 : 0), 0);

// prices: {SYM: preço em BRL}. Posição sem preço entra no invested como null
// (pnl null, nunca 0) e o patrimônio sai parcial — sinalizado em priced:false.
// costs (opcional): spread/slippage simulado — valor de mercação vira valor
// de LIQUIDAÇÃO (preço efetivo de venda); zero = marcação pura (compatível).
export function valuation(state, prices = {}, costs = {}) {
  const rows = Object.entries(state.positions).map(([sym, pos]) => {
    const p = prices[sym] ?? null;
    const mark = p != null ? sellPriceBRL(p, costs) : null; // o que sairia ao vender agora
    const valueBRL = mark != null ? pos.qty * mark : null;
    const pnlBRL = mark != null ? (mark - pos.avgBRL) * pos.qty : null;
    return {
      sym,
      qty: pos.qty,
      avgBRL: pos.avgBRL,
      cur: pos.cur,
      priceBRL: p,
      markBRL: mark,
      valueBRL,
      pnlBRL,
      pnlPct: mark != null && pos.avgBRL > 0 ? ((mark - pos.avgBRL) / pos.avgBRL) * 100 : null,
    };
  });
  const invested = rows.reduce((a, r) => a + (r.valueBRL || 0), 0);
  const unrealized = rows.reduce((a, r) => a + (r.pnlBRL || 0), 0);
  const equity = state.cash + invested;
  const realized = realizedOf(state);
  const totalPnl = equity - state.initialCash;
  return {
    rows,
    cash: state.cash,
    invested,
    equity,
    realized,
    unrealized,
    totalPnl,
    returnPct: state.initialCash > 0 ? (totalPnl / state.initialCash) * 100 : null,
    cashPct: equity > 0 ? (state.cash / equity) * 100 : null,
    priced: rows.every((r) => r.priceBRL != null),
    initialCash: state.initialCash,
  };
}
