// Adaptado do teste do trading-stock (providers.js idêntico); casos presos ao
// registry completo daquele projeto foram trocados por símbolos deste universo.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tvCandidates, brapiSymbolFor, needsBrapiToken, fxSeriesFromRates, awesomeQuotes, bookQuotes, hist, resolve, brapiQuotes, quotes, cfdQuote, origemCfd, scanRegion, fetchBinanceKlines } from "../public/src/providers.js";

describe("tvCandidates", () => {
  it("USDBRL -> FX_IDC", () => assert.deepEqual(tvCandidates("USDBRL"), ["FX_IDC:USDBRL"]));
  it("GOLD -> OANDA:XAUUSD", () => assert.deepEqual(tvCandidates("GOLD"), ["OANDA:XAUUSD"]));
  it("SILVER -> TVC:SILVER", () => assert.deepEqual(tvCandidates("SILVER"), ["TVC:SILVER"]));
  it("IBOV -> BMFBOVESPA:IBOV", () => assert.deepEqual(tvCandidates("IBOV"), ["BMFBOVESPA:IBOV"]));
  it("IBM tenta NASDAQ antes de NYSE", () => {
    const c = tvCandidates("IBM");
    assert.ok(c.indexOf("NASDAQ:IBM") < c.indexOf("NYSE:IBM"));
    assert.ok(c.includes("BMFBOVESPA:IBM"));
  });
  it("par explícito primeiro", () => assert.equal(tvCandidates("USDCBRL")[0], "BINANCE:USDCBRL"));
  it("alias *USD tenta o par *USDT da Binance primeiro", () => {
    assert.equal(tvCandidates("XRPUSD")[0], "BINANCE:XRPUSDT");
    assert.equal(tvCandidates("BNBUSD")[0], "BINANCE:BNBUSDT");
  });
  it("índices", () => {
    assert.deepEqual(tvCandidates("DJI"), ["DJ:DJI"]);
    assert.deepEqual(tvCandidates("NDX"), ["NASDAQ:NDX"]);
    assert.deepEqual(tvCandidates("SPX"), ["SP:SPX"]);
    assert.deepEqual(tvCandidates("SP500"), ["SP:SPX"]);
  });
});

describe("awesomeQuotes", () => {
  const q = awesomeQuotes({
    USDBRL: { bid: "5.1291", ask: "5.1299", varBid: "-0.0208", pctChange: "-0.403891", name: "Dólar Americano/Real Brasileiro" },
    EURBRL: { bid: "5.887", ask: "5.890", varBid: "-0.0202", pctChange: "-0.341909", name: "Euro/Real Brasileiro" },
  });
  it("bid vira preço", () => assert.equal(q.USDBRL.p, 5.1291));
  it("var/pct numéricos e finitos", () => assert.ok(Number.isFinite(q.EURBRL.v) && Number.isFinite(q.EURBRL.pc)));
  it("traz nome e ask", () => assert.ok(q.USDBRL.n.includes("Dólar") && q.USDBRL.ask === 5.1299));
  it("símbolo ausente não quebra", () => assert.deepEqual(Object.keys(awesomeQuotes({})), []));
});

describe("bookQuotes", () => {
  const q = bookQuotes([
    { symbol: "BTCUSDT", bidPrice: "81454.55", askPrice: "81454.56", bidQty: "1.9", askQty: "6.7" },
    { symbol: "LIXO", bidPrice: "0", askPrice: "0" },
  ]);
  it("bid/ask numéricos", () => assert.deepEqual(q.BTCUSDT, { bid: 81454.55, ask: 81454.56 }));
  it("sem book válido não entra", () => assert.ok(!("LIXO" in q)));
  it("vazio não quebra", () => assert.deepEqual(bookQuotes([]), {}));
});

describe("brapiQuotes", () => {
  const q = brapiQuotes(
    { results: [{ symbol: "EMBJ3", regularMarketPrice: 97.08, regularMarketChange: 1.47, regularMarketChangePercent: 1.54, shortName: "EMBJ3" }] },
    ["EMBR3"],
  );
  it("casa por índice (Brapi renomeia EMBR3->EMBJ3)", () => assert.deepEqual(q.EMBR3, { p: 97.08, v: 1.47, pc: 1.54, n: "EMBJ3" }));
  it("sem preço não entra", () => assert.deepEqual(brapiQuotes({ results: [{}] }, ["X"]), {}));
  it("resposta curta não desloca preço p/ o símbolo errado", () => {
    const q = brapiQuotes({ results: [{ symbol: "VALE3", regularMarketPrice: 71.07 }] }, ["PETR4", "VALE3"]);
    assert.ok(!("PETR4" in q), "PETR4 sem linha própria não herda a da VALE3: " + JSON.stringify(q));
    assert.equal(q.VALE3?.p, 71.07);
  });
});

describe("quotes com scanner morto", () => {
  // Rede que bloqueia o scanner mas alcança a Brapi (o caso do celular): B3
  // pura tem que sair pela Brapi mesmo sem token; IBOV continua exigindo.
  const semScanner = (brapi) => async (u) => {
    const url = String(u);
    if (url.includes("scanner.tradingview.com")) throw new Error("bloqueado");
    if (url.includes("brapi.dev")) return { json: async () => brapi };
    throw new Error("inesperado: " + url.slice(0, 80));
  };
  it("B3 sai pela Brapi sem token; IBOV fica em erro", async (t) => {
    let url = "";
    t.mock.method(globalThis, "fetch", semScanner({ results: [{ symbol: "PETR4", regularMarketPrice: 54.55, regularMarketChange: -0.29, regularMarketChangePercent: -0.53, shortName: "Petrobras" }] }));
    const st = { cls: { PETR4: "tv:BMFBOVESPA:PETR4", IBOV: "tv:BMFBOVESPA:IBOV" }, tok: "" };
    const q = await quotes(st, ["PETR4", "IBOV"]);
    assert.equal(q.PETR4?.p, 54.55, "B3 sem token tem fallback: " + JSON.stringify(q.PETR4));
    assert.ok(q.IBOV?.err, "IBOV sem token continua em erro");
  });
  it("com token, IBOV também sai pela Brapi", async (t) => {
    let url = "";
    t.mock.method(globalThis, "fetch", async (u) => {
      url = String(u);
      return semScanner({ results: [{ symbol: "^BVSP", regularMarketPrice: 191914.43, regularMarketChange: 4716.97, regularMarketChangePercent: 2.52 }] })(u);
    });
    const st = { cls: { IBOV2: "tv:BMFBOVESPA:IBOV" }, tok: "T" };
    const q = await quotes(st, ["IBOV2"]);
    assert.equal(q.IBOV2?.p, 191914.43, "com token o IBOV sai: " + JSON.stringify(q.IBOV2));
    assert.ok(url.includes("token=T"), "manda o token: " + url);
  });
  it("noFallback (servidor): sem sonda por símbolo nem Brapi — faltante custaria 1 subrequest cada", async (t) => {
    const urls = [];
    t.mock.method(globalThis, "fetch", async (u) => {
      const url = String(u);
      urls.push(url);
      if (url.includes("scanner.tradingview.com")) throw new Error("bloqueado");
      return { json: async () => ({ results: [{ symbol: "PETR4", regularMarketPrice: 54.55 }] }) };
    });
    const st = { cls: { PETR4: "tv:BMFBOVESPA:PETR4" }, tok: "" };
    const q = await quotes(st, ["PETR4"], true, { noFallback: true });
    assert.ok(!q.PETR4?.p, "sem fallback o faltante não sai pela Brapi/sonda");
    assert.ok(urls.every((u) => !u.includes("/symbol?") && !u.includes("brapi.dev")), "nenhuma sonda/Brapi: " + urls.join(" | "));
  });
  it("free da Brapi = 1 ativo por request: fallback cai 1x por símbolo (sem batch vírgula)", async (t) => {
    const urls = [];
    t.mock.method(globalThis, "fetch", async (u) => {
      const url = String(u);
      if (url.includes("scanner.tradingview.com")) throw new Error("bloqueado");
      urls.push(url);
      const sym = decodeURIComponent(url.split("/quote/")[1].split("?")[0]);
      return { json: async () => ({ results: [{ symbol: sym, regularMarketPrice: 10, shortName: sym }] }) };
    });
    const st = { cls: { ORCL34: "tv:BMFBOVESPA:ORCL34", MELI34: "tv:BMFBOVESPA:MELI34" }, tok: "T" };
    const q = await quotes(st, ["ORCL34", "MELI34"]);
    assert.equal(q.ORCL34?.p, 10, "ORCL34 sai pela Brapi: " + JSON.stringify(q.ORCL34));
    assert.equal(q.MELI34?.p, 10, "MELI34 sai pela Brapi: " + JSON.stringify(q.MELI34));
    assert.ok(urls.every((u) => !u.includes("/quote/,")), "nunca manda batch vírgulado: " + urls.join(" | "));
    assert.ok(urls.filter((u) => u.includes("brapi.dev")).length === 2, "1 request por símbolo");
  });
});

describe("fetchBinanceKlines", () => {
  it("CoinGecko diário é primeira fonte", async (t) => {
    const called = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      const parsed = new URL(url);
      called.push(parsed.hostname);
      return { ok: true, status: 200, statusText: "OK", headers: { get: () => "application/json" }, text: async () => JSON.stringify([[0, 1, 2, 0.5, 1.5]]) };
    });
    const rows = await fetchBinanceKlines("BTCUSDT", "1d", 90);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], [0, "1", "2", "0.5", "1.5", "0"]);
    assert.deepEqual(called, ["api.coingecko.com"]);
  });

  it("CoinGecko falha cai para Yahoo diário", async (t) => {
    const called = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      const parsed = new URL(url);
      called.push(parsed.hostname);
      if (parsed.hostname === "api.coingecko.com") return { ok: false, status: 429, statusText: "Too Many Requests", headers: { get: () => "application/json" }, text: async () => "{}" };
      const payload = { chart: { result: [{ timestamp: [0], indicators: { quote: [{ open: [1], high: [2], low: [0.5], close: [1.5], volume: [10] }] } }] } };
      return { ok: true, status: 200, statusText: "OK", headers: { get: () => "application/json" }, text: async () => JSON.stringify(payload) };
    });
    const rows = await fetchBinanceKlines("BTCUSDT", "1d", 90);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], [0, "1", "2", "0.5", "1.5", "10"]);
    assert.deepEqual(called.slice(0, 2), ["api.coingecko.com", "query1.finance.yahoo.com"]);
  });

  it("CoinGecko + Yahoo bloqueados, Binance first falls back api.binance.com", async (t) => {
    const called = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      const parsed = new URL(url);
      called.push(parsed.hostname);
      if (parsed.hostname === "api.coingecko.com" || parsed.hostname.startsWith("query1")) return { ok: false, status: 403, statusText: "Forbidden", headers: { get: () => "text/html" }, text: async () => "<html>blocked</html>" };
      if (parsed.hostname === "data-api.binance.vision") return { ok: false, status: 429, statusText: "Too Many Requests", headers: { get: () => "text/html" }, text: async () => "<html>blocked</html>" };
      return { ok: true, status: 200, statusText: "OK", headers: { get: () => "application/json" }, text: async () => JSON.stringify([[0, "1", "1", "1", "1", "1"]]) };
    });
    const rows = await fetchBinanceKlines("BTCUSDT", "1d", 90);
    assert.equal(rows.length, 1);
    assert.ok(called.includes("api.binance.com"));
  });

  it("erro de teto de subrequests aborta a cadeia na primeira fonte", async (t) => {
    const called = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      called.push(new URL(url).hostname);
      throw new Error("Too many subrequests by single Worker invocation. To configure this limit, refer to https://developers.cloudflare.com/workers/wrangler/configuration/#limits");
    });
    await assert.rejects(fetchBinanceKlines("BTCUSDT", "1d", 90), /Too many subrequests/);
    assert.deepEqual(called, ["api.coingecko.com"]); // Yahoo/Binance nem são tentados
  });
});

describe("cfdQuote (shape /api/tsq)", () => {
  it("prev vira base do pc% e do v$", () => {
    const q = cfdQuote({ p: 113.43, prev: 110.8, cur: "USD" });
    assert.equal(q.p, 113.43);
    assert.ok(Math.abs(q.v - 2.63) < 1e-9);
    assert.ok(Math.abs(q.pc - ((113.43 - 110.8) / 110.8) * 100) < 1e-9);
    assert.equal(q.cur, "USD");
    assert.equal(q.n, null);
  });
  it("sem prev: pc/v vazios, cur default USD", () => {
    const q = cfdQuote({ p: 5, prev: null, cur: null });
    assert.equal(q.v, 0);
    assert.equal(q.pc, 0);
    assert.equal(q.cur, "USD");
  });
  it("sem p: err", () => assert.deepEqual(cfdQuote(null), { err: 1 }));
});

describe("origemCfd (fallback Worker)", () => {
  it("C cobertos tentam o Worker; outros não", () => {
    assert.equal(origemCfd("IG:OILUK"), true);
    assert.equal(origemCfd("OANDA:NGAS"), true);
    assert.equal(origemCfd("CME_MINI:ES1!"), true);
    assert.equal(origemCfd("CME_MINI:NQ1!"), true);
    assert.equal(origemCfd("CBOT_MINI:YM1!"), true);
    assert.equal(origemCfd("BMFBOVESPA:WIN1!"), false, "sem Yahoo p/ Ibovespa futuro: só cota do scanner");
    assert.equal(origemCfd("NASDAQ:AAPL"), false);
    assert.equal(origemCfd("OANDA:XAUUSD"), false);
  });
  it("todo contínuo 1! vai para /futures/scan, não /brazil/scan nem /cfd/scan", () => {
    assert.equal(scanRegion("CME_MINI:ES1!"), "futures");
    assert.equal(scanRegion("BMFBOVESPA:WIN1!"), "futures");
    assert.equal(scanRegion("BMFBOVESPA:PETR4"), "brazil");
    assert.equal(scanRegion("NASDAQ:AAPL"), "america");
    assert.equal(scanRegion("BINANCE:BTCUSDT"), "crypto");
    assert.equal(scanRegion("OANDA:XAUUSD"), "cfd");
  });
});

describe("resolve", () => {
  it("mapa autoritativo corrige cls guardado errado (PETR4 era NASDAQ)", async () => {
    const st = { cls: { PETR4: "tv:NASDAQ:PETR4" } };
    assert.equal(await resolve(st, "PETR4"), "tv:BMFBOVESPA:PETR4");
    assert.equal(st.cls.PETR4, "tv:BMFBOVESPA:PETR4");
  });
  it("símbolo fora do mapa preserva a sonda guardada", async () => {
    assert.equal(await resolve({ cls: { ZZTOP: "tv:NYSE:ZZTOP" } }, "ZZTOP"), "tv:NYSE:ZZTOP");
  });
  it("AAPL usa NASDAQ do mapa, sem sonda", async () => {
    const st = { cls: {} };
    assert.equal(await resolve(st, "AAPL"), "tv:NASDAQ:AAPL");
  });
  it("B3 e par *USDT resolvem por seed, zero subrequests de sonda", async (t) => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => { calls++; throw new Error("não era pra sondar"); });
    const st = { cls: { BBDC4: "tv:NASDAQ:BBDC4" } }; // seed corrige cls guardado errado
    assert.equal(await resolve(st, "BBDC4"), "tv:BMFBOVESPA:BBDC4");
    assert.equal(await resolve(st, "NVDAUSDT"), "tv:BINANCE:NVDAUSDT");
    assert.equal(await resolve(st, "BTCUSDT"), "tv:BINANCE:BTCUSDT");
    assert.equal(await resolve(st, "BNBUSD"), "tv:BINANCE:BNBUSDT");
    assert.equal(await resolve(st, "DOGEUSD"), "tv:BINANCE:DOGEUSDT");
    assert.equal(calls, 0);
    assert.equal(await resolve(st, "USDBRL"), null); // FX não ganha seed BINANCE
    assert.equal(st.cls.USDBRL, undefined);
  });
});

describe("hist índices EUA", () => {
  const brapi = (h) => ({
    results: [{ regularMarketPrice: 50000, historicalDataPrice: h }],
  });
  const day = 86400000, now = Date.now();
  it("DJI 5Y vai de Brapi (^DJI) com clamp em 3M", async (t) => {
    const h = [];
    for (let i = 60; i >= 0; i--) h.push({ date: Math.floor((now - i * day) / 1000), open: 40000 + i, high: 40100 + i, low: 39900 + i, close: 40000 + i, volume: 100 });
    let url = "";
    t.mock.method(globalThis, "fetch", async (u) => {
      url = String(u);
      return { json: async () => brapi(h) };
    });
    const st = { cls: { DJI: "tv:DJ:DJI" }, range: "5Y", tok: "T" };
    const pts = await hist(st, "DJI");
    assert.ok(url.includes("/%5EDJI?") || url.includes("/^DJI?"), "pede ^DJI, pediu: " + url);
    assert.ok(url.includes("range=3mo"), "clampa em 3M, pediu: " + url);
    assert.equal(pts.length, 61);
    assert.equal(pts.clamped, true);
    assert.equal(pts[0].o, 40060);
  });
  it("SPX resolve ^GSPC", async (t) => {
    let url = "";
    t.mock.method(globalThis, "fetch", async (u) => {
      url = String(u);
      return { json: async () => brapi([]) };
    });
    const st = { cls: { SPX: "tv:SP:SPX" }, range: "1M", tok: "T" };
    await hist(st, "SPX").catch(() => {});
    assert.ok(url.includes("%5EGSPC") || url.includes("^GSPC"), "pede ^GSPC, pediu: " + url);
  });
  it("NKY (TVC:NI225) resolve ^N225 e prata continua sem histórico", async (t) => {
    let url = "";
    t.mock.method(globalThis, "fetch", async (u) => {
      url = String(u);
      return { json: async () => brapi([]) };
    });
    const st = { cls: { NKY: "tv:TVC:NI225" }, range: "1M", tok: "T" };
    await hist(st, "NKY").catch(() => {});
    assert.ok(url.includes("%5EN225") || url.includes("^N225"), "pede ^N225, pediu: " + url);
    const st2 = { cls: { SILVER: "tv:TVC:SILVER" }, range: "1M", tok: "T" };
    await assert.rejects(hist(st2, "SILVER"));
  });
  it("IBM 1W clampa interval=1d (free EUA não aceita 15m)", async (t) => {
    let url = "";
    t.mock.method(globalThis, "fetch", async (u) => {
      url = String(u);
      return { json: async () => brapi([]) };
    });
    const st = { cls: { IBM: "tv:NYSE:IBM" }, range: "1W", tok: "T" };
    await hist(st, "IBM").catch(() => {});
    assert.ok(url.includes("interval=1d"), "força 1d, pediu: " + url);
    assert.ok(url.includes("range=5d"), "mantém range 5d, pediu: " + url);
  });
  it("Brapi negou 15m uma vez: próxima range vai direto de 1d (SO1D lembrado)", async (t) => {
    const urls = [];
    t.mock.method(globalThis, "fetch", async (u) => {
      const url = String(u);
      urls.push(url);
      if (url.includes("interval=15m")) return { json: async () => ({ error: true, code: "INVALID_INTERVAL", message: "only 1d" }) };
      return { json: async () => brapi([]) };
    });
    const st = { cls: { VALE3: "tv:BMFBOVESPA:VALE3" }, range: "1D", tok: "T" };
    await hist(st, "VALE3").catch(() => {});
    assert.equal(urls.filter((u) => u.includes("interval=15m")).length, 1, "1ª range reprova o 15m e cai p/ 1d: " + urls.join(" | "));
    urls.length = 0;
    const st2 = { cls: { VALE3: "tv:BMFBOVESPA:VALE3" }, range: "1W", tok: "T" };
    await hist(st2, "VALE3").catch(() => {});
    assert.ok(urls.length >= 1 && urls.every((u) => !u.includes("interval=15m")), "2ª range não repete o 15m negado: " + urls.join(" | "));
  });
  it("PETR4 1W mantém 15m (B3 pura aceita no free)", async (t) => {
    let url = "";
    t.mock.method(globalThis, "fetch", async (u) => {
      url = String(u);
      return { json: async () => brapi([]) };
    });
    const st = { cls: { PETR4: "tv:BMFBOVESPA:PETR4" }, range: "1W" };
    await hist(st, "PETR4").catch(() => {});
    assert.ok(url.includes("interval=15m"), "B3 livre com 15m, pediu: " + url);
  });
  it("BPAC11 sem token com MISSING_TOKEN vira erro 'token' (não genérico)", async (t) => {
    t.mock.method(globalThis, "fetch", async () => ({ json: async () => ({ error: true, message: "Token de autenticação não fornecido", code: "MISSING_TOKEN" }) }));
    const st = { cls: { BPAC11: "tv:BMFBOVESPA:BPAC11" }, range: "1W", tok: "" };
    await assert.rejects(hist(st, "BPAC11"), (e) => e === "token", "BPAC11 401 tem que pedir token");
  });
  it("Brapi com outro erro continua genérico", async (t) => {
    t.mock.method(globalThis, "fetch", async () => ({ json: async () => ({ error: true, message: "boom" }) }));
    const st = { cls: { PETR4: "tv:BMFBOVESPA:PETR4" }, range: "1W", tok: "" };
    await assert.rejects(hist(st, "PETR4"), (e) => e === 0, "erro não-auth segue genérico");
  });
  it("token inválido/expirado também vira 'token'", async (t) => {
    t.mock.method(globalThis, "fetch", async () => ({ json: async () => ({ error: true, message: "Invalid token", code: "INVALID_TOKEN" }) }));
    const st = { cls: { BPAC11: "tv:BMFBOVESPA:BPAC11" }, range: "1W", tok: "VELHO" };
    await assert.rejects(hist(st, "BPAC11"), (e) => e === "token", "token ruim tem que pedir token");
  });
  it("IBOV 1d: stub zerado com timestamp repetido saneia (zero vira close, vale último)", async (t) => {
    const d1 = 1791255600;
    t.mock.method(globalThis, "fetch", async () => ({
      json: async () => ({ results: [{ regularMarketPrice: 205835.2969, historicalDataPrice: [
        { date: d1, open: 206925, high: 209523, low: 204725, close: 205835, volume: 17217100 },
        { date: d1, open: 0, high: 0, low: 0, close: 205835.2969, volume: 0 },
      ] }] }),
    }));
    const st = { cls: { IBOV: "tv:BMFBOVESPA:IBOV" }, range: "1D", tok: "T" };
    const pts = await hist(st, "IBOV").catch((e) => e);
    // 2 barras viram 1 válida (sem o/h/l zerados, sem timestamp duplicado)
    assert.equal(pts.length, 1, "dedupe: " + JSON.stringify(pts));
    assert.ok(pts[0].o > 0 && pts[0].h >= pts[0].c && pts[0].l <= pts[0].c, "barra válida: " + JSON.stringify(pts[0]));
  });
  it("AMER3 1W com token: 15m negado (INVALID_INTERVAL) cai p/ 1d e desenha", async (t) => {    const urls = [];
    const day = 86400000, now = Date.now();
    t.mock.method(globalThis, "fetch", async (u) => {
      urls.push(String(u));
      if (String(u).includes("interval=15m")) return { json: async () => ({ error: true, message: 'O intervalo "15m" não está disponível no seu plano.', code: "INVALID_INTERVAL" }) };
      return { json: async () => ({ results: [{ regularMarketPrice: 6.08, historicalDataPrice: [0, 1, 2, 3, 4].map((i) => ({ date: Math.floor((now - (4 - i) * day) / 1000), open: 6, high: 6.1, low: 5.9, close: 6 + i * 0.01, volume: 100 })) }] }) };
    });
    const st = { cls: { AMER3: "tv:BMFBOVESPA:AMER3" }, range: "1W", tok: "T" };
    const pts = await hist(st, "AMER3");
    assert.equal(pts.length, 5, "veio diário no retry");
    assert.ok(urls[0].includes("interval=15m") && urls[1].includes("interval=1d"), "retry 1x com 1d: " + urls.join(" | "));
  });
});

describe("brapiSymbolFor/needsBrapiToken", () => {
  it("PETR4 sem token", () => assert.equal(needsBrapiToken("BMFBOVESPA:PETR4"), false));
  it("BDR com token", () => assert.equal(needsBrapiToken("BMFBOVESPA:AAPL34"), true));
  it("IBOV vira ^BVSP e pede token", () => {
    assert.equal(brapiSymbolFor("BMFBOVESPA:IBOV"), "^BVSP");
    assert.equal(needsBrapiToken("BMFBOVESPA:IBOV"), true);
  });
  it("EUA pede token", () => assert.equal(needsBrapiToken("NASDAQ:AAPL"), true));
  it("índices mapeiam p/ Yahoo (^)", () => {
    assert.equal(brapiSymbolFor("DJ:DJI"), "^DJI");
    assert.equal(brapiSymbolFor("NASDAQ:NDX"), "^NDX");
    assert.equal(brapiSymbolFor("SP:SPX"), "^GSPC");
    assert.equal(brapiSymbolFor("BME:IBC"), "^IBEX");
    assert.equal(brapiSymbolFor("XETR:DAX"), "^GDAXI");
    assert.equal(brapiSymbolFor("TVC:NI225"), "^N225");
    assert.equal(brapiSymbolFor("SSE:000300"), "000300.SS");
  });
});

describe("fxSeriesFromRates", () => {
  const rates = { "2026-09-16": { BRL: 5.1201, EUR: 0.869 }, "2026-09-17": { BRL: 5.1307, EUR: 0.871 } };
  it("USDBRL direto", () => {
    const pts = fxSeriesFromRates(rates, "USDBRL");
    assert.equal(pts.length, 2);
    assert.ok(Math.abs(pts[1].c - 5.1307) < 1e-9);
    assert.equal(pts[0].t, Date.parse("2026-09-16T12:00:00Z"));
  });
  it("EURBRL via cross, sem NaN", () => {
    const pts = fxSeriesFromRates(rates, "EURBRL");
    assert.ok(pts.every((p) => Number.isFinite(p.c)));
    assert.ok(Math.abs(pts[1].c - 5.1307 / 0.871) < 1e-9);
  });
});
