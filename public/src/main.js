// Carteira Simulada — bootstrap + UI. Sem framework: monitor (providers.js do
// trading-stock), gráfico (chart.js), carteira (portfolio.js) e robô (bot.js).
// Tudo simulado, tudo em localStorage (store.js). Sem login, sem D1, sem ordem real.
import { quotes, hist } from "./providers.js";
import { norm, fmt, F, dec, priceDec, FXS, sparklineSVG, fmtPct, formatBRLInput } from "./symbols.js";
import { createChart } from "./chart.js";
import { connectMiniTicker } from "./live.js";
import { buyByValue, sellQty, valuation, priceBRL, currencyOf, newState, MIN_ORDER_BRL, addValueBRL, openShort, coverShortQty } from "./portfolio.js";
import { evaluate, reasonBucket, modePreset, BOT_MODES, DEFAULT_BOT_CFG, orderBuys, orderSells } from "./bot.js";
import { sessionStatus, marketOf, normalizeMarkets, marketsForChoice, choiceForMarkets, MARKET_LABELS } from "./market.js";
import { loadState, saveState, loadWatch, loadWatchAuto, saveWatch, loadCls, saveCls, loadBotCfg, saveBotCfg, safeBotConfig, loadBotLog, saveBotLog, loadTok, saveTok, loadCapital, saveCapital } from "./store.js";
import { discoverWatchlist, composeWatchlist, WATCH_PRESETS, universeFor } from "./discovery.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const timeStr = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "America/Sao_Paulo" });
const dateTimeStr = (t) => new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
const fmtBRL = (v, d = 2) => (v == null || Number.isNaN(v) ? "—" : "R$ " + fmt(v, d));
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
  posicao_vendida: "Há posição vendida (short) neste ativo.",
  sem_posicao_vendida: "Sem posição vendida para cobrir.",
  posicao_aberta: "Já há posição comprada neste ativo.",
};

let sim = loadState();
let watch = loadWatch();
let botCfg = loadBotCfg();
let botLog = loadBotLog();
const simCosts = () => ({ spreadPct: botCfg.spreadPct ?? 0, slippagePct: botCfg.slippagePct ?? 0, feePct: botCfg.feePct ?? 0 });
// Robô desligado + carteira montada automaticamente = monitor limpo (só posições abertas).
// Lista adicionada à mão não é apagada ao recarregar.
if (!botCfg.enabled && loadWatchAuto()) {
  watch = Object.keys(sim.positions);
  saveWatch(watch, false);
}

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
  dayBase: {},
  spark: {},
  val: null,
  nextBotAt: botCfg.enabled ? Date.now() + 2000 : Infinity,
};
if (!watch.includes(st.sel)) st.sel = watch[0];

const chart = createChart($("cv"), (d) => {
  $("ohlc").textContent = !d
    ? ""
    : `A ${F(d.o, priceDec(st.sel, d.o))} · Máx ${F(d.h, priceDec(st.sel, d.h))} · Mín ${F(d.l, priceDec(st.sel, d.l))} · F ${F(d.c, priceDec(st.sel, d.c))}`;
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
// Posição aberta do robô NÃO sai do monitor: venda antes de remover e mantém `st.cls` vivo p/ cotar.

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
        if (Number.isFinite(qs[s].v)) {
          const base = qs[s].p - qs[s].v; // scanner TV: change_abs + close -> base da variação (tem prioridade sobre open Binance)
          if (base > 0) st.dayBase[s] = base;
        }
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
    ({ symbol, price, open }) => {
      const s = byBn.get(symbol);
      if (!s || !(price > 0)) return;
      const prev = st.quotes[s] || {};
      if (prev.p > 0 && price !== prev.p) { st.tickAt[s] = Date.now(); st.tickDir[s] = price > prev.p ? 1 : -1; }
      // WS traz preço + abertura: recalcula variação vs base diária, como o trading-stock.
      // `dayBase` separado evita base=price-q.v derivar tick a tick; `v`/`pc` não viram movimento só entre ticks.
      let base = st.dayBase[s];
      if (!(base > 0) && Number.isFinite(open) && open > 0) base = st.dayBase[s] = open;
      const v = base > 0 ? price - base : (Number.isFinite(prev.v) ? prev.v : 0);
      const pc = base > 0 ? (v / base) * 100 : (Number.isFinite(prev.pc) ? prev.pc : 0);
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

// Seleção de texto em andamento dentro de `el`: não reescreve o DOM, senão o próximo
// tick de cotação destrói a seleção e a cópia some. Volta a renderizar quando a seleção cair.
function selectionInside(el) {
  const sel = window.getSelection?.();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return false;
  const node = sel.anchorNode;
  return !!(node && el.contains(node.nodeType === 1 ? node : node.parentElement));
}
function renderAll() {
  const prices = pricesBRL();
  const val = valuation(sim, prices, simCosts());
  st.val = val;
  $("watch-count").textContent = `${watch.length} ativo${watch.length === 1 ? "" : "s"}`;
  $("watch-empty").hidden = watch.length > 0;

  const freeCash = val.equity - val.committed; // patrimônio − valor investido em posições (a custo)
  $("k-cash").textContent = fmtBRL(freeCash);
  $("k-invested").textContent = fmtBRL(val.committed); // investido a custo, positivo (short não vira negativo)
  $("k-realized").textContent = signedBRL(val.realized);
  paintPnl($("k-realized"), val.realized);
  $("k-open").textContent = signedBRL(val.unrealized);
  paintPnl($("k-open"), val.unrealized);
  $("k-total").textContent = signedBRL(val.totalPnl);
  paintPnl($("k-total"), val.totalPnl);
  $("unpriced").hidden = val.priced;

  // Monitor
  if (!selectionInside($("watch-body"))) $("watch-body").innerHTML = watch.map((s) => {
    const q = st.quotes[s];
    const pb = prices[s];
    const pos = sim.positions[s];
    const posPnl = pos && pb != null ? (pb - pos.avgBRL) * pos.qty : null;
    const posTxt = pos
      ? `${fmtQty(Math.abs(pos.qty))}<span class="sym-sub">${posPnl != null ? `<span class="${posPnl >= 0 ? "up" : "dn"}">${signedBRL(posPnl)}</span>` : "sem preço"}</span>`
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
      <td class="num${tick}${staticTick}"${tickStyle}>${q?.p > 0 ? F(q.p, priceDec(s, q.p)) : "—"}${pb != null && q?.cur === "USD" ? `<span class="sym-sub">R$ ${F(pb, priceDec(s, pb))}</span>` : ""}</td>
      <td class="num ${pc == null ? "" : pc >= 0 ? "up" : "dn"}${tick}${staticTick}"${tickStyle}>${pc == null ? "—" : fmtPct(pc)}</td>
      <td class="num">${posTxt}</td>
      <td class="num">${sig}</td>
      <td class="spark-cell"><button type="button" class="spark-btn" data-spark="${esc(s)}" aria-label="Ampliar mini-gráfico de ${esc(s)}">${mini}</button></td>
      <td class="num"><button type="button" class="rm-btn" data-rm="${esc(s)}" aria-label="Remover ${esc(s)} do monitor">×</button></td>
    </tr>`;
  }).join("");

  // Posições
  $("pos-empty").hidden = val.rows.length > 0;
  if (!selectionInside($("pos-body"))) $("pos-body").innerHTML = val.rows.map((r) => `<tr>
    <td><strong>${esc(r.sym)}</strong>${r.short ? `<span class="sym-sub">vendido (short)</span>` : ""}</td>
    <td class="num">${r.short ? fmtQty(-r.qty) : fmtQty(r.qty)}</td>
    <td class="num">${fmtBRL(r.avgBRL, priceDec(r.sym, r.avgBRL))}</td>
    <td class="num">${r.priceBRL != null ? fmtBRL(r.priceBRL, priceDec(r.sym, r.priceBRL)) : "—"}</td>
    <td class="num">${r.valueBRL != null ? fmtBRL(r.valueBRL) : "—"}</td>
    <td class="num ${r.pnlBRL == null ? "" : r.pnlBRL >= 0 ? "up" : "dn"}">${r.pnlBRL != null ? `${signedBRL(r.pnlBRL)} (${fmtPct(r.pnlPct)})` : "—"}</td>
    <td class="num">${r.short
      ? `<button type="button" class="rm-btn" data-pos-cover="${esc(r.sym)}" aria-label="Cobrir posição vendida de ${esc(r.sym)}">Cobrir</button>`
      : `<button type="button" class="rm-btn" data-pos-add="${esc(r.sym)}" aria-label="Aumentar posição de ${esc(r.sym)}">Aumentar</button> <button type="button" class="rm-btn" data-pos-sell="${esc(r.sym)}" aria-label="Vender toda a posição de ${esc(r.sym)}">Vender</button>`}</td>
  </tr>`).join("");

  // Histórico (mais recentes primeiro)
  const trades = [...sim.trades].reverse().slice(0, 30);
  $("trades-empty").hidden = trades.length > 0;
  if (!selectionInside($("trades-body"))) $("trades-body").innerHTML = trades.map((t) => `<tr>
    <td>${dateTimeStr(t.t)}</td>
    <td><strong>${esc(t.sym)}</strong></td>
    <td class="${t.side === "buy" ? "up" : "dn"}">${t.short ? (t.side === "sell" ? "Short" : "Cobrir") : (t.side === "buy" ? "Compra" : "Venda")}</td>
    <td class="num">${fmtQty(t.qty)}</td>
    <td class="num">${fmtBRL(t.priceBRL)}</td>
    <td class="num">${fmtBRL(t.valueBRL)}</td>
    <td class="num ${t.realizedBRL == null ? "" : t.realizedBRL >= 0 ? "up" : "dn"}">${t.realizedBRL != null ? signedBRL(t.realizedBRL) : "—"}</td>
    <td title="${esc(t.reason || "")}">${t.origin === "bot" ? "Robô" : "Manual"}${t.reason ? `<span class="sym-sub">${esc(t.reason)}</span>` : ""}</td>
  </tr>`).join("");

  renderTradePicker();
  renderTradePanel(prices);
  renderScan();
  renderOpp();
}

function renderTradePanel(prices = pricesBRL()) {
  const s = st.sel;
  const q = st.quotes[s];
  const pb = prices[s];
  $("trade-sym").textContent = s ? `(${s})` : "";
  $("trade-price").textContent = q?.p > 0 ? `${F(q.p, priceDec(s, q.p))} ${currencyOf(s, q)}` : "—";
  $("trade-price-brl").textContent = pb != null && q?.cur === "USD" ? `≈ ${fmtBRL(pb)}` : "";
  const ts = st.quoteTs[s];
  $("trade-quote-when").textContent = ts
    ? `última cotação ${timeStr(ts)}${Date.now() - ts > 600000 ? " (antiga — atualize antes de operar)" : ""}`
    : "sem cotação ainda";
  const value = parseNum($("buy-value").value);
  $("buy-preview").textContent =
    pb != null && value > 0 ? `≈ ${fmtQty(value / pb)} ${s} · caixa após: ${fmtBRL(sim.cash - value)}` : "Informe o valor em R$ para ver a quantidade.";
  const canTrade = freshPrice(s) != null;
  const shortPos = sim.positions[s]?.qty < 0;
  $("btn-buy").disabled = !canTrade || shortPos; // short fecha pelo botão Cobrir em Posições
  $("btn-sell").disabled = !canTrade || !sim.positions[s] || shortPos;
}

function renderScan() {
  const body = $("scan-body");
  if (!body) return;
  const diag = (v, d = 1) => (v == null || !Number.isFinite(v) ? "—" : F(v, d));
  if (!watch.length) { body.innerHTML = `<tr><td colspan="8" class="muted">Monitor vazio.</td></tr>`; return; }
  body.innerHTML = watch.map((sym) => {
    const ev = st.lastEvals[sym] || {};
    const i = ev.indicators || {};
    const regime = i.regime === "up" ? "alta" : i.regime === "down" ? "baixa" : "—";
    const reason = esc(ev.reason || "sem rodada ainda");
    const blocked = esc(ev.blocked || "");
    return `<tr>
      <td><strong>${esc(sym)}</strong></td>
      <td>${regime}</td>
      <td class="num">${diag(i.smaFast, 4)} / ${diag(i.smaSlow, 4)}</td>
      <td class="num">${diag(i.ret20, 1)}</td>
      <td class="num">${diag(i.rsi, 0)}</td>
      <td class="num">${diag(i.vol, 1)}</td>
      <td>${reason}</td>
      <td class="${blocked ? "dn" : "muted"}">${blocked || "—"}</td>
    </tr>`;
  }).join("");
}

function renderOpp() {
  const top = Object.entries(st.lastEvals)
    .filter(([, e]) => e.score != null)
    .sort((a, b) => Math.abs(b[1].score) - Math.abs(a[1].score)) // força do sinal: short (score negativo) também aparece
    .slice(0, 5);
  $("opp-list").innerHTML = top.length
    ? top.map(([s, e]) => `<li><button type="button" data-sym="${esc(s)}"><strong>${esc(s)}</strong> ${e.score > 0 ? "+" : ""}${fmt(e.score, 0)} · ${esc(e.reason)}</button></li>`).join("")
    : `<li class="muted">Rode “Analisar” ou ligue o robô.</li>`;
}

const BOT_ACTION_LABEL = { buy: "comprou", sell: "vendeu", short: "vendeu a descoberto", cover: "cobriu" };
function renderBotLog() {
  $("bot-log").innerHTML = botLog.length
    ? [...botLog].reverse().map((l) => `<li><span class="muted">${timeStr(l.t)}</span> <strong>${esc(l.sym)}</strong> ${BOT_ACTION_LABEL[l.action] || l.action} · ${esc(l.detail || "")}</li>`).join("")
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
  const r = buyByValue(sim, s, value, pb, { cur: currencyOf(s, q), at: Date.now() }, simCosts());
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
  const r = sellQty(sim, s, pos.qty, pb, { cur: currencyOf(s, q), at: Date.now() }, simCosts());
  if (!r.ok) return tradeMsg(ERR_MSG[r.error] || r.error, true);
  saveState(sim);
  renderAll();
  tradeMsg(`Venda simulada: ${fmtQty(r.trade.qty)} ${s} por ${fmtBRL(r.trade.valueBRL)} · resultado ${signedBRL(r.trade.realizedBRL)}.`);
}
// Cobrir tudo de uma posição vendida (short) direto da seção Posições.
function coverAll(sym) {
  const s = sym, q = st.quotes[s];
  const pb = freshPrice(s);
  if (pb == null) {
    const sess = sessionStatus(s, st.cls[s]);
    return tradeMsg(sess.open ? "Sem cotação válida (ou antiga demais) — aguarde a próxima consulta." : `Mercado fechado (${sess.label}) — ${sess.detail}.`, true);
  }
  const pos = sim.positions[s];
  if (!pos || pos.qty >= 0) return tradeMsg("Sem posição vendida para cobrir.", true);
  const r = coverShortQty(sim, s, -pos.qty, pb, { cur: currencyOf(s, q), at: Date.now() }, simCosts());
  if (!r.ok) return tradeMsg(ERR_MSG[r.error] || r.error, true);
  saveState(sim);
  renderAll();
  tradeMsg(`Short coberto: ${fmtQty(r.trade.qty)} ${s} @ ${fmtBRL(pb)} · resultado ${signedBRL(r.trade.realizedBRL)}.`);
}
function execSell() {
  const s = st.sel, q = st.quotes[s];
  const pb = freshPrice(s);
  if (pb == null) {
    const sess = sessionStatus(s, st.cls[s]);
    return tradeMsg(sess.open ? "Sem cotação válida (ou antiga demais) — aguarde a próxima consulta." : `Mercado fechado (${sess.label}) — ${sess.detail}.`, true);
  }
  const r = sellQty(sim, s, parseNum($("sell-qty").value), pb, { cur: currencyOf(s, q), at: Date.now() }, simCosts());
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
    shortEnabled: !!$("cfg-short").checked,

    cooldownMin: num("cfg-cooldown", DEFAULT_BOT_CFG.cooldownMin, 0, 10080),
    intervalSec: Math.round(num("cfg-interval", DEFAULT_BOT_CFG.intervalSec, 15, 3600)),
    maxVolPct: num("cfg-vol", DEFAULT_BOT_CFG.maxVolPct, 1, 100),
    robotBudgetPct: num("cfg-robot-budget", DEFAULT_BOT_CFG.robotBudgetPct, 1, 1000),
    markets: marketsForChoice($("cfg-market").value),
  };
}
function paintMarkets() {
  const preset = WATCH_PRESETS[universeFor($("cfg-market").value)] || WATCH_PRESETS.all;
  $("market-hint").textContent = `${preset.label}: o autopiloto remonta o monitor com as maiores oportunidades desse mercado ao ligar.`;
  paintAutopilot();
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
  $("cfg-short").checked = botCfg.shortEnabled !== false;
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
  $("bot-status").textContent = "Robô analisando monitor…";
  try {
    await refreshQuotes(true);
    const cfg = readCfg();
    botCfg = cfg;
    saveBotCfg(cfg);
    let acts = 0;
    const tally = {};
    const bump = (k) => { tally[k] = (tally[k] || 0) + 1; };
    const costs = simCosts(); // custo simulado por lado
    const marketOfSym = (sym) => marketOf(sym, st.cls[sym]);
    // long e short na mesma classe ao mesmo tempo = custo dobrado e exposição cruzada; só um lado.
    const hasOppositeSide = (cls, side) => Object.entries(sim.positions).some(([s, p]) => marketOfSym(s) === cls && Math.sign(p.qty) === -side);
    const prices = pricesBRL();
    const roundEquity = valuation(sim, prices, costs).equity; // patrimônio no início da rodada (base dos caps)
    // R$ já investido numa classe (p/ cap maxClassPct), recalculado ao vivo (compras anteriores na rodada contam)
    const classExposureNow = (cls) => Object.entries(sim.positions)
      .reduce((a, [s, p]) => (marketOfSym(s) === cls ? a + Math.abs(p.qty) * (prices[s] ?? p.avgBRL) : a), 0);
    const classRoom = (cls) => Math.max(0, roundEquity * ((cfg.maxClassPct ?? 30) / 100) - classExposureNow(cls));
    // % do patrimônio disponível pro robô no total (não só caixa); ajustável mesmo com robô rodando
    const totalInvestedNow = () => Object.entries(sim.positions).reduce((a, [s, p]) => a + Math.abs(p.qty) * (prices[s] ?? p.avgBRL), 0);
    const robotRoom = () => Math.max(0, roundEquity * ((cfg.robotBudgetPct ?? 100) / 100) - totalInvestedNow());
    // passo 1: coleta avaliações sem mutar nada; vendas saem antes; compras ranqueadas por score
    const sells = [], buys = [];
    // Pré-busca históricos em paralelo (mesmos filtros do loop; 4 por vez p/ não estourar a fonte).
    // shortcut: 3M diário cobre a média de 200 só até ~200 pregões; upgrade: pedir mais barras.
    const histQueue = watch.filter((sym) =>
      sessionStatus(sym, st.cls[sym]).open && (sim.positions[sym] || cfg.markets.includes(marketOfSym(sym))),
    );
    const histMap = new Map();
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (histQueue.length) {
        const sym = histQueue.shift();
        try { histMap.set(sym, (await hist({ cls: st.cls, tok: st.tok, range: modePreset(cfg.mode).range, sel: sym }, sym)) || []); }
        catch { histMap.set(sym, null); }
      }
    }));
    for (const sym of watch) {
      const sess = sessionStatus(sym, st.cls[sym]);
      if (!sess.open) {
        st.lastEvals[sym] = { action: "hold", reason: `pregão fechado (${sess.label})`, score: null, indicators: {} };
        bump("Pregão fechado");
        continue;
      }
      const market = marketOfSym(sym);
      const pos = sim.positions[sym] || null;
      // filtro de carteira só p/ entrada nova: posição aberta precisa continuar avaliada (stop/alvo/cobertura)
      if (!pos && !cfg.markets.includes(market)) {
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
      const bars = histMap.get(sym);
      if (bars == null) {
        st.lastEvals[sym] = { action: "hold", reason: "sem histórico gratuito", score: null, indicators: {} };
        bump(reasonBucket("sem histórico gratuito"));
        continue;
      }
      const closes = bars.map((p) => p.c);
      const highs = bars.map((p) => (Number(p.h) > 0 ? Number(p.h) : p.c)); // sem h da fonte = c
      const lows = bars.map((p) => (Number(p.l) > 0 ? Number(p.l) : p.c));
      if (pos?.qty > 0) pos.peakBRL = Math.max(pos.peakBRL ?? pb, pb); // trailing stop: pico em BRL não baixa
      if (pos?.qty < 0) pos.troughBRL = Math.min(pos.troughBRL ?? pb, pb); // short: fundo em BRL não sobe
      const lastSell = [...sim.trades].reverse().find((t) => t.sym === sym && t.origin === "bot" && ((t.side === "sell" && !t.short) || (t.side === "buy" && t.short))); // última saída do robô (venda long ou cobertura short)
      const ev = evaluate({
        cfg, sym, closes, highs, lows, priceBRLNow: pb,
        // posição com qty positiva + short: a carteira guarda short como qty negativa
        position: pos ? { ...pos, qty: Math.abs(pos.qty), short: pos.qty < 0 } : null, // completa: qty, avgBRL, peakBRL/troughBRL, openedAt, taken
        positionCount: Object.keys(sim.positions).length,
        cashBRL: sim.cash,
        equityBRL: roundEquity,
        classExposureBRL: classExposureNow(market),
        lastSellAt: lastSell ? lastSell.t : null,
        now: Date.now(),
      });
      st.lastEvals[sym] = ev;
      if (ev.action === "hold") bump(reasonBucket(ev.reason));
      if ((ev.action === "sell" || ev.action === "cover") && pos) sells.push({ sym, ev, pb, q, pos, market });
      else if (ev.action === "buy" || ev.action === "short") buys.push({ sym, ev, pb, q, market });
    }
    // passo 2a: saídas primeiro (vendas liberam caixa, depois coberturas); parcial preserva o resto + marca taken
    for (const { sym, ev, pb, q } of orderSells(sells)) {
      const cur = sim.positions[sym];
      if (!cur || cur.qty === 0) continue;
      if (ev.action === "cover") {
        if (cur.qty >= 0) continue;
        const shortQty = -cur.qty;
        const qty = Math.min(ev.sellQty ?? shortQty, shortQty);
        const r = coverShortQty(sim, sym, qty, pb, { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: Date.now() }, costs);
        if (r.ok) {
          acts++;
          bump("Coberturas");
          if (sim.positions[sym] && qty < shortQty) sim.positions[sym].taken = true; // parcial no alvo já realizada
          logBot({ t: Date.now(), sym, action: "cover", detail: `${signedBRL(r.trade.realizedBRL)} · ${ev.reason}` });
        }
        continue;
      }
      if (!(cur.qty > 0)) continue;
      const qty = Math.min(ev.sellQty ?? cur.qty, cur.qty);
      const r = sellQty(sim, sym, qty, pb, { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: Date.now() }, costs);
      if (r.ok) {
        acts++;
        bump("Vendas");
        if (sim.positions[sym] && qty < cur.qty) sim.positions[sym].taken = true; // venda parcial no alvo já realizada
        logBot({ t: Date.now(), sym, action: "sell", detail: `${signedBRL(r.trade.realizedBRL)} · ${ev.reason}` });
      }
    }
    // passo 2b: entradas ranqueadas por força do score, mas posições NOVAS antes de top-ups
    // (senão o ativo de maior score consome o cap da classe e as outras oportunidades ficam sem espaço)
    for (const { sym, ev, pb, q, market } of orderBuys(buys)) {
      if (!sim.positions[sym] && cfg.maxPositions > 0 && Object.keys(sim.positions).length >= cfg.maxPositions) { ev.blocked = "Limite de posições"; bump("Limite de posições"); continue; } // 0 = caps decidem; não bloqueia top-ups
      if (!sim.positions[sym] && hasOppositeSide(market, ev.action === "short" ? -1 : 1)) { ev.blocked = "Lado oposto na classe"; bump("Lado oposto na classe"); continue; }
      const room = Math.min(sim.cash, classRoom(market), robotRoom()); // cap classe + total robô + caixa
      const value = Math.min(ev.valueBRL, room);
      if (!(value >= MIN_ORDER_BRL)) { ev.blocked = "Caixa baixo"; bump("Caixa baixo"); continue; }
      if (ev.action === "short") {
        if (!cfg.shortEnabled) { ev.blocked = "Short desativado"; bump("Short desativado"); continue; }
        const r = openShort(sim, sym, value, pb, { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: Date.now() }, costs);
        if (r.ok) {
          acts++;
          bump("Shorts");
          logBot({ t: Date.now(), sym, action: "short", detail: `${fmtBRL(r.trade.valueBRL)} · ${ev.reason}` });
        } else { ev.blocked = `Falha short: ${r.error}`; bump(`Falha short: ${r.error}`); } // diagnóstico: ação gerada mas execução recusada
        continue;
      }
      const r = buyByValue(sim, sym, value, pb, { cur: currencyOf(sym, q), origin: "bot", reason: ev.reason, at: Date.now() }, costs);
      if (r.ok) {
        if (ev.bounce) sim.positions[sym].bounce = true; // entrada de repique: sai em MM21/RSI, não na quebra de tendência
        acts++;
        bump("Compras");
        logBot({ t: Date.now(), sym, action: "buy", detail: `${fmtBRL(r.trade.valueBRL)} · ${ev.reason}` });
      } else { ev.blocked = `Falha compra: ${r.error}`; bump(`Falha compra: ${r.error}`); } // diagnóstico: ação gerada mas execução recusada
    }
    saveState(sim);
    renderAll();
    st.nextBotAt = Date.now() + cfg.intervalSec * 1000;
    $("bot-status").textContent = `Última rodada ${timeStr(Date.now())} · ${acts} operação(ões)${cfg.enabled ? ` · próxima em ${cfg.intervalSec}s` : ""}`;
    const parts = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${v} ${k.toLowerCase()}`);
    $("bot-reasons").textContent = `${watch.length} analisados · ${parts.join(" · ")}`;
  } finally {
    botRunning = false;
  }
}

$("pos-body").addEventListener("click", (e) => {
  const sell = e.target.closest("button[data-pos-sell]");
  if (sell) return sellAll(sell.dataset.posSell);
  const cover = e.target.closest("button[data-pos-cover]");
  if (cover) return coverAll(cover.dataset.posCover);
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
  const cur = addCurrentValueBRL(sym);
  $("add-pos-cur").textContent = cur == null ? "—" : fmtBRL(cur);
  $("add-pos-pct").value = 10;
  paintAddPreview();
  if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
}
// Percentual do popup: mesma leitura na prévia e na execução (vazio/inválido = 10, nunca < 1).
const addPct = () => Math.max(1, Number(parseNum($("add-pos-pct").value)) || 10);
// Validação de momento (sem LLM; usa `evaluate`/`st.lastEvals`, o mesmo núcleo do robô).
// blocks = impede; warnings = avisa "não é o momento". Recheck na execução.
function validateAdd(sym, pct) {
  const pos = sim.positions[sym], pb = freshPrice(sym), ev = st.lastEvals[sym];
  const blocks = [], warnings = [];
  if (!pos || !(pos.qty > 0)) blocks.push("sem posição aberta");
  if (pb == null) { const s = sessionStatus(sym, st.cls[sym]); blocks.push(s.open ? "sem cotação fresca" : `mercado fechado (${s.label})`); }
  const cur = pos && pb != null ? pos.qty * pb : 0;
  const { raw, value } = addValueBRL(cur, pct);
  if (value > sim.cash + 1e-9) blocks.push("caixa insuficiente");
  // sinal de momento (mesma régua do robô; `ev` do último `evaluate`)
  let signal = "";
  if (ev && ev.action) {
    if (ev.action === "sell") warnings.push(`robô sinaliza SAÍDA (${ev.reason})`);
    else if (ev.action === "hold" && !/posição mantida/.test(ev.reason || "")) warnings.push(`não é o momento (${ev.reason})`);
    else if (ev.action === "buy") signal = `robô sinaliza entrada (${ev.reason})`;
    else signal = `posição ok (${ev.reason || "mantida"})`;
  } else signal = "sem sinal do robô ainda (ative/rode o robô p/ checar momento)";
  return { ok: blocks.length === 0, blocks, warnings, value, raw, cur, signal };
}
function paintAddPreview() {
  const sym = $("add-pos-sym").textContent;
  const pct = addPct();
  $("add-pos-pct-out").textContent = String(pct);
  const v = validateAdd(sym, pct);
  const bumped = v.cur > 0 && v.raw < MIN_ORDER_BRL; // % pedido abaixo do piso: mostra que o mínimo foi aplicado
  $("add-pos-amount").textContent = fmtBRL(Math.min(v.value, sim.cash)) + (bumped ? " (mínimo)" : "");
  const msg = v.blocks.length ? `Bloqueado: ${v.blocks.join("; ")}.`
    : v.warnings.length ? `⚠ Não é o momento: ${v.warnings.join("; ")}. Confirma mesmo assim?`
    : `✓ ${v.signal}. Confirma?`;
  $("add-pos-warn").textContent = msg;
  $("add-pos-warn").className = "muted small " + (v.blocks.length ? "dn" : v.warnings.length ? "warn" : "up");
  $("add-pos-ok").disabled = v.blocks.length > 0; // warnings não bloqueiam; user confirma
}
$("add-pos-dec").addEventListener("click", () => { $("add-pos-pct").value = Math.max(1, addPct() - 1); paintAddPreview(); });
$("add-pos-inc").addEventListener("click", () => { $("add-pos-pct").value = addPct() + 1; paintAddPreview(); });
$("add-pos-pct").addEventListener("input", paintAddPreview);
$("add-pos-cancel").addEventListener("click", () => $("add-pos-dialog").close());
$("add-pos-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (addTo($("add-pos-sym").textContent, addPct())) return $("add-pos-dialog").close();
  paintAddPreview(); // erro: mantém o popup e atualiza bloqueios/avisos nele (o #trade-msg fica atrás do modal)
});
function addTo(sym, pct = 10) {
  const s = sym, q = st.quotes[s];
  const pb = freshPrice(s);
  if (pb == null) {
    const sess = sessionStatus(s, st.cls[s]);
    tradeMsg(sess.open ? "Sem cotação válida (ou antiga demais) — aguarde a próxima consulta." : `Mercado fechado (${sess.label}) — ${sess.detail}.`, true);
    return false;
  }
  const pos = sim.positions[s];
  if (!pos || !(pos.qty > 0)) { tradeMsg("Sem posição para aumentar.", true); return false; }
  const v = validateAdd(s, pct); // rechecka momento + limites na hora da operação
  if (!v.ok) { tradeMsg(`Aumentar bloqueado: ${v.blocks.join("; ")}.`, true); return false; }
  const value = v.value; // % da posição atual, piso MIN_ORDER_BRL
  if (value > sim.cash + 1e-9) { tradeMsg(ERR_MSG.saldo_insuficiente || "saldo_insuficiente", true); return false; }
  const r = buyByValue(sim, s, Math.min(value, sim.cash), pb, { cur: currencyOf(s, q), at: Date.now() }, simCosts());
  if (!r.ok) { tradeMsg(ERR_MSG[r.error] || r.error, true); return false; }
  saveState(sim);
  renderAll();
  const aviso = v.warnings.length ? ` ⚠ (${v.warnings.join("; ")})` : "";
  tradeMsg(`Aumentado +${pct}%: +${fmtBRL(r.trade.valueBRL)} em ${s} · ${fmtQty(r.trade.qty)} @ ${fmtBRL(pb)}.${aviso}`);
  return true;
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
}
$("chart-close").addEventListener("click", () => $("chart-dialog").close());
$("chart-dialog").addEventListener("click", (e) => { if (e.target === $("chart-dialog")) $("chart-dialog").close(); });

// ---------- eventos ----------
$("add-form").addEventListener("submit", (e) => { e.preventDefault(); addSym($("add-sym").value); $("add-sym").value = ""; });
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
// Reset compartilhado pelo botão e pela edição do capital inicial.
async function resetSimulation(capital) {
  sim = newState(capital);
  saveState(sim);
  botLog = [];
  saveBotLog(botLog);
  st.lastEvals = {};
  botCfg = safeBotConfig(botCfg); // reset reaplica a config segura antes de qualquer rodada
  saveBotCfg(botCfg);
  fillCfg();
  renderBotLog();
  if (botCfg.enabled) {
    tradeMsg("Resetado. Buscando oportunidades no mercado…");
    if (await refreshWatchlist()) tradeMsg(`Simulação resetada · ${watch.length} ativos no monitor.`);
    else tradeMsg("Simulação resetada. Descoberta indisponível; monitor mantido.");
    await refreshQuotes(true);
    renderAll();
    loadChart();
    st.nextBotAt = Date.now() + (botCfg.intervalSec || 15) * 1000; // reset limpo; robô reinicia, não opera no mesmo instante
    tradeMsg(watch.length
      ? `Simulação resetada · ${watch.length} ativos no monitor · robô em Tendência, sem top-up/short; primeira rodada na próxima cadência.`
      : `Simulação resetada. Nenhum ativo carregado; descoberta indisponível ou monitor vazio. Adicione na mão.`);
  } else {
    watch = []; // robô parado + simulação zerada = monitor limpo
    saveWatch(watch, false);
    st.sel = undefined;
    await refreshQuotes(true);
    renderAll();
    loadChart();
    tradeMsg("Simulação resetada. Monitor limpo — ligue o autopiloto para montar a carteira.");
  }
}
// Campo de capital: os dígitos digitados são REAIS (1000 -> R$ 1.000), não centavos.
// Foco mostra só os dígitos (edição limpa); digitar formata ao vivo; sair aplica ",00".
const fmtCapital = (raw, cents = true) => {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits ? `R$ ${fmt(Number(digits), cents ? 2 : 0)}` : "R$ ";
};
function paintCapital() {
  $("capital").dataset.reais = String(Math.round(sim.initialCash));
  $("capital").value = fmtCapital(sim.initialCash);
}
$("capital").addEventListener("focus", (e) => { e.target.value = e.target.dataset.reais || ""; e.target.select(); });
$("capital").addEventListener("input", (e) => {
  e.target.dataset.reais = e.target.value.replace(/\D/g, "");
  e.target.value = fmtCapital(e.target.dataset.reais, false); // sem centavos enquanto digita: não engole o próximo dígito
  e.target.setSelectionRange(e.target.value.length, e.target.value.length);
});
$("btn-reset").addEventListener("click", () => resetSimulation(loadCapital()));
// localStorage cheio: avisa em vez de perder o estado no próximo reload.
window.addEventListener("cs-save-error", () => tradeMsg("Armazenamento do navegador cheio: a simulação pode não ser salva. Resete ou limpe dados do site.", true));
$("capital").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } });
$("capital").addEventListener("blur", async () => {
  const capital = Number($("capital").dataset.reais || $("capital").value.replace(/\D/g, ""));
  if (capital === Math.round(sim.initialCash)) return paintCapital(); // foco/blur sem edição: não reseta
  if (!Number.isFinite(capital) || capital < MIN_ORDER_BRL || capital > 1e12) {
    paintCapital();
    return void tradeMsg(`Capital inválido — mínimo R$ ${fmt(MIN_ORDER_BRL, 0)}.`, true);
  }
  saveCapital(capital);
  paintCapital(); // formata já; o reset (rede) não segura o campo
  await resetSimulation(capital);
  paintCapital();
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
for (const id of ["cfg-stop", "cfg-take", "cfg-short", "cfg-cooldown", "cfg-interval", "cfg-vol", "cfg-robot-budget"])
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
$("cfg-market").addEventListener("change", async () => {
  botCfg = readCfg();
  saveBotCfg(botCfg);
  paintMarkets();
  if (botCfg.enabled) { // trocar a carteira com o robô ligado já recompõe na hora
    $("bot-status").textContent = `Carteira ${WATCH_PRESETS[universeFor($("cfg-market").value)].label}: atualizando…`;
    if (await refreshWatchlist()) await refreshQuotes(true);
    renderAll();
    $("bot-status").textContent = `Carteira ${WATCH_PRESETS[universeFor($("cfg-market").value)].label}: ${watch.length} ativos · aguardando próxima rodada.`;
  }
});
// Recompõe o monitor com as melhores oportunidades do mercado; posições ficam.
async function refreshWatchlist() {
  const next = await discoverWatchlist($("cfg-market").value);
  if (!next?.length) return false;
  const composed = composeWatchlist(next.map(norm), sim.positions);
  if (composed.length === watch.length && composed.every((s, i) => s === watch[i])) return false;
  for (const s of watch) if (!composed.includes(s)) delete st.lastEvals[s];
  watch = composed;
  if (!watch.includes(st.sel)) st.sel = watch[0];
  saveWatch(watch, true);
  wsConnect();
  return true;
}

$("btn-autopilot").addEventListener("click", async () => {
  botCfg.enabled = !botCfg.enabled;
  saveBotCfg(botCfg);
  paintAutopilot();
  if (!botCfg.enabled) {
    st.nextBotAt = Infinity;
    watch = Object.keys(sim.positions).map(norm); // sem robô e sem posição = monitor limpo
    saveWatch(watch, false);
    st.sel = watch[0];
    renderAll();
    wsConnect();
    $("bot-status").textContent = "Autopiloto desligado — monitor limpo (sem posição aberta).";
    return;
  }
  // ligar = remontar o monitor com a carteira recomendada antes da primeira rodada
  $("bot-status").textContent = `Montando carteira ${WATCH_PRESETS[universeFor($("cfg-market").value)].label}…`;
  if (await refreshWatchlist()) {
    $("bot-status").textContent = `Carteira ${WATCH_PRESETS[universeFor($("cfg-market").value)].label}: ${watch.length} ativos · primeira rodada a seguir.`;
  } else {
    $("bot-status").textContent = "Carteira recomendada indisponível — usando o monitor atual.";
  }
  await refreshQuotes(true);
  renderAll();
  loadChart();
  st.nextBotAt = Date.now();
  botRun(false);
});

async function serverRobotRequest(action = "status", body = {}) {
  const response = await fetch(action === "status" ? "/api/server-robot" : `/api/server-robot/${action}`, {
    method: action === "status" ? "GET" : "POST",
    headers: action === "status" ? {} : { "Content-Type": "application/json" },
    body: action === "status" ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function renderServerRobot() {
  const button = $("btn-server-autopilot");
  const output = $("server-bot-status");
  if (!button || !output) return null;
  try {
    const server = await serverRobotRequest();
    button.setAttribute("aria-pressed", String(server.enabled));
    button.textContent = server.enabled ? "Parar robô no servidor" : "Rodar 24/7 no servidor (simulado)";
    const parts = [
      server.enabled ? "Rodando" : "Parado",
      `P&L ${fmtBRL(server.totalPnl || 0)}`,
      `equity ${fmtBRL(server.equity || 0)}`,
      `${server.runs || 0} rodadas`,
      `a cada ${server.intervalSec || 60}s`,
    ];
    if (!server.priced && Object.keys(server.positions || {}).length) parts.push("cotação parcial");
    if (server.lastError) parts.push(`erro: ${server.lastError}`);
    output.textContent = `Servidor: ${parts.join(" · ")}. Estado separado; nada de ordem real.`;
    return server;
  } catch (error) {
    output.textContent = `Servidor indisponível: ${error instanceof Error ? error.message : String(error)}`;
    return null;
  }
}

$("btn-server-autopilot").addEventListener("click", async () => {
  const current = await serverRobotRequest().catch(() => null);
  if (current?.enabled) {
    await serverRobotRequest("stop").catch(() => {});
  } else {
    const cfg = readCfg();
    await serverRobotRequest("start", {
      cfg: { ...cfg, intervalSec: Math.max(60, Number(cfg.intervalSec) || 60) },
      market: $("cfg-market").value,
      watch,
      cls: st.cls,
    }).catch((error) => {
      $("server-bot-status").textContent = `Servidor indisponível: ${error instanceof Error ? error.message : String(error)}`;
    });
  }
  await renderServerRobot();
});

setInterval(async () => {
  if (!botCfg.enabled || document.hidden) return;
  if (await refreshWatchlist()) {
    await refreshQuotes(true);
    renderAll();
  }
}, 5 * 60 * 1000); // carteira acompanha o mercado a cada 5 min, sem mexer em posições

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
paintCapital();
renderAll();
await refreshQuotes(true);
loadChart();
setInterval(() => { if (!document.hidden) refreshQuotes(); }, 20000);
setInterval(() => {
  if (botCfg.enabled && Date.now() >= st.nextBotAt) botRun(false);
}, 1000);
setInterval(() => renderServerRobot(), 15000);
renderServerRobot();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  refreshQuotes();
  renderServerRobot();
});
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload());
  setInterval(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {}), 3600000);
}
