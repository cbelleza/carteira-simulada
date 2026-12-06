// Carteira Simulada — bootstrap + UI. Sem framework: monitor (providers.js do
// trading-stock), gráfico (chart.js), carteira (portfolio.js) e robô (bot.js).
// Tudo simulado, tudo em localStorage (store.js). Sem login, sem D1, sem ordem real.
import { quotes, hist } from "./providers.js";
import { norm, fmt, F, dec, FXS, sparklineSVG, fmtPct, formatBRLInput } from "./symbols.js";
import { createChart } from "./chart.js";
import { connectMiniTicker } from "./live.js";
import { buyByValue, sellQty, valuation, priceBRL, currencyOf, newState, MIN_ORDER_BRL } from "./portfolio.js";
import { evaluate, reasonBucket, modePreset, BOT_MODES, DEFAULT_BOT_CFG } from "./bot.js";
import { sessionStatus, marketOf, normalizeMarkets, marketsForChoice, choiceForMarkets, MARKET_LABELS } from "./market.js";
import { loadState, saveState, loadWatch, saveWatch, loadCls, saveCls, loadBotCfg, saveBotCfg, loadBotLog, saveBotLog, loadTok, saveTok } from "./store.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const timeStr = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dateTimeStr = (t) => new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const fmtBRL = (v) => (v == null || Number.isNaN(v) ? "—" : "R$ " + fmt(v, 2));
const signedBRL = (v) => (v == null ? "—" : (v > 0 ? "+R$ " : v < 0 ? "-R$ " : "R$ ") + fmt(Math.abs(v), 2));
const fmtQty = (v) => (v == null ? "—" : fmt(v, v >= 100 ? 2 : v >= 1 ? 4 : 6));
// Aceita "5.000,00" (pt-BR) e "5000.00".
function parseNum(v) {
  const s = String(v ?? "").trim().replace(/\s/g, "");
  if (!s) return NaN;
  return Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
}
const ERR_MSG = {
  saldo_insuficiente: "Saldo em caixa insuficiente para essa compra.",
  posicao_insuficiente: "Quantidade maior que a posição atual.",
  valor_invalido: "Informe um valor de compra válido.",
  quantidade_invalida: "Informe uma quantidade válida.",
  sem_preco: "Sem cotação válida no momento.",
  valor_minimo: `Compra mínima de R$ ${fmt(MIN_ORDER_BRL, 0)} (simulado).`,
};

let sim = loadState();
let watch = loadWatch();
let botCfg = loadBotCfg();
let botLog = loadBotLog();

const st = {
  cls: loadCls(),
  tok: loadTok() || window.__ENV?.BRAPI_API_TOKEN || "",
  range: localStorage.getItem("cs-range") || "3M",
  sel: watch[0],
  quotes: {},
  quoteTs: {},
  fx: null,
  fxTs: null,
  chartPts: null,
  chartType: "candles",
  lastEvals: {},
  tickAt: {},
  tickDir: {},
  spark: {},
  val: null,
  nextBotAt: botCfg.enabled ? Date.now() + 2000 : Infinity,
};
if (!watch.includes(st.sel)) st.sel = watch[0];

const chart = createChart($("cv"), (d) => {
  $("ohlc").textContent = !d
    ? ""
    : `A ${F(d.o, dec(st.sel))} · Máx ${F(d.h, dec(st.sel))} · Mín ${F(d.l, dec(st.sel))} · F ${F(d.c, dec(st.sel))}`;
});

// ---------- preços ----------
function pricesBRL() {
  const out = {};
  for (const s of new Set([...watch, ...Object.keys(sim.positions)])) out[s] = priceBRL(s, st.quotes[s], st.fx);
  return out;
}
const freshPrice = (s, maxAgeMs = 600000) => {
  if (!sessionStatus(s, st.cls[s]).open) return null;
  if (!(st.quotes[s]?.p > 0) || Date.now() - (st.quoteTs[s] || 0) > maxAgeMs) return null;
  if (currencyOf(s, st.quotes[s]) !== "BRL" && (!(st.fx > 0) || Date.now() - (st.fxTs || 0) > maxAgeMs)) return null;
  return priceBRL(s, st.quotes[s], st.fx);
};

// Buffer de tendência por ativo: últimos preços já recebidos, sem request extra.
function pushSpark(s, q) {
  const price = q?.p;
  if (!(price > 0)) return;
  const base = Number.isFinite(q.v) ? price - q.v : null;
  let e = st.spark[s];
  if (!e || (base != null && e.a !== base)) e = st.spark[s] = { a: base, p: [] };
  if (e.p[e.p.length - 1] !== price) { e.p.push(price); if (e.p.length > 24) e.p.shift(); }
}
function sparkFor(s) {
  const e = st.spark[s];
  if (!e) return "";
  const pts = e.a == null || e.p[0] === e.a ? e.p : [e.a, ...e.p];
  return sparklineSVG(pts, (st.quotes[s]?.pc ?? 0) >= 0 ? "up" : "dn", e.a);
}

let refreshChain = Promise.resolve();
// Cliques manuais entram na fila: um force nunca é ignorado por um poll em andamento.
function refreshQuotes(force = false) {
  const job = refreshChain.then(() => fetchQuotes(force));
  refreshChain = job.catch(() => {});
  return job;
}
async function fetchQuotes(force = false) {
  try {
    const syms = [...new Set([...watch, ...Object.keys(sim.positions), "USDBRL", "EURBRL"])];
    const qs = await quotes(st, syms, force);
    saveCls(st.cls);
    let ok = 0;
    for (const s of syms) {
      if (qs[s]?.p > 0) {
        const prev = st.quotes[s]?.p;
        if (prev > 0 && qs[s].p !== prev) {
          st.tickAt[s] = Date.now();
          st.tickDir[s] = qs[s].p > prev ? 1 : -1;
        }
        st.quotes[s] = qs[s];
        st.quoteTs[s] = Date.now();
        pushSpark(s, qs[s]);
        ok++;
      }
    }
    st.fx = qs.USDBRL?.p > 0 ? qs.USDBRL.p : null;
    st.fxTs = st.fx ? Date.now() : null;
    const conn = $("conn");
    conn.textContent = ok ? "ao vivo/parcial" : "offline";
    conn.className = "conn " + (ok ? "on" : "off");
    $("updated").textContent = ok ? `atualizado ${timeStr(Date.now())}${st.fx ? ` · USD/BRL ${F(st.fx, 4)}` : ""}` : "sem cotação — aguarde a próxima consulta";
    renderAll();
    wsConnect();
  } catch {
    $("conn").textContent = "offline";
    $("conn").className = "conn off";
  }
}

let wsClose = null, wsKey = "", wsTimer = null, wsRenderAt = 0;
function wsConnect() {
  const syms = watch.filter((s) => (st.cls[s] || "").startsWith("tv:BINANCE:"));
  const key = syms.slice().sort().join(",");
  if (key === wsKey) return;
  if (wsClose) wsClose();
  wsClose = null;
  clearTimeout(wsTimer);
  wsKey = key;
  if (!syms.length) return;
  const byBn = new Map(syms.map((s) => [st.cls[s].slice(11), s])); // tv:BINANCE:BTCUSDT -> BTCUSDT
  wsClose = connectMiniTicker(
    [...byBn.keys()],
    ({ symbol, price }) => {
      const s = byBn.get(symbol);
      if (!s || !(price > 0)) return;
      const prev = st.quotes[s] || {};
      if (prev.p > 0 && price !== prev.p) { st.tickAt[s] = Date.now(); st.tickDir[s] = price > prev.p ? 1 : -1; }
      // WS só traz preço: recalcula variação vs base (prevClose do scanner), como o trading-stock.
      // Sem isto `q.v` fica velho -> base=price-q.v muda a cada tick -> spark reseta e não acumula.
      const prevClose = prev.p > 0 && Number.isFinite(prev.v) ? prev.p - prev.v : null;
      const v = prevClose != null ? price - prevClose : (Number.isFinite(prev.v) ? prev.v : 0);
      const pc = prevClose ? (v / prevClose) * 100 : (Number.isFinite(prev.pc) ? prev.pc : 0);
      st.quotes[s] = { ...prev, p: price, v, pc, cur: prev.cur || (s.endsWith("BRL") ? "BRL" : "USD") };
      st.quoteTs[s] = Date.now();
      pushSpark(s, st.quotes[s]);
      const now = Date.now();
      if (now - wsRenderAt > 250) { // redesenho rápido o bastante para o flash de 0,9s aparecer
        wsRenderAt = now;
        renderAll();
      }
    },
    () => {
      wsClose = null;
      clearTimeout(wsTimer);
      wsTimer = setTimeout(() => { wsKey = ""; wsConnect(); }, 5000);
    },
  );
}

// ---------- render ----------
function paintPnl(el, v) {
  el.classList.toggle("up", v > 0);
  el.classList.toggle("dn", v < 0);
}
function trendLabel(ev) {
  const i = ev?.indicators;
  if (!i || i.smaFast == null || i.smaSlow == null) return "sem sinal";
  return i.smaFast > i.smaSlow ? "tendência alta" : i.smaFast < i.smaSlow ? "tendência baixa" : "neutro";
}

function renderAll() {
  const prices = pricesBRL();
  const val = valuation(sim, prices);
  st.val = val;

  $("k-equity").textContent = fmtBRL(val.equity);
  $("k-cash").textContent = fmtBRL(val.cash);
  $("k-cashpct").textContent = val.cashPct != null ? `${fmt(val.cashPct, 1)}% em caixa` : "";
  $("k-return").textContent = val.returnPct != null ? `${fmtPct(val.returnPct)} desde o início` : "";
  $("k-invested").textContent = fmtBRL(val.invested);
  $("k-realized").textContent = signedBRL(val.realized);
  paintPnl($("k-realized"), val.realized);
  $("k-open").textContent = signedBRL(val.unrealized);
  paintPnl($("k-open"), val.unrealized);
  $("k-total").textContent = signedBRL(val.totalPnl);
  paintPnl($("k-total"), val.totalPnl);
  $("k-initial").textContent = `saldo inicial fictício ${fmtBRL(val.initialCash)}`;
  $("unpriced").hidden = val.priced;

  // Monitor
  $("watch-body").innerHTML = watch.map((s) => {
    const q = st.quotes[s];
    const pb = prices[s];
    const pos = sim.positions[s];
    const posPnl = pos && pb != null ? (pb - pos.avgBRL) * pos.qty : null;
    const posTxt = pos
      ? `${fmtQty(pos.qty)}<span class="sym-sub">${posPnl != null ? `<span class="${posPnl >= 0 ? "up" : "dn"}">${signedBRL(posPnl)}</span>` : "sem preço"}</span>`
      : "—";
    const ev = st.lastEvals[s];
    const sig = ev && ev.score != null
      ? `<span class="score-chip ${ev.score >= 8 ? "up" : ev.score <= -8 ? "dn" : ""}">${ev.score > 0 ? "+" : ""}${fmt(ev.score, 0)}<small>${trendLabel(ev)}</small></span>`
      : "—";
    const sess = sessionStatus(s, st.cls[s]);
    const mini = sparkFor(s);
    const age = Date.now() - (st.tickAt[s] || 0);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tick = age < 900 ? (st.tickDir[s] > 0 ? " tick-up" : " tick-down") : "";
    const staticTick = reduced && tick ? `${tick}-static` : "";
    const tickStyle = tick && !reduced ? ` style="animation-delay:-${Math.round(age)}ms"` : "";
    const pc = q?.pc;
    return `<tr data-sym="${esc(s)}" tabindex="0" class="${s === st.sel ? "is-sel" : ""}" aria-label="${esc(s)}">
      <td><strong>${esc(s)}</strong><span class="sym-sub">${esc(q?.n || "")}</span></td>
      <td><span class="session ${sess.open ? "is-open" : "is-closed"}" title="${esc(sess.detail)}">${esc(sess.label)}</span></td>
      <td class="num${tick}${staticTick}"${tickStyle}>${q?.p > 0 ? F(q.p, dec(s)) : "—"}${pb != null && q?.cur === "USD" ? `<span class="sym-sub">R$ ${F(pb, 2)}</span>` : ""}</td>
      <td class="num ${pc == null ? "" : pc >= 0 ? "up" : "dn"}${tick}${staticTick}"${tickStyle}>${pc == null ? "—" : fmtPct(pc)}</td>
      <td class="num">${posTxt}</td>
      <td class="num">${sig}</td>
      <td class="spark-cell"><button type="button" class="spark-btn" data-spark="${esc(s)}" aria-label="Ampliar mini-gráfico de ${esc(s)}">${mini}</button></td>
      <td class="num"><button type="button" class="rm-btn" data-rm="${esc(s)}" aria-label="Remover ${esc(s)} do monitor">×</button></td>
    </tr>`;
  }).join("");

  // Posições
  $("pos-empty").hidden = val.rows.length > 0;
  $("pos-body").innerHTML = val.rows.map((r) => `<tr>
    <td><strong>${esc(r.sym)}</strong></td>
    <td class="num">${fmtQty(r.qty)}</td>
    <td class="num">${fmtBRL(r.avgBRL)}</td>
    <td class="num">${r.priceBRL != null ? fmtBRL(r.priceBRL) : "—"}</td>
    <td class="num">${r.valueBRL != null ? fmtBRL(r.valueBRL) : "—"}</td>
    <td class="num ${r.pnlBRL == null ? "" : r.pnlBRL >= 0 ? "up" : "dn"}">${r.pnlBRL != null ? `${signedBRL(r.pnlBRL)} (${fmtPct(r.pnlPct)})` : "—"}</td>
    <td class="num"><button type="button" class="rm-btn" data-pos-add="${esc(r.sym)}" aria-label="Aumentar posição de ${esc(r.sym)} com R$ 100">Aumentar</button> <button type="button" class="rm-btn" data-pos-sell="${esc(r.sym)}" aria-label="Vender toda a posição de ${esc(r.sym)}">Vender</button></td>
  </tr>`).join("");

  // Histórico (mais recentes primeiro)
  const trades = [...sim.trades].reverse().slice(0, 30);
  $("trades-empty").hidden = trades.length > 0;
  $("trades-body").innerHTML = trades.map((t) => `<tr>
    <td>${dateTimeStr(t.t)}</td>
    <td><strong>${esc(t.sym)}</strong></td>
    <td class="${t.side === "buy" ? "up" : "dn"}">${t.side === "buy" ? "Compra" : "Venda"}</td>
    <td class="num">${fmtQty(t.qty)}</td>
    <td class="num">${fmtBRL(t.priceBRL)}</td>
    <td class="num">${fmtBRL(t.valueBRL)}</td>
    <td class="num ${t.realizedBRL == null ? "" : t.realizedBRL >= 0 ? "up" : "dn"}">${t.realizedBRL != null ? signedBRL(t.realizedBRL) : "—"}</td>
    <td title="${esc(t.reason || "")}">${t.origin === "bot" ? "Robô" : "Manual"}${t.reason ? `<span class="sym-sub">${esc(t.reason)}</span>` : ""}</td>
  </tr>`).join("");

  renderTradePicker();
  renderTradePanel(prices);
  renderOpp();
}

function renderTradePanel(prices = pricesBRL()) {
  const s = st.sel;
  const q = st.quotes[s];
  const pb = prices[s];
  $("trade-sym").textContent = s ? `(${s})` : "";
  $("trade-price").textContent = q?.p > 0 ? `${F(q.p, dec(s))} ${currencyOf(s, q)}` : "—";
  $("trade-price-brl").textContent = pb != null && q?.cur === "USD" ? `≈ ${fmtBRL(pb)}` : "";
  const ts = st.quoteTs[s];
  $("trade-quote-when").textContent = ts
    ? `última cotação ${timeStr(ts)}${Date.now() - ts > 600000 ? " (antiga — atualize antes de operar)" : ""}`
    : "sem cotação ainda";
  const value = parseNum($("buy-value").value);
  $("buy-preview").textContent =
    pb != null && value > 0 ? `≈ ${fmtQty(value / pb)} ${s} · caixa após: ${fmtBRL(sim.cash - value)}` : "Informe o valor em R$ para ver a quantidade.";
  const canTrade = freshPrice(s) != null;
  $("btn-buy").disabled = !canTrade;
  $("btn-sell").disabled = !canTrade || !sim.positions[s];
}

function renderOpp() {
  const top = Object.entries(st.lastEvals)
    .filter(([, e]) => e.score != null)
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, 5);
  $("opp-list").innerHTML = top.length
    ? top.map(([s, e]) => `<li><button type="button" data-sym="${esc(s)}"><strong>${esc(s)}</strong> ${e.score > 0 ? "+" : ""}${fmt(e.score, 0)} · ${esc(e.reason)}</button></li>`).join("")
    : `<li class="muted">Rode “Analisar” ou ligue o robô.</li>`;
}

function renderBotLog() {
  $("bot-log").innerHTML = botLog.length
    ? [...botLog].reverse().map((l) => `<li><span class="muted">${timeStr(l.t)}</span> <strong>${esc(l.sym)}</strong> ${l.action === "buy" ? "comprou" : "vendeu"} · ${esc(l.detail || "")}</li>`).join("")
    : `<li class="muted">Sem operações do robô ainda.</li>`;
}

// ---------- gráfico ----------
let pickerKey = "";
function renderTradePicker() {
  const key = watch.join("|");
  if (key !== pickerKey) {
    $("trade-picker").innerHTML = watch.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
    pickerKey = key;
  }
  $("trade-picker").value = st.sel;
}

let chartSeq = 0;
async function loadChart() {
  const sym = st.sel;
  const seq = ++chartSeq;
  if (!sym) return;
  $("chart-status").textContent = `Carregando ${sym}…`;
  $("chart-status").className = "status";
  try {
    const pts = await hist(st, sym);
    if (seq !== chartSeq) return;
    st.chartPts = pts;
    chart.setType(st.chartType);
    chart.draw(pts, dec(sym));
    $("chart-status").textContent = pts.clamped
      ? "Histórico limitado a 3M na fonte gratuita."
      : `${pts.length} barras · ${sym} · ${st.range}`;
  } catch (e) {
    if (seq !== chartSeq) return;
    chart.draw([], dec(sym));
    const msg = e === "token"
      ? "Gráfico deste ativo pede token Brapi gratuito (campo no topo)."
      : "Sem histórico gratuito para este ativo — cotação segue no monitor.";
    $("chart-status").textContent = msg;
    $("chart-status").className = "status err";
  }
}

function selectSym(s) {
  if (!watch.includes(s)) return;
  st.sel = s;
  renderAll();
  loadChart();
}

// ---------- adicionar / buscar ----------
async function addSym(raw) {
  const s = norm(raw);
  const status = $("watch-status");
  if (!s) return void (status.textContent = "Símbolo inválido (ex.: PETR4, AAPL, BTC).");
  if (FXS[s]) return void (status.textContent = "Câmbio (USDBRL/EURBRL) é referência de conversão, não ativo da carteira.");
  if (watch.includes(s)) return selectSym(s);
  watch.push(s);
  saveWatch(watch);
  st.sel = s;
  status.textContent = `Adicionando ${s}…`;
  await refreshQuotes(true);
  renderAll();
  loadChart();
  status.textContent = st.quotes[s]?.p > 0 ? `${s} no monitor.` : `${s} entrou no monitor, mas a fonte não respondeu cotação — confira o código.`;
}

async function doSearch() {
  const q = $("add-sym").value.trim();
  const box = $("search-results");
  if (!q) return void ($("watch-status").textContent = "Digite um nome ou código e busque.");
  box.hidden = false;
  box.innerHTML = `<button type="button" disabled>Buscando…</button>`;
  try {
    const r = await fetch(`/api/tssearch?q=${encodeURIComponent(q)}`);
    if (!r.ok) throw new Error(`busca: HTTP ${r.status}`);
    const j = await r.json();
    st.searchHits = j.hits || [];
  } catch {
    st.searchHits = null;
  }
  if (st.searchHits === null) {
    box.innerHTML = `<button type="button" disabled>Busca indisponível — suba com ./start.sh (Worker :8788).</button>`;
    return;
  }
  box.innerHTML = st.searchHits.length
    ? st.searchHits.map((h, i) => `<button type="button" data-idx="${i}">${esc(h.s)} · ${esc(h.d)}</button>`).join("")
    : `<button type="button" disabled>Nada encontrado para “${esc(q)}”.</button>`;
}

// ---------- operar manual ----------
function tradeMsg(txt, err = false) {
  const el = $("trade-msg");
  el.textContent = txt;
  el.className = "status" + (err ? " err" : "");
}
function execBuy() {
  const s = st.sel, q = st.quotes[s];
  const pb = freshPrice(s);
  if (pb == null) {
    const sess = sessionStatus(s, st.cls[s]);
    return tradeMsg(sess.open ? "Sem cotação válida (ou antiga demais) — aguarde a próxima consulta." : `Mercado fechado (${sess.label}) — ${sess.detail}.`, true);
  }
  const value = parseNum($("buy-value").value);
  if (value < MIN_ORDER_BRL) return tradeMsg(ERR_MSG.valor_minimo, true);
  const r = buyByValue(sim, s, value, pb, { cur: currencyOf(s, q), at: Date.now() });
  if (!r.ok) return tradeMsg(ERR_MSG[r.error] || r.error, true);
  saveState(sim);
  renderAll();
  tradeMsg(`Compra simulada: ${fmtQty(r.trade.qty)} ${s} por ${fmtBRL(r.trade.valueBRL)} @ ${fmtBRL(pb)}.`);
}
// Vender tudo de um ativo direto da seção Posições (qty inteira; mesma freshness/sessão da venda manual).
function sellAll(sym) {
  const s = sym, q = st.quotes[s];
  const pb = freshPrice(s);
  if (pb == null) {
    const sess = sessionStatus(s, st.cls[s]);
    return tradeMsg(sess.open ? "Sem cotação válida (ou antiga demais) — aguarde a próxima consulta." : `Mercado fechado (${sess.label}) — ${sess.detail}.`, true);
  }
  const pos = sim.positions[s];
  if (!pos || !(pos.qty > 0)) return tradeMsg("Sem posição para vender.", true);
  const r = sellQty(sim, s, pos.qty, pb, { cur: currencyOf(s, q), at: Date.now() });
  if (!r.ok) return tradeMsg(ERR_MSG[r.error] || r.error, true);
  saveState(sim);
  renderAll();
  tradeMsg(`Venda simulada: ${fmtQty(r.trade.qty)} ${s} por ${fmtBRL(r.trade.valueBRL)} · resultado ${signedBRL(r.trade.realizedBRL)}.`);
}
function execSell() {
  const s = st.sel, q = st.quotes[s];
  const pb = freshPrice(s);
  if (pb == null) {
    const sess = sessionStatus(s, st.cls[s]);
    return tradeMsg(sess.open ? "Sem cotação válida (ou antiga demais) — aguarde a próxima consulta." : `Mercado fechado (${sess.label}) — ${sess.detail}.`, true);
  }
  const r = sellQty(sim, s, parseNum($("sell-qty").value), pb, { cur: currencyOf(s, q), at: Date.now() });
  if (!r.ok) return tradeMsg(ERR_MSG[r.error] || r.error, true);
  saveState(sim);
  renderAll();
  tradeMsg(`Venda simulada: ${fmtQty(r.trade.qty)} ${s} por ${fmtBRL(r.trade.valueBRL)} · resultado ${signedBRL(r.trade.realizedBRL)}.`);
}

// ---------- robô ----------
function readCfg() {
  const num = (id, fb, min, max) => {
    const v = parseNum($(id).value);
    return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fb;
  };
  return {
    ...botCfg, // preserva campos sem controle no painel (trailPct, takeSellPct, riskPct, custos...)
    enabled: !!botCfg.enabled,
    mode: BOT_MODES.includes($("cfg-mode").value) ? $("cfg-mode").value : DEFAULT_BOT_CFG.mode,
    stopPct: num("cfg-stop", DEFAULT_BOT_CFG.stopPct, 1, 50),
    takePct: num("cfg-take", DEFAULT_BOT_CFG.takePct, 1, 100),
    maxPositions: Math.round(num("cfg-maxpos", DEFAULT_BOT_CFG.maxPositions, 1, 20)),
    cooldownMin: num("cfg-cooldown", DEFAULT_BOT_CFG.cooldownMin, 0, 10080),
    intervalSec: Math.round(num("cfg-interval", DEFAULT_BOT_CFG.intervalSec, 15, 3600)),
    maxVolPct: num("cfg-vol", DEFAULT_BOT_CFG.maxVolPct, 1, 100),
    robotBudgetPct: num("cfg-robot-budget", DEFAULT_BOT_CFG.robotBudgetPct, 1, 1000),
    markets: marketsForChoice($("cfg-market").value),
  };
}
function paintMarkets() {
  const names = botCfg.markets.map((m) => MARKET_LABELS[m] || m);
  $("market-hint").textContent = names.length ? `Mercados: ${names.join(", ")}.` : "Nenhum mercado selecionado — o robô não opera.";
}
function paintAutopilot() {
  const on = !!botCfg.enabled;
  const b = $("btn-autopilot");
  b.setAttribute("aria-pressed", String(on));
  b.textContent = on ? "Desativar autopiloto" : "Ativar autopiloto (simulado)";
}
function fillCfg() {
  $("cfg-mode").value = botCfg.mode;
  $("cfg-stop").value = botCfg.stopPct;
  $("cfg-take").value = botCfg.takePct;
  $("cfg-maxpos").value = botCfg.maxPositions;
  $("cfg-cooldown").value = botCfg.cooldownMin;
  $("cfg-interval").value = botCfg.intervalSec;
  $("cfg-vol").value = botCfg.maxVolPct;
  $("cfg-robot-budget").value = botCfg.robotBudgetPct ?? DEFAULT_BOT_CFG.robotBudgetPct;
  $("cfg-market").value = choiceForMarkets(botCfg.markets);
  $("bot-status").textContent = botCfg.enabled ? "Autopiloto ligado — rodadas automáticas ativas." : "Autopiloto desligado — nenhuma ordem nova.";
  paintMarkets();
  paintAutopilot();
}
function logBot(entry) {
  botLog = [...botLog, entry].slice(-50);
  saveBotLog(botLog);
  renderBotLog();
}

let botRunning = false;
async function botRun(manual = false) {
  if (botRunning) return;
  botRunning = true;
  $("btn-analyze").disabled = true;
  $("bot-status").textContent = "Robô analisando monitor…";
  try {
    await refreshQuotes(true);
    const cfg = readCfg();
    botCfg = cfg;
    saveBotCfg(cfg);
    let acts = 0;
    const tally = {};
    const bump = (k) => { tally[k] = (tally[k] || 0) + 1; };
    const costs = { spreadPct: cfg.spreadPct ?? 0, slippagePct: cfg.slippagePct ?? 0 }; // custo simulado por lado
    const marketOfSym = (sym) => marketOf(sym, st.cls[sym]);
    const prices = pricesBRL();
    const roundEquity = valuation(sim, prices, costs).equity; // patrimônio no início da rodada (base dos caps)
    // R$ já investido numa classe (p/ cap maxClassPct), recalculado ao vivo (compras anteriores na rodada contam)
    const classExposureNow = (cls) => Object.entries(sim.positions)
      .reduce((a, [s, p]) => (marketOfSym(s) === cls ? a + p.qty * (prices[s] ?? p.avgBRL) : a), 0);
    const classRoom = (cls) => Math.max(0, roundEquity * ((cfg.maxClassPct ?? 30) / 100) - classExposureNow(cls));
    // % do patrimônio disponível pro robô no total (não só caixa); ajustável mesmo com robô rodando
    const totalInvestedNow = () => Object.entries(sim.positions).reduce((a, [s, p]) => a + p.qty * (prices[s] ?? p.avgBRL), 0);
    const robotRoom = () => Math.max(0, roundEquity * ((cfg.robotBudgetPct ?? 100) / 100) - totalInvestedNow());
    // passo 1: coleta avaliações sem mutar nada; vendas saem antes; compras ranqueadas por score
    const sells = [], buys = [];
    for (const sym of watch) {
      const sess = sessionStatus(sym, st.cls[sym]);
      if (!sess.open) {
        st.lastEvals[sym] = { action: "hold", reason: `pregão fechado (${sess.label})`, score: null, indicators: {} };
        bump("Pregão fechado");
        continue;
      }
      const market = marketOfSym(sym);
      if (!cfg.markets.includes(market)) {
        st.lastEvals[sym] = { action: "hold", reason: `fora do filtro (${MARKET_LABELS[market] || market})`, score: null, indicators: {} };
        bump("Fora do filtro");
        continue;
      }
      const q = st.quotes[sym];
      const pb = freshPrice(sym);
      if (!q?.p || pb == null) {
        st.lastEvals[sym] = { action: "hold", reason: "cotação ausente/antiga", score: null, indicators: {} };
        bump(reasonBucket("cotação ausente/antiga"));
        continue;
      }
      let closes, highs, lows;
      try {
        const pts = await hist({ cls: st.cls, tok: st.tok, range: modePreset(cfg.mode).range, sel: sym }, sym);
        const bars = pts || [];
        closes = bars.map((p) => p.c);
        highs = bars.map((p) => (Number(p.h) > 0 ? Number(p.h) : p.c)); // sem h da fonte = c
        lows = bars.map((p) => (Number(p.l) > 0 ? Number(p.l) : p.c));
      } catch {
        st.lastEvals[sym] = { action: "hold", reason: "sem histórico gratuito", score: null, indicators: {} };
        bump(reasonBucket("sem histórico gratuito"));
        continue;
      }
      const pos = sim.positions[sym] || null;
      if (pos) pos.peakBRL = Math.max(pos.peakBRL ?? pb, pb); // trailing stop: pico em BRL não baixa
      const lastSell = [...sim.trades].reverse().find((t) => t.sym === sym && t.side === "sell" && t.origin === "bot");
      const ev = evaluate({
        cfg, sym, closes, highs, lows, priceBRLNow: pb,
        position: pos, // completa: qty, avgBRL, peakBRL, openedAt, taken
        positionCount: Object.keys(sim.positions).length,
        cashBRL: sim.cash,
        equityBRL: roundEquity,
        classExposureBRL: classExposureNow(market),
        lastSellAt: lastSell ? lastSell.t : null,
        now: Date.now(),
      });
      st.lastEvals[sym] = ev;
      if (ev.action === "hold") bump(reasonBucket(ev.reason));
      if (ev.action === "sell" && pos) sells.push({ sym, ev, pb, q, pos, market });
      else if (ev.action === "buy") buys.push({ sym, ev, pb, q, market });
    }
    // passo 2a: vendas primeiro (libera caixa, reduz exposição); parcial preserva o resto + marca taken
    for (const { sym, ev, pb, q, pos } of sells) {
      const cur = sim.positions[sym];
      if (!cur || !(cur.qty > 0)) continue;
      const qty = Math.min(ev.sellQty ?? cur.qty, cur.qty);
      const r = sellQty(sim, sym, qty, pb, { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: Date.now() }, costs);
      if (r.ok) {
        acts++;
        bump("Vendas");
        if (sim.positions[sym] && qty < cur.qty) sim.positions[sym].taken = true; // venda parcial no alvo já realizada
        logBot({ t: Date.now(), sym, action: "sell", detail: `${signedBRL(r.trade.realizedBRL)} · ${ev.reason}` });
      }
    }
    // passo 2b: compras ranqueadas por score (melhor oportunidade primeiro), até maxPositions/caixa/caps
    buys.sort((a, b) => (b.ev.score ?? -Infinity) - (a.ev.score ?? -Infinity));
    for (const { sym, ev, pb, q, market } of buys) {
      if (!sim.positions[sym] && Object.keys(sim.positions).length >= cfg.maxPositions) { bump("Limite de posições"); break; } // slot só p/ nova
      const room = Math.min(sim.cash, classRoom(market), robotRoom()); // cap classe + total robô + caixa
      const value = Math.min(ev.valueBRL, room);
      if (!(value >= MIN_ORDER_BRL)) { bump("Caixa baixo"); continue; }
      const r = buyByValue(sim, sym, value, pb, { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: Date.now() }, costs);
      if (r.ok) {
        acts++;
        bump("Compras");
        logBot({ t: Date.now(), sym, action: "buy", detail: `${fmtBRL(r.trade.valueBRL)} · ${ev.reason}` });
      }
    }
    saveState(sim);
    renderAll();
    st.nextBotAt = Date.now() + cfg.intervalSec * 1000;
    $("bot-status").textContent = `Última rodada ${timeStr(Date.now())} · ${acts} operação(ões)${cfg.enabled ? ` · próxima em ${cfg.intervalSec}s` : ""}`;
    const parts = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${v} ${k.toLowerCase()}`);
    $("bot-reasons").textContent = `${watch.length} analisados · ${parts.join(" · ")}`;
  } finally {
    $("btn-analyze").disabled = false;
    botRunning = false;
  }
}

$("pos-body").addEventListener("click", (e) => {
  const sell = e.target.closest("button[data-pos-sell]");
  if (sell) return sellAll(sell.dataset.posSell);
  const add = e.target.closest("button[data-pos-add]");
  if (add) return openAdd(add.dataset.posAdd);
});
// Aumentar posição manual (injeção de capital): popup pede % da posição atual (padrão 10, +/-).
// value = valor atual da posição × pct; piso MIN_ORDER_BRL; cap caixa; mesmas guardas da compra manual.
function addCurrentValueBRL(sym) {
  const pos = sim.positions[sym];
  const pb = freshPrice(sym);
  return pos && pb != null ? pos.qty * pb : null;
}
function openAdd(sym) {
  const dlg = $("add-pos-dialog");
  if (!dlg || !sim.positions[sym]) return;
  $("add-pos-sym").textContent = sym;
  $("add-pos-cur").textContent = fmtBRL(addCurrentValueBRL(sym) ?? 0);
  $("add-pos-pct").value = 10;
  paintAddPreview();
  if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
}
// Validação de momento (sem LLM; usa `evaluate`/`st.lastEvals`, o mesmo núcleo do robô).
// blocks = impede; warnings = avisa "não é o momento". Recheck na execução.
function validateAdd(sym, pct) {
  const pos = sim.positions[sym], pb = freshPrice(sym), ev = st.lastEvals[sym];
  const blocks = [], warnings = [];
  if (!pos || !(pos.qty > 0)) blocks.push("sem posição aberta");
  if (pb == null) { const s = sessionStatus(sym, st.cls[sym]); blocks.push(s.open ? "sem cotação fresca" : `mercado fechado (${s.label})`); }
  const cur = pos && pb != null ? pos.qty * pb : 0;
  const value = Math.max(MIN_ORDER_BRL, cur * Math.max(0, Number(pct) || 0) / 100);
  if (value < MIN_ORDER_BRL) blocks.push(`mínimo R$ ${fmt(MIN_ORDER_BRL, 0)}`);
  if (value > sim.cash + 1e-9) blocks.push("caixa insuficiente");
  // sinal de momento (mesma régua do robô; `ev` do último `evaluate`)
  let signal = "";
  if (ev && ev.action) {
    if (ev.action === "sell") warnings.push(`robô sinaliza SAÍDA (${ev.reason})`);
    else if (ev.action === "hold" && !/posição mantida/.test(ev.reason || "")) warnings.push(`não é o momento (${ev.reason})`);
    else if (ev.action === "buy") signal = `robô sinaliza entrada (${ev.reason})`;
    else signal = `posição ok (${ev.reason || "mantida"})`;
  } else signal = "sem sinal do robô ainda (ative/rode o robô p/ checar momento)";
  return { ok: blocks.length === 0, blocks, warnings, value, cur, signal, ev };
}
function paintAddPreview() {
  const sym = $("add-pos-sym").textContent;
  const pct = Math.max(1, Number(parseNum($("add-pos-pct").value)) || 0);
  $("add-pos-pct-out").textContent = String(pct);
  const v = validateAdd(sym, pct);
  $("add-pos-amount").textContent = fmtBRL(Math.min(v.value, sim.cash));
  const msg = v.blocks.length ? `Bloqueado: ${v.blocks.join("; ")}.`
    : v.warnings.length ? `⚠ Não é o momento: ${v.warnings.join("; ")}. Confirma mesmo assim?`
    : `✓ ${v.signal}. Confirma?`;
  $("add-pos-warn").textContent = msg;
  $("add-pos-warn").className = "muted small " + (v.blocks.length ? "dn" : v.warnings.length ? "warn" : "up");
  $("add-pos-ok").disabled = v.blocks.length > 0; // warnings não bloqueiam; user confirma
}
$("add-pos-dec").addEventListener("click", () => { $("add-pos-pct").value = Math.max(1, (Number(parseNum($("add-pos-pct").value)) || 10) - 1); paintAddPreview(); });
$("add-pos-inc").addEventListener("click", () => { $("add-pos-pct").value = (Number(parseNum($("add-pos-pct").value)) || 10) + 1; paintAddPreview(); });
$("add-pos-pct").addEventListener("input", paintAddPreview);
$("add-pos-cancel").addEventListener("click", () => $("add-pos-dialog").close());
$("add-pos-form").addEventListener("submit", (e) => { e.preventDefault(); addTo($("add-pos-sym").textContent, Number(parseNum($("add-pos-pct").value)) || 10); $("add-pos-dialog").close(); });
function addTo(sym, pct = 10) {
  const s = sym, q = st.quotes[s];
  const pb = freshPrice(s);
  if (pb == null) {
    const sess = sessionStatus(s, st.cls[s]);
    return tradeMsg(sess.open ? "Sem cotação válida (ou antiga demais) — aguarde a próxima consulta." : `Mercado fechado (${sess.label}) — ${sess.detail}.`, true);
  }
  const pos = sim.positions[s];
  if (!pos || !(pos.qty > 0)) return tradeMsg("Sem posição para aumentar.", true);
  const v = validateAdd(s, pct); // rechecka momento + limites na hora da operação
  if (!v.ok) return tradeMsg(`Aumentar bloqueado: ${v.blocks.join("; ")}.`, true);
  const value = Math.max(MIN_ORDER_BRL, v.cur * Math.max(0, pct) / 100); // % da posição atual
  if (value > sim.cash + 1e-9) return tradeMsg(ERR_MSG.saldo_insuficiente || "saldo_insuficiente", true);
  const r = buyByValue(sim, s, Math.min(value, sim.cash), pb, { cur: currencyOf(s, q), at: Date.now() });
  if (!r.ok) return tradeMsg(ERR_MSG[r.error] || r.error, true);
  saveState(sim);
  renderAll();
  const aviso = v.warnings.length ? ` ⚠ (${v.warnings.join("; ")})` : "";
  tradeMsg(`Aumentado +${pct}%: +${fmtBRL(r.trade.valueBRL)} em ${s} · ${fmtQty(r.trade.qty)} @ ${fmtBRL(pb)}.${aviso}`);
}

// Popup com o gráfico: mini-gráfico clicável abre <dialog id="chart-dialog"> com `#cv`.
// Gráfico removido da tela principal; só existe no popup. Fechar: botão, Esc, backdrop.
function openChart(sym) {
  const dlg = $("chart-dialog");
  if (!dlg) return;
  if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
  if (sym && sym !== st.sel && watch.includes(sym)) return selectSym(sym); // selectSym -> renderAll + loadChart
  renderAll();
  loadChart();
  requestAnimationFrame(() => window.dispatchEvent(new Event("resize"))); // ResizeObserver reajusta `#cv` no popup
}
$("chart-close").addEventListener("click", () => $("chart-dialog").close());
$("chart-dialog").addEventListener("click", (e) => { if (e.target === $("chart-dialog")) $("chart-dialog").close(); });

// ---------- eventos ----------
$("add-form").addEventListener("submit", (e) => { e.preventDefault(); addSym($("add-sym").value); $("add-sym").value = ""; });
$("btn-search").addEventListener("click", doSearch);
$("search-results").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-idx]");
  if (!b) return;
  const hit = (st.searchHits || [])[Number(b.dataset.idx)];
  $("search-results").hidden = true;
  if (hit) addSym(hit.s.split(":").pop());
});
$("watch-body").addEventListener("click", (e) => {
  const sp = e.target.closest("button[data-spark]");
  if (sp) { e.stopPropagation(); return openChart(sp.dataset.spark); }
  const rm = e.target.closest("button[data-rm]");
  const tr = e.target.closest("tr[data-sym]");
  if (rm) {
    const s = rm.dataset.rm;
    if (sim.positions[s]) return void ($("watch-status").textContent = `${s} tem posição aberta — venda antes de remover do monitor.`);
    watch = watch.filter((x) => x !== s);
    saveWatch(watch);
    if (st.sel === s) st.sel = watch[0];
    delete st.lastEvals[s];
    renderAll();
    loadChart();
    wsConnect();
    return;
  }
  if (tr) selectSym(tr.dataset.sym);
});
$("watch-body").addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches("tr[data-sym]")) {
    e.preventDefault();
    selectSym(e.target.dataset.sym);
  }
});
$("opp-list").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-sym]");
  if (b) selectSym(b.dataset.sym);
});
$("range").value = st.range;
$("range").addEventListener("change", (e) => {
  st.range = e.target.value;
  try { localStorage.setItem("cs-range", st.range); } catch {}
  loadChart();
});
document.querySelectorAll("button[data-type]").forEach((b) =>
  b.addEventListener("click", () => {
    st.chartType = b.dataset.type;
    document.querySelectorAll("button[data-type]").forEach((x) => x.classList.toggle("is-on", x === b));
    chart.setType(st.chartType);
  }),
);
$("trade-picker").addEventListener("change", (e) => selectSym(e.target.value));
$("btn-reset").addEventListener("click", () => {
  if (!confirm("Resetar a simulação? Saldo volta ao inicial fictício e posições/histórico são apagados neste navegador.")) return;
  sim = newState();
  saveState(sim);
  botLog = [];
  saveBotLog(botLog);
  st.lastEvals = {};
  renderAll();
  renderBotLog();
  tradeMsg("Simulação resetada. Saldo fictício restaurado.");
});
$("tok").value = loadTok();
$("tok").addEventListener("change", (e) => {
  st.tok = e.target.value.trim();
  saveTok(st.tok);
  loadChart();
});
$("buy-value").addEventListener("input", (e) => {
  const el = e.target;
  el.value = formatBRLInput(el.value);
  el.setSelectionRange(el.value.length, el.value.length);
  renderTradePanel();
});
document.querySelectorAll("button[data-buy]").forEach((b) =>
  b.addEventListener("click", () => {
    $("buy-value").value = fmt(Number(b.dataset.buy), 2);
    renderTradePanel();
  }),
);
$("btn-buy").addEventListener("click", execBuy);
$("btn-sell").addEventListener("click", execSell);
document.querySelectorAll("button[data-pct]").forEach((b) =>
  b.addEventListener("click", () => {
    const pos = sim.positions[st.sel];
    if (!pos) return void tradeMsg("Sem posição neste ativo.", true);
    const qty = (pos.qty * Number(b.dataset.pct)) / 100;
    $("sell-qty").value = String(Math.round(qty * 1e8) / 1e8).replace(".", ",");
  }),
);
for (const id of ["cfg-stop", "cfg-take", "cfg-maxpos", "cfg-cooldown", "cfg-interval", "cfg-vol", "cfg-robot-budget"])
  $(id).addEventListener("change", () => {
    botCfg = readCfg();
    saveBotCfg(botCfg);
    st.nextBotAt = Date.now() + botCfg.intervalSec * 1000;
  });
$("cfg-mode").addEventListener("change", () => {
  const preset = modePreset($("cfg-mode").value);
  botCfg = readCfg();
  saveBotCfg(botCfg);
  // Só sugere risco compatível com a janela nova; o usuário pode editar depois.
  $("cfg-stop").value = preset.stopPct;
  $("cfg-take").value = preset.takePct;
  $("cfg-vol").value = preset.maxVolPct;
  botCfg = readCfg();
  saveBotCfg(botCfg);
  $("bot-status").textContent = `Estratégia: ${preset.label} — stop ${preset.stopPct}%, alvo ${preset.takePct}%, vol. máx. ${preset.maxVolPct}%.`;
});
$("cfg-market").addEventListener("change", () => {
  botCfg = readCfg();
  saveBotCfg(botCfg);
  paintMarkets();
});
$("btn-autopilot").addEventListener("click", () => {
  botCfg.enabled = !botCfg.enabled;
  saveBotCfg(botCfg);
  paintAutopilot();
  if (botCfg.enabled) {
    st.nextBotAt = Date.now();
    $("bot-status").textContent = "Autopiloto ligado — primeira rodada a seguir.";
    botRun(false);
  } else {
    st.nextBotAt = Infinity;
    $("bot-status").textContent = "Autopiloto desligado — nenhuma ordem nova.";
  }
});
$("btn-analyze").addEventListener("click", () => botRun(true));

// ---------- boot ----------
fillCfg();
// Opt-in explícito pela URL: liga ao abrir, sem clicar. Padrão segue desligado.
if (new URLSearchParams(location.search).get("auto") === "1") {
  botCfg.enabled = true;
  saveBotCfg(botCfg);
  st.nextBotAt = Date.now();
  $("bot-status").textContent = "Modo automático ligado — primeira rodada a seguir.";
  paintAutopilot();
}
renderBotLog();
renderAll();
await refreshQuotes(true);
loadChart();
setInterval(() => { if (!document.hidden) refreshQuotes(); }, 20000);
setInterval(() => {
  if (botCfg.enabled && Date.now() >= st.nextBotAt) botRun(false);
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshQuotes();
});
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload());
  setInterval(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {}), 3600000);
}
