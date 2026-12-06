// Gráfico: Lightweight Charts v5 (vendorado em /vendor, Apache 2.0).
// Velas/barras/área + volume + MM9/21 + crosshair pontilhado com selo de data próprio.
// Eixo de preço 100% nativo da lib (ticks, último valor, crosshair): camada de
// "preços redondos" própria foi removida — ela duplicava os ticks e cobria o crosshair.
// Eixo de preço em pt-BR (124.000,00, não 124000.00). Mesma interface do canvas antigo.
import { F } from "./symbols.js";

// Pura e testada: índice da vela mais próxima de t (tolerância 1.5x o passo;
// fora disso é vazio do gráfico e o cabeçalho volta aos últimos valores).
export function nearestIdx(times, t) {
  if (!times.length) return -1;
  let bi = 0, bd = Infinity;
  times.forEach((tt, i) => {
    const gap = Math.abs(tt - t);
    if (gap < bd) {
      bd = gap;
      bi = i;
    }
  });
  const step = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 86400;
  return bd <= step * 1.5 ? bi : -1;
}

// Pura e testada: selo de data do crosshair estilo Trading Stock ("sex. 19 dez '25", hora só intraday).
const WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const MO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
export function fmtDay(t, withTime = false) {
  const d = new Date(Math.round(t) * 1000);
  const p2 = (n) => String(n).padStart(2, "0");
  let s = `${WD[d.getUTCDay()]}. ${p2(d.getUTCDate())} ${MO[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
  if (withTime) s += `, ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  return s;
}

// Pura e testada: rentabilidade entre 2 pontos do gráfico (fechamentos, t em segundos LWC).
export function rangeStats(p0, p1, t0, t1) {
  if (!(p0 > 0) || !(p1 > 0) || !Number.isFinite(p0) || !Number.isFinite(p1)) return null;
  return { ret: ((p1 - p0) / p0) * 100, days: Math.round(Math.abs(t1 - t0) / 86400), delta: p1 - p0 };
}
export function chartKind(type, pts) {
  return type !== "line" && pts.every((p) => p.o != null && p.h != null && p.l != null) ? type : "line";
}
let vendorP;
const loadVendor = () => (vendorP ??= import("lightweight-charts"));
const TYPES = ["candles", "bars", "line"];

export function createChart(cv, onHover) {
  const wrap = cv.parentElement;
  let chart = null;
  let pending = [];
  let type = "candles", ma = false;
  const queue = (fn) => (chart ? fn(chart) : pending.push(fn));
  loadVendor().then(() => {
    chart = init(globalThis.LightweightCharts);
    for (const fn of pending.splice(0)) fn(chart);
  }).catch(() => {
    chart = init(null);
    pending.length = 0;
  });
  return {
    draw: (...args) => queue((c) => c.draw(...args)),
    redraw: () => queue((c) => c.redraw()),
    setType: (t) => {
      if (TYPES.includes(t)) {
        type = t;
        queue((c) => c.setType(t));
      }
    },
    getType: () => type,
    setMA: (on) => {
      ma = !!on;
      queue((c) => c.setMA(on));
    },
    getMA: () => ma,
    setLevels: (lv) => queue((c) => c.setLevels(lv)),
    setBase: (...args) => queue((c) => c.setBase(...args)),
    shiftData: (...args) => queue((c) => c.shiftData(...args)),
    onEdge: (cb) => queue((c) => c.onEdge(cb)),
    refit: () => queue((c) => c.refit()),
  };
  function init(LC) {
    if (!LC) {
      const m = document.createElement("div");
      m.style.cssText = "position:absolute;top:12px;left:14px;font-size:13px;color:#F23645";
      m.textContent = "Gráfico indisponível (lib não carregou).";
      wrap.appendChild(m);
      const noop = () => {};
      return { draw: noop, redraw: noop, setType: noop, getType: () => "candles", setMA: noop, getMA: () => false, setLevels: noop, setBase: noop, shiftData: noop, onEdge: noop, refit: noop };
    }
    cv.style.display = "none";
  const el = document.createElement("div");
  el.style.cssText = "position:absolute;inset:0;cursor:none"; // seta some: o cursor vira a cruz, igual ao TV
  wrap.appendChild(el);
  const DOT = LC.LineStyle?.Dotted ?? 1;
  const chart = LC.createChart(el, {
    layout: { background: { color: "#fff" }, textColor: "#131722", fontFamily: '-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,Ubuntu,sans-serif', fontSize: 12 },
    grid: { vertLines: { color: "#eef1f6" }, horzLines: { color: "#e8ecf2" } },
    crosshair: { mode: LC.CrosshairMode?.Normal ?? 0, vertLine: { width: 2, color: "#5b6472", style: DOT, labelVisible: false }, horzLine: { width: 2, color: "#5b6472", style: DOT, labelBackgroundColor: "#131722" } },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false, timeVisible: true },
    localization: { locale: "pt-BR" },
    attributionLogo: false, // sem marca de terceiros no gráfico
  });
  const size = () => chart.resize(wrap.clientWidth, wrap.clientHeight);
  new ResizeObserver(size).observe(wrap);
  size();

  let type = "candles", ma = false, dd = 2, sig = "", builtFor = "", main = null;
  let levels = null, levelKey = "", lastTimes = [], crossHidden = false;
  const byTime = new Map();
  const syncCross = (hide) => {
    if (hide === crossHidden) return; // sem gráfico (MOEX/prata/erro): sem cruz, sem selo, sem epoch
    crossHidden = hide;
    el.style.cursor = hide ? "default" : "none"; // vazio: seta normal (sem cruz p/ virar)
    chart.applyOptions({ crosshair: { mode: hide ? (LC.CrosshairMode?.Hidden ?? 2) : (LC.CrosshairMode?.Normal ?? 0) } });
  };
  // lastValueVisible:false no volume: a tag dele disputava o eixo com o preço (o volume
  // já sai no cabeçalho, "Vol 17,54 K"). Mesma coisa nas MMs.
  const vol = chart.addSeries(LC.HistogramSeries, { priceScaleId: "", priceFormat: { type: "volume" }, crosshairMarkerVisible: false, lastValueVisible: false });
  chart.priceScale("").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  const ma9 = chart.addSeries(LC.LineSeries, { color: "#ff9800", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const ma21 = chart.addSeries(LC.LineSeries, { color: "#9c27b0", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });

  // Linhas Compra (bid, azul) / Venda (ask, vermelha), estilo Trading Stock.
  // Só há bid/ask p/ câmbio e cripto; resto passa null e some.
  // SEM rótulo no eixo (axisLabelVisible:false, o default é true): a tag da linha caía
  // em cima do tick nativo e da faixa do crosshair, e as três juntas (venda/preço/compra,
  // sempre próximas) empilhavam em ~40px. A mesma informação e as mesmas cores ficam nos
  // chips #bidask, no canto do gráfico, desenhados pela ui.
  let levelLines = [];
  function applyLevels() {
    levelLines.forEach((l) => {
      try {
        main.removePriceLine(l);
      } catch {}
    });
    levelLines = [];
    if (levels && main) {
      levelLines = [
        main.createPriceLine({ price: levels.buy, color: "#2962ff", lineWidth: 1, lineStyle: 2, axisLabelVisible: false }),
        main.createPriceLine({ price: levels.sell, color: "#F23645", lineWidth: 1, lineStyle: 2, axisLabelVisible: false }),
      ];
    }
  }
  // Linha da base do dia (fechamento anterior / abertura UTC), a mesma do mini e
  // da coluna Var. Só em barras intraday: no diário ela repete o que a vela de
  // abertura já mostra. Rótulo no eixo porque é uma referência do dia inteiro
  // (a tag da bid/ask fica escondida de propósito, chart.js:125-128).
  let baseLine = null, baseVal = null, baseTitle = "", baseKey = "", intraday = false;
  function applyBase() {
    try {
      if (baseLine) main?.removePriceLine(baseLine);
    } catch {}
    baseLine = null;
    if (baseVal && main && intraday) baseLine = main.createPriceLine({ price: baseVal, color: "#8a94a6", lineWidth: 1, lineStyle: 2, title: baseTitle });
  }
  const prec = () => ({ type: "custom", minMove: 10 ** -dd, formatter: (p) => F(p, dd) });
  function mainSeries(kind) {
    if (main) chart.removeSeries(main);
    // v5: uma API só de criação — chart.addSeries(definição, opções).
    main =
      kind === "candles"
        ? chart.addSeries(LC.CandlestickSeries, { upColor: "#089981", downColor: "#F23645", wickUpColor: "#089981", wickDownColor: "#F23645", borderVisible: false, crosshairMarkerVisible: false, priceFormat: prec() })
        : kind === "bars"
          ? chart.addSeries(LC.BarSeries, { thinBars: false, upColor: "#089981", downColor: "#F23645", crosshairMarkerVisible: false, priceFormat: prec() })
          : chart.addSeries(LC.AreaSeries, { lineColor: "#2962ff", lineWidth: 2, topColor: "rgba(41,98,255,.25)", bottomColor: "rgba(41,98,255,0)", crosshairMarkerVisible: false, priceFormat: prec(), priceLineColor: "#2962ff", priceLineStyle: 2 });
    return main;
  }
  const sma = (times, vals, k) => {
    if (vals.length < k) return [];
    const out = [];
    let acc = 0;
    vals.forEach((v, n) => {
      acc += v;
      if (n >= k) acc -= vals[n - k];
      if (n >= k - 1) out.push({ time: times[n], value: acc / k });
    });
    return out;
  };

  // Volta a vista p/ o range pedido (o fit do draw usa a mesma conta; pan/zoom do usuário desfaz).
  function fitView() {
    if (!lastPts.length || !lastTimes.length) return;
    if (lastPts.visCount && lastPts.visCount < lastTimes.length) {
      const to = lastTimes.length - 1 + 5; // janela pedida direto (fitContent é assíncrono e corria com o ajuste)
      chart.timeScale().setVisibleLogicalRange({ from: to - lastPts.visCount, to });
    } else {
      chart.timeScale().fitContent();
    }
    clearRange(); // símbolo/range novo zera a seleção
  }

  function draw(pts, decimals = 2, fit = false) {
    dd = decimals;
    lastPts = pts;
    // A 1ª série da escala define o formato do eixo: MMs acompanham o prec() da principal.
    ma9.applyOptions({ priceFormat: prec() });
    ma21.applyOptions({ priceFormat: prec() });
    if (!pts.length) {
      main?.setData([]);
      vol.setData([]);
      ma9.setData([]);
      ma21.setData([]);
      levels = null;
      levelKey = "";
      intraday = false;
      applyLevels();
      applyBase();
      sig = "";
      syncCross(true);
      clearRange();
      return;
    }
    syncCross(false);
    const kind = chartKind(type, pts);
    const key = `${kind}|${dd}`;
    const s = key !== builtFor ? ((builtFor = key), mainSeries(kind)) : main;
    const times = pts.map((p) => Math.floor(p.t / 1000));
    lastTimes = times;
    byTime.clear();
    // Hora na tag do eixo X só p/ candle intraday (diário mostra só a data, estilo Trading Stock).
    if (times.length > 1) {
      const step = (times[times.length - 1] - times[0]) / (times.length - 1);
      showTime = step < 86400;
      chart.timeScale().applyOptions({ timeVisible: showTime });
    } else {
      showTime = false;
    }
    intraday = showTime; // a base do dia só faz sentido com barras intraday na tela
    const data = pts.map((p, n) => {
      const time = times[n];
      byTime.set(time, p);
      return kind === "line" ? { time, value: p.c } : { time, open: p.o, high: p.h, low: p.l, close: p.c };
    });
    s.setData(data);
    const vmax = Math.max(...pts.map((p) => p.v || 0));
    vol.setData(
      vmax > 0
        ? pts.map((p, n) => ({ time: times[n], value: p.v || 0, color: p.c >= (n ? pts[n - 1].c : p.c) ? "rgba(8,153,129,.5)" : "rgba(242,54,69,.5)" }))
        : [],
    );
    const cs = pts.map((p) => p.c);
    ma9.setData(ma ? sma(times, cs, 9) : []);
    ma21.setData(ma ? sma(times, cs, 21) : []);
    const nsig = `${pts.length}:${times[0]}:${times[times.length - 1]}:${kind}:${ma}`;
    sig = nsig; // acompanha o dado; recentraliza SÓ quando a ui pede (símbolo/range novo)
    if (fit) {
      fitView();
    }
    applyLevels(); // recria na série nova; setLevels reaplica no tick
    applyBase(); // idem: mainSeries() trocou a série e levou a linha junto
  }

  // Hover estilo Trading Stock: valores O/H/L/C vão p/ o cabeçalho (callback), nunca p/ dentro do gráfico.
  // No modo livre o cursor cai entre velas: usa a mais próxima (cabeçalho nunca pisca).
  // Marcador "+" na intersecção (o LWC não desenha um nativo) + selo de data próprio
  // (o nativo não mostra dia da semana; ticks do eixo ficam intactos).
  const mark = document.createElement("div");
  mark.id = "xmark";
  mark.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14"><path d="M7 .5v13M.5 7h13" stroke="#131722" stroke-width="1.5"/></svg>';
  wrap.appendChild(mark);
  const dtag = document.createElement("div");
  dtag.id = "dtag";
  wrap.appendChild(dtag);

  // Seleção de 2 cliques: origem → destino, linha SVG + rentabilidade no meio.
  const NS = "http://www.w3.org/2000/svg";
  const rngSvg = document.createElementNS(NS, "svg");
  rngSvg.id = "rng";
  const rngLine = document.createElementNS(NS, "line");
  const rngA = document.createElementNS(NS, "circle");
  const rngB = document.createElementNS(NS, "circle");
  rngA.setAttribute("r", "4");
  rngB.setAttribute("r", "4");
  rngSvg.append(rngLine, rngA, rngB);
  wrap.appendChild(rngSvg);
  const rngTag = document.createElement("div");
  rngTag.id = "rngtag";
  wrap.appendChild(rngTag);
  let r0 = null, r1 = null, rHover = null; // {t,p} origem fixa, destino fixo, destino ao vivo

  function clearRange() {
    r0 = r1 = rHover = null;
    renderRange();
  }
  function rangePt() {
    return r1 || rHover;
  }
  function rangeXY(pt) {
    const x = chart.timeScale().timeToCoordinate(pt.t);
    const y = main?.priceToCoordinate(pt.p);
    return x == null || y == null ? null : { x, y };
  }
  function renderRange() {
    const a = r0 && rangeXY(r0);
    const b = rangePt() && rangeXY(rangePt());
    if (!a) {
      rngSvg.style.display = "none";
      rngTag.style.display = "none";
      return;
    }
    rngA.setAttribute("cx", a.x);
    rngA.setAttribute("cy", a.y);
    rngSvg.style.display = "block";
    if (!b) {
      rngLine.style.display = "none";
      rngB.style.display = "none";
      rngTag.textContent = "clique no destino";
      rngTag.classList.remove("neg");
      rngTag.style.left = a.x + "px";
      rngTag.style.top = a.y + "px";
      rngTag.style.display = "block";
      return;
    }
    const end = rangePt();
    const st = rangeStats(r0.p, end.p, r0.t, end.t);
    rngLine.style.display = "";
    rngB.style.display = "";
    rngLine.setAttribute("x1", a.x);
    rngLine.setAttribute("y1", a.y);
    rngLine.setAttribute("x2", b.x);
    rngLine.setAttribute("y2", b.y);
    rngB.setAttribute("cx", b.x);
    rngB.setAttribute("cy", b.y);
    if (!st) return;
    rngTag.textContent = `${F(st.ret, 2)}%, ${st.days}d`;
    rngTag.classList.toggle("neg", st.ret < 0);
    rngTag.style.left = (a.x + b.x) / 2 + "px";
    rngTag.style.top = (a.y + b.y) / 2 + "px";
    rngTag.style.display = "block";
  }
  function rangePtFromClick(param) {
    if (crossHidden) return null;
    const t = typeof param?.time === "number" ? param.time : null;
    if (t == null) return null;
    const i = nearestIdx(lastTimes, t);
    if (i === -1) return null;
    const d = byTime.get(lastTimes[i]);
    return d ? { t: lastTimes[i], p: d.c } : null;
  }
  chart.subscribeClick((param) => {
    const pt = rangePtFromClick(param);
    if (!pt) return;
    if (!r0) r0 = pt;
    else if (!r1) {
      r1 = pt;
      rHover = null;
    } else {
      r0 = pt; // seleção nova
      r1 = null;
      rHover = null;
    }
    renderRange();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && r0) clearRange();
  });
  let showTime = false;
  chart.subscribeCrosshairMove((p) => {
    if (crossHidden || !p?.point) {
      mark.style.display = "none";
      dtag.style.display = "none";
      onHover?.(null);
      return;
    }
    mark.style.display = "block";
    mark.style.left = p.point.x + "px";
    mark.style.top = p.point.y + "px";
    const t = typeof p.time === "number" ? p.time : null;
    const i = t == null ? -1 : nearestIdx(lastTimes, t);
    const d = i === -1 ? null : byTime.get(lastTimes[i]) || null;
    dtag.style.display = "block";
    dtag.textContent = fmtDay(d ? Math.floor(d.t / 1000) : Math.round(t ?? 0), showTime);
    const W = wrap.clientWidth || 1;
    dtag.style.left = Math.min(Math.max(p.point.x, 80), W - 80) + "px";
    onHover?.(d);
    if (r0 && !r1) {
      rHover = d ? { t: lastTimes[i], p: d.c } : null;
      renderRange();
    }
  });

  let lastPts = [];
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
    if (r0) renderRange(); // linha acompanha o pan/zoom
  });
  return {
    draw(pts, decimals, fit = false) {
      draw(pts, decimals ?? dd, fit);
    },
    // Botão ⟲ do gráfico: reencaixa a vista no range atual sem refazer o hist.
    refit: fitView,
    // Troca o dataset mantendo a vista e deslocando-a em k barras (lazy-load p/ trás).
    shiftData(pts, decimals, k) {
      const r = chart.timeScale().getVisibleLogicalRange();
      draw(pts, decimals ?? dd, false);
      if (r && k) chart.timeScale().setVisibleLogicalRange({ from: r.from + k, to: r.to + k });
    },
    // Avisa quando a vista encosta na borda esquerda (pan pedindo mais história).
    onEdge(cb) {
      chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
        if (r && lastPts.length && r.from < 5) cb();
      });
    },
    redraw() {
      size();
    },
    setType(t) {
      if (TYPES.includes(t)) {
        type = t;
        draw(lastPts, dd);
      }
    },
    getType: () => type,
    setLevels(lv) {
      const key = lv?.buy != null && lv?.sell != null ? `${lv.buy}/${lv.sell}` : "";
      if (key === levelKey) return; // tick sem mudança não recria linha
      levelKey = key;
      levels = key ? lv : null;
      applyLevels();
    },
    // Base do dia: preço (>0) + rótulo. Preço nulo esconde. Tick sem mudança
    // não recria (mesma chave da setLevels).
    setBase(price, title = "") {
      const key = price > 0 ? `${price}/${title}` : "";
      if (key === baseKey) return;
      baseKey = key;
      baseVal = key ? price : null;
      baseTitle = title;
      applyBase();
    },
    setMA(on) {
      ma = !!on;
      draw(lastPts, dd);
    },
    getMA: () => ma,
  };
}
}
