import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { marketOf, sessionStatus, normalizeMarkets, marketsForChoice, choiceForMarkets, MARKET_KINDS } from "../public/src/market.js";

// BRT = UTC-3 o ano todo. NY = UTC-5 no inverno, UTC-4 no verão (DST via Intl).
const at = (iso) => new Date(iso);

describe("classe de ativo", () => {
  it("registry e cs-cls definem a classe", () => {
    assert.equal(marketOf("BTCUSD", "tv:BINANCE:BTCUSDT"), "crypto");
    assert.equal(marketOf("PETR4", "tv:BMFBOVESPA:PETR4"), "b3");
    assert.equal(marketOf("AAPL", "tv:NASDAQ:AAPL"), "us");
    assert.equal(marketOf("GOLD", "tv:OANDA:XAUUSD"), "cfd");
  });
  it("símbolo digitado cai no padrão do código", () => {
    assert.equal(marketOf("SOLUSDT"), "crypto");
    assert.equal(marketOf("BBAS3"), "b3");
    assert.equal(marketOf("TSLA"), "us");
  });
});

describe("filtro de mercados", () => {
  it("config ausente = todos; inválidos são descartados; vazio permanece vazio", () => {
    assert.deepEqual(normalizeMarkets(undefined), MARKET_KINDS);
    assert.deepEqual(normalizeMarkets(["crypto", "b3", "crypto", "lixo"]), ["crypto", "b3"]);
    assert.deepEqual(normalizeMarkets([]), []);
  });
  it("select de um mercado: Todos expande, escolha única vira array, mistura volta a Todos", () => {
    assert.deepEqual(marketsForChoice("all"), MARKET_KINDS);
    assert.deepEqual(marketsForChoice("crypto"), ["crypto"]);
    assert.equal(choiceForMarkets(["b3"]), "b3");
    assert.equal(choiceForMarkets(["crypto", "b3"]), "all");
    assert.deepEqual(marketsForChoice("none"), []);
    assert.deepEqual(marketsForChoice("cfd"), ["cfd"]);
    assert.equal(choiceForMarkets([]), "none");
    assert.equal(choiceForMarkets(["cfd"]), "cfd");
  });
});

describe("pregão", () => {
  it("cripto opera no fim de semana", () => {
    const s = sessionStatus("BTCUSD", "tv:BINANCE:BTCUSDT", at("2026-12-06T14:00:00Z"));
    assert.equal(s.open, true);
    assert.equal(s.label, "24h");
  });

  it("B3: aberto em dia útil das 10 às 17 BRT; fechado antes, depois e no sábado", () => {
    const a = sessionStatus("PETR4", "tv:BMFBOVESPA:PETR4", at("2026-12-08T15:00:00Z")); // 12:00 BRT
    assert.equal(a.open, true);
    assert.match(a.detail, /17:00 BRT/);
    assert.equal(sessionStatus("PETR4", "", at("2026-12-08T12:00:00Z")).open, false); // 09:00 BRT
    assert.equal(sessionStatus("PETR4", "", at("2026-12-08T21:00:00Z")).open, false); // 18:00 BRT
    assert.equal(sessionStatus("PETR4", "", at("2026-12-05T15:00:00Z")).label, "Fim de semana");
  });

  it("EUA: 09:30–16:00 em Nova York, com DST", () => {
    assert.equal(sessionStatus("AAPL", "tv:NASDAQ:AAPL", at("2026-12-07T15:00:00Z")).open, true); // 10:00 EST
    assert.equal(sessionStatus("AAPL", "tv:NASDAQ:AAPL", at("2026-12-07T21:30:00Z")).open, false); // 16:30 EST
    assert.equal(sessionStatus("AAPL", "tv:NASDAQ:AAPL", at("2026-07-06T14:00:00Z")).open, true); // 10:00 EDT
    assert.equal(sessionStatus("AAPL", "tv:NASDAQ:AAPL", at("2026-07-06T13:00:00Z")).open, false); // 09:00 EDT
  });

  it("CFD segue seg–sex; ativo sem regra não é bloqueado", () => {
    assert.equal(sessionStatus("GOLD", "tv:OANDA:XAUUSD", at("2026-12-08T15:00:00Z")).open, true);
    assert.equal(sessionStatus("GOLD", "tv:OANDA:XAUUSD", at("2026-12-05T15:00:00Z")).open, false);
    assert.equal(sessionStatus("AB.CD", "", at("2026-12-05T15:00:00Z")).open, true);
  });
});
