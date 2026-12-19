// Helpers puros que antes só tinham comentário "testada": agora cobertos aqui.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nearestIdx, fmtDay, rangeStats, chartKind } from "../public/src/chart.js";
import { norm, fmt, dec, priceDec, canon, sparklineSVG, fmtPct, formatBRLInput } from "../public/src/symbols.js";
import { buscaFor, yahooKeys } from "../srv/tvsearch.js";
import { isLocal } from "../vite.config.js";
import { SEC } from "../srv/http.js";
import { readFile } from "node:fs/promises";

describe("helpers puros do gráfico", () => {
  it("nearestIdx: vizinho dentro da tolerância; fora devolve -1", () => {
    assert.equal(nearestIdx([100, 200, 300], 210), 1);
    assert.equal(nearestIdx([100, 200, 300], 1000), -1);
    assert.equal(nearestIdx([], 100), -1);
  });
  it("fmtDay: selo em pt-BR com dia da semana e ano curto", () => {
    assert.equal(fmtDay(Date.UTC(2025, 0, 19) / 1000), "dom. 19 jan '25");
    assert.equal(fmtDay(Date.UTC(2025, 0, 19, 14, 5) / 1000, true), "dom. 19 jan '25, 14:05");
  });
  it("rangeStats: retorno/dias/delta; preço inválido = null", () => {
    assert.deepEqual(rangeStats(100, 110, 0, 86400), { ret: 10, days: 1, delta: 10 });
    assert.equal(rangeStats(0, 110, 0, 86400), null);
  });
  it("chartKind: sem OHLC cai para linha", () => {
    assert.equal(chartKind("candles", [{ c: 1 }]), "line");
    assert.equal(chartKind("candles", [{ o: 1, h: 2, l: 0.5, c: 1.5 }]), "candles");
  });
});

describe("símbolos puros", () => {
  it("norm/canon/dec/fmt", () => {
    assert.equal(norm("petr4"), "PETR4");
    assert.equal(norm("btc"), "BTCUSD");
    assert.equal(norm("USDBRL"), "USDBRL");
    assert.equal(canon("BTCUSDT"), "BTCUSD");
    assert.equal(dec("GOLD"), 3);
    assert.equal(fmt(1234.5), "1.234,50");
  });
});

describe("formatBRLInput", () => {
  it("digitos viram reais e centavos em pt-BR", () => {
    assert.equal(formatBRLInput("500000"), "5.000,00");
    assert.equal(formatBRLInput("5.000,00"), "5.000,00");
    assert.equal(formatBRLInput(""), "");
  });
});

describe("fmtPct", () => {
  it("duas casas e sinal, igual ao trading-stock", () => {
    assert.equal(fmtPct(6.87), "+6,87%");
    assert.equal(fmtPct(-0.4), "-0,40%");
    assert.equal(fmtPct(null), "—");
  });
});

describe("sparklineSVG", () => {
  it("vazio sem dados", () => {
    assert.equal(sparklineSVG([], "up"), "");
    assert.equal(sparklineSVG([5], "dn"), "");
  });
  it("linha verde na alta, vermelha na baixa", () => {
    assert.match(sparklineSVG([1, 2, 3], "up"), /<svg[^>]*viewBox="0 0 40 16"/);
    assert.match(sparklineSVG([1, 2, 3], "up"), /stroke="#0b7d69"/);
    assert.match(sparklineSVG([3, 2, 1], "dn"), /stroke="#c8102e"/);
  });
  it("base ancora a escala e desenha o tracejado", () => {
    const svg = sparklineSVG([100, 100.05], "up", 100);
    assert.match(svg, /stroke-dasharray="2 2"/);
    const ys = /<polyline points="([^"]+)"/.exec(svg)[1].split(" ").map((p) => +p.split(",")[1]);
    assert.ok(Math.max(...ys) - Math.min(...ys) < 2);
    for (const y of ys) assert.ok(y >= 0 && y <= 16);
  });
  it("sem base, escala min/max sem tracejado", () => {
    assert.doesNotMatch(sparklineSVG([3, 2, 1], "dn"), /<line /);
  });
});

describe("buscaFor (srv/tvsearch.js)", () => {
  it("limpa <em>, deduplica e respeita o limite", () => {
    const hits = Array.from({ length: 20 }, (_, i) => ({
      symbol: `<em>AA${i}</em>`, exchange: "NASDAQ", description: `A ${i}`, type: "stock", currency_code: "USD",
    }));
    hits.push({ symbol: "<em>AA0</em>", exchange: "NASDAQ", description: "dup" });
    const out = buscaFor(hits, 3);
    assert.equal(out.length, 3);
    assert.equal(out[0].s, "NASDAQ:AA0");
    assert.equal(out[0].d, "A 0");
  });
});

describe("capital inicial persistido", () => {
  it("loadCapital: padrão 100000, inválido cai no padrão, válido sobrevive", async () => {
    const mem = new Map();
    globalThis.localStorage = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
    const { loadCapital, saveCapital } = await import("../public/src/store.js");
    assert.equal(loadCapital(), 100000);
    saveCapital(250000);
    assert.equal(loadCapital(), 250000);
    saveCapital(1);
    assert.equal(loadCapital(), 100000);
    delete globalThis.localStorage;
  });
});

describe("priceDec", () => {
  it("cripto barata mostra casas suficientes, sem virar 0,00", () => {
    assert.equal(priceDec("PEPEUSDT", 0.0000035), 8);
    assert.ok(priceDec("PEPEUSDT", 0.0000001) >= 8);
    assert.equal(priceDec("BTCUSD", 46646), 2);
    assert.equal(priceDec("AAPL", 138.8), 4);
    assert.equal(priceDec("PETR4", 41), 4);
    assert.equal(priceDec("X", null), 2);
  });
});

describe("estado persistido", () => {
  const stub = () => {
    const mem = new Map();
    globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
    return mem;
  };
  it("aceita caixa negativo (margem de short) e descarta estado inconsistente", async () => {
    const mem = stub();
    const { loadState } = await import("../public/src/store.js");
    mem.set("cs-state", JSON.stringify({ cash: -500, initialCash: 1000, positions: {}, trades: [] }));
    assert.equal(loadState().cash, -500);
    mem.set("cs-state", JSON.stringify({ cash: 1500, initialCash: 1000, positions: { X: { qty: 10, avgBRL: 0 } }, trades: [] }));
    const s = loadState(); // posição inválida com caixa válido inflaria o patrimônio: volta ao zero
    assert.equal(s.cash, 100000);
    assert.deepEqual(s.positions, {});
    delete globalThis.localStorage;
  });
  it("loadBotCfg clampa intervalSec no piso do servidor (60s) e respeita valor maior", async () => {
    const mem = stub();
    const { loadBotCfg } = await import("../public/src/store.js");
    assert.equal(loadBotCfg().intervalSec, 60);
    mem.set("cs-botcfg", JSON.stringify({ intervalSec: 15 }));
    assert.equal(loadBotCfg().intervalSec, 60);
    mem.set("cs-botcfg", JSON.stringify({ intervalSec: 300 }));
    assert.equal(loadBotCfg().intervalSec, 300);
    delete globalThis.localStorage;
  });
  it("saveState compacta trades antigos sem perder o realizado", async () => {
    const mem = stub();
    const { saveState } = await import("../public/src/store.js");
    const trades = Array.from({ length: 502 }, (_, i) => ({ t: i, sym: "X", side: "sell", qty: 1, priceBRL: 10, valueBRL: 10, realizedBRL: 1, origin: "bot", reason: "alvo", cur: "BRL" }));
    saveState({ cash: 0, initialCash: 0, positions: {}, trades });
    const saved = JSON.parse(mem.get("cs-state"));
    assert.equal(saved.trades.length, 502);
    assert.equal(saved.trades.reduce((a, t) => a + (t.realizedBRL || 0), 0), 502);
    assert.equal(saved.trades[0].origin, "bot"); // antigo compactado, mas com origem p/ cooldown
    assert.equal(saved.trades.at(-1).origin, "bot"); // recente intacto
    delete globalThis.localStorage;
  });
});

describe("chaves Yahoo deduplicadas", () => {
  it("aliases do mesmo ticker dividem um fetch", () => {
    const { pairs, keys } = yahooKeys(["X:WTI1", "X:WTI2", "IG:OILUK", "BTCUSD"]);
    assert.deepEqual(keys, ["CL=F", "BZ=F"]);
    assert.equal(pairs[3][1], null);
  });
});

describe("token de dev só em loopback", () => {
  const req = (host, origin, site) => ({ headers: { host, ...(origin ? { origin } : {}), ...(site ? { "sec-fetch-site": site } : {}) } });
  it("aceita loopback e rejeita LAN/cross-site", () => {
    assert.equal(isLocal(req("localhost:5173")), true);
    assert.equal(isLocal(req("127.0.0.1:5173")), true);
    assert.equal(isLocal(req("192.168.1.10:5173")), false);
    assert.equal(isLocal(req("localhost:5173", "http://evil.test", "cross-site")), false);
  });
});

describe("CSP cobre toda fonte do navegador", () => {
  it("SEC leva HSTS (o header não depende de asset)", () => {
    assert.equal(SEC["strict-transport-security"], "max-age=63072000");
    assert.match(SEC["permissions-policy"], /geolocation=\(\)/);
  });
  it("host usado em public/src está no connect-src (fonte nova sem CSP = bloqueada em prod)", async () => {
    const csp = SEC["content-security-policy"];
    for (const f of ["config.js", "providers.js", "discovery.js", "live.js"]) {
      const src = await readFile(new URL(`../public/src/${f}`, import.meta.url), "utf8");
      const hosts = src.match(/https?:\/\/[a-z0-9.-]+|wss:\/\/[a-z0-9.-]+/gi) || [];
      for (const h of new Set(hosts)) assert.ok(csp.includes(h), `${f}: ${h} fora do connect-src`);
    }
  });
});

describe("estado legado e watch", () => {
  const stub = () => {
    const mem = new Map();
    globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
    return mem;
  };
  it("funde aliases canônicos e deduplica o monitor", async () => {
    const mem = stub();
    const { loadState, loadWatch } = await import("../public/src/store.js");
    mem.set("cs-state", JSON.stringify({
      cash: 0, initialCash: 1000, trades: [],
      positions: { BTC: { qty: 1, avgBRL: 100 }, BTCUSD: { qty: 2, avgBRL: 200 } },
    }));
    const s = loadState();
    assert.deepEqual(Object.keys(s.positions), ["BTCUSD"]);
    assert.equal(s.positions.BTCUSD.qty, 3);
    assert.equal(s.positions.BTCUSD.avgBRL, 500 / 3);
    mem.set("cs-watch", JSON.stringify(["BTC", "BTCUSDT", "PETR4"]));
    assert.deepEqual(loadWatch(), ["BTCUSD", "PETR4"]);
    delete globalThis.localStorage;
  });
  it("reset reaplica config segura sem mexer no resto", async () => {
    const { safeBotConfig } = await import("../public/src/store.js");
    const cfg = { mode: "intraday", robotTopUp: true, maxPositions: 3, shortEnabled: true, stopPct: 2, markets: ["crypto"] };
    const out = safeBotConfig(cfg);
    assert.equal(out.mode, "trend");
    assert.equal(out.robotTopUp, false);
    assert.equal(out.maxPositions, 0);
    assert.equal(out.shortEnabled, false);
    assert.equal(out.stopPct, 2);
    assert.deepEqual(out.markets, ["crypto"]);
    assert.equal(cfg.mode, "intraday");
  });
});
