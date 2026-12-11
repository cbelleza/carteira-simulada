import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pickUniverse, discoverWatchlist, composeWatchlist, WATCH_PRESETS } from "../public/src/discovery.js";
const CRYPTO_N = WATCH_PRESETS.all.counts.crypto;
const BRAZIL_N = WATCH_PRESETS.all.counts.brazil;
const AMERICA_N = WATCH_PRESETS.all.counts.america;

const row = (name, d1 = "", close = 10, vol = 1) => ({ s: "X:" + name, d: [name, d1, close, 0, vol] });

describe("pickUniverse (carteira oportunista)", () => {
  it("cripto: só USDT, tira stablecoins e tokens alavancados", () => {
    const crypto = [
      row("BTCUSDT"), row("BTCUSD"), row("WBTCUSD"), row("ETHUSDT"), row("SOLUSDT"),
      row("USDTUSDT"), row("USDCUSDT"), row("FDUSDUSDT"),
      row("BTCUPUSDT"), row("ETHBULLUSDT"), row("SOL3LUSDT"),
      row("PEPEBRL"), row("XYZPERPUSDT", "perpetual"), row("BTCUSDT.P"),
    ];
    const list = pickUniverse({ crypto });
    assert.deepEqual(list, ["BTCUSDT", "ETHUSDT", "SOLUSDT"]); // WBTC/BTCUSD = mesma base de BTC, descartados
    assert.equal(pickUniverse({ crypto: Array.from({ length: 20 }, (_, i) => row("A" + i + "USDT")) }, "all").length, CRYPTO_N);
  });
  it("Ação/unit da B3: 3-4 letras + dígito 3..6, fora FII/ETF/BDR", () => {
    const brazil = [row("PETR4"), row("VALE3"), row("ITUB4"), row("BSAA3"), row("MXRF11"), row("PETRF34"), row("XPTO2"), row("ABCD7"), row("PETRX34"), row("AB7"), row("ABCD34")];
    assert.deepEqual(pickUniverse({ brazil }), ["PETR4", "VALE3", "ITUB4", "BSAA3"]);
    assert.equal(pickUniverse({ brazil: Array.from({ length: 40 }, (_, i) => row("A" + String.fromCharCode(65 + (i % 26)) + "C" + (i < 26 ? 3 : 4))) }, "all").length, BRAZIL_N);
  });
  it("EUA: ticker curto, preço > US$ 5, fora ETF/fundo", () => {
    const america = [row("AAPL", "Apple", 200), row("PENN", "Penn", 4), row("NVDA", "Nvidia", 100), row("SPY", "SPDR S&P 500 ETF", 500), row("JNJ", "Johnson", 150)];
    assert.deepEqual(pickUniverse({ america }), ["AAPL", "NVDA", "JNJ"]);
    assert.equal(pickUniverse({ america: Array.from({ length: 20 }, (_, i) => row("A" + String.fromCharCode(65 + i), "x", 10)) }, "all").length, AMERICA_N);
  });
  it("vazio e duplicados", () => {
    assert.deepEqual(pickUniverse(), []);
    assert.deepEqual(pickUniverse({ crypto: [row("BTCUSDT"), row("BTCUSDT")] }), ["BTCUSDT"]);
  });
});

describe("discoverWatchlist", () => {
  it("consulta os mercados da carteira e junta; um mercado falhando não derruba os outros", async () => {
    const calls = [];
    const fetchOk = async (url, opts) => {
      calls.push(url);
      if (url.includes("/brazil/")) throw new Error("offline");
      const data = url.includes("/crypto/") ? [row("BTCUSDT")] : [row("AAPL", "Apple", 200)];
      return { ok: true, json: async () => ({ data }) };
    };
    const list = await discoverWatchlist("all", fetchOk);
    assert.deepEqual(list, ["BTCUSDT", "AAPL"]);
    assert.ok(calls.some((u) => u.includes("/crypto/scan")));
    assert.ok(calls.some((u) => u.includes("/brazil/scan")));
    assert.ok(calls.some((u) => u.includes("/america/scan")));
  });
  it("fetch tem timeout: scanner pendurado não trava boot/rodada", async () => {
    let optsSeen = null;
    await discoverWatchlist("crypto", async (url, opts) => { optsSeen = opts; return { ok: true, json: async () => ({ data: [] }) }; });
    assert.ok(optsSeen?.signal instanceof AbortSignal, "discovery precisa de AbortSignal.timeout");
  });
  it("nada veio = null (chamador usa monitor padrão)", async () => {
    assert.equal(await discoverWatchlist("all", async () => ({ ok: true, json: async () => ({ data: [] }) })), null);
    assert.equal(await discoverWatchlist("all", async () => { throw new Error("x"); }), null);
  });
});

describe("composeWatchlist", () => {
  it("descobrir substitui o monitor, mas mantém posições abertas", () => {
    const positions = { PETR4: { qty: 10 }, BTCUSD: { qty: -1 }, X: { qty: 0 } };
    assert.deepEqual(composeWatchlist(["AAA", "PETR4"], positions), ["PETR4", "BTCUSD", "AAA"]);
    assert.deepEqual(composeWatchlist([], positions), ["PETR4", "BTCUSD"]);
    assert.deepEqual(composeWatchlist(["AAA"], {}), ["AAA"]);
  });
});
