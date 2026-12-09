import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { newState } from "../public/src/portfolio.js";
import {
  ScheduledRobot,
  newScheduledRobot,
  runScheduledBotRound,
  scheduledRobotStatus,
} from "../srv/scheduled-bot.js";

const NOW = Date.UTC(2026, 11, 7, 15, 0, 0);

test("rodada server-side reusa evaluate + portfolio e registra operação simulada", async () => {
  const robot = newScheduledRobot();
  robot.enabled = true;
  robot.sim = newState(100000);
  robot.cfg.markets = ["crypto"];
  robot.market = "crypto";
  robot.watch = ["BTCUSD"];
  robot.cls.BTCUSD = "tv:BINANCE:BTCUSDT";

  const result = await runScheduledBotRound(robot, {
    now: NOW,
    refreshWatchlistEnabled: false,
    quoteProvider: async () => ({
      BTCUSD: { p: 50000, cur: "USD" },
      USDBRL: { p: 5, cur: "BRL" },
      EURBRL: { p: 5.5, cur: "BRL" },
    }),
    loadHist: async () => Array.from({ length: 30 }, () => ({ c: 100, h: 101, l: 99 })),
    evaluateFn: () => ({ action: "buy", valueBRL: 1000, reason: "teste", score: 1 }),
  });

  assert.equal(result.acts, 1);
  assert.ok(robot.sim.cash < 100000);
  assert.ok(robot.sim.positions.BTCUSD.qty > 0);
  const trade = robot.sim.trades.at(-1);
  assert.equal(trade.origin, "bot");
  assert.equal(trade.sym, "BTCUSD");
  assert.equal(trade.side, "buy");
  assert.match(robot.botLog.at(-1).detail, /teste/);
  const status = scheduledRobotStatus(robot);
  assert.equal(status.simulatedOnly, true);
  assert.equal(status.prices.BTCUSD, 250000);
  assert.equal(status.quotes.BTCUSD.p, 50000);
  assert.equal(status.lastEvals.BTCUSD.reason, "teste");
  assert.doesNotMatch(JSON.stringify(status), /BRAPI|TOKEN|tok/);
});

test("hist cripto server-side: klines direto na Binance, 1 subrequest", async (t) => {
  const called = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    called.push(String(url));
    return { ok: true, json: async () => Array.from({ length: 30 }, (_, i) => [i, "100", "101", "99", "100", "1"]) };
  });
  const robot = newScheduledRobot();
  robot.enabled = true;
  robot.cfg.markets = ["crypto"];
  robot.watch = ["BTCUSD"];
  robot.cls.BTCUSD = "tv:BINANCE:BTCUSDT";
  const result = await runScheduledBotRound(robot, {
    now: NOW,
    refreshWatchlistEnabled: false,
    quoteProvider: async () => ({ BTCUSD: { p: 50000, cur: "USD" }, USDBRL: { p: 5, cur: "BRL" }, EURBRL: { p: 5.5, cur: "BRL" } }),
    evaluateFn: () => ({ action: "buy", valueBRL: 1000, reason: "teste", score: 1 }),
  });
  assert.equal(result.acts, 1);
  assert.equal(called.length, 1);
  assert.match(called[0], /data-api\.binance\.vision\/api\/v3\/klines\?symbol=BTCUSDT&interval=1d&limit=180/);
});

test("hist cripto server-side: Binance fora do ar cai pra cadeia do providers", async (t) => {
  const hosts = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const parsed = new URL(url);
    hosts.push(parsed.hostname);
    if (parsed.hostname === "data-api.binance.vision") return { ok: false, status: 451, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify([[0, 1, 2, 0.5, 1.5]]) };
  });
  const robot = newScheduledRobot();
  robot.enabled = true;
  robot.cfg.markets = ["crypto"];
  robot.watch = ["BTCUSD"];
  robot.cls.BTCUSD = "tv:BINANCE:BTCUSDT";
  const result = await runScheduledBotRound(robot, {
    now: NOW,
    refreshWatchlistEnabled: false,
    quoteProvider: async () => ({ BTCUSD: { p: 50000, cur: "USD" }, USDBRL: { p: 5, cur: "BRL" } }),
    evaluateFn: () => ({ action: "buy", valueBRL: 1000, reason: "teste", score: 1 }),
  });
  assert.equal(result.acts, 1);
  assert.deepEqual(hosts.slice(0, 2), ["data-api.binance.vision", "api.coingecko.com"]);
});

test("history failure diagnostic", async () => {
  const robot = newScheduledRobot();
  robot.watch = ["BTCUSD"];
  robot.cls.BTCUSD = "tv:BINANCE:BTCUSDT";
  robot.cfg.markets = ["crypto"];
  const result = await runScheduledBotRound(robot, {
    now: NOW,
    refreshWatchlistEnabled: false,
    quoteProvider: async () => ({ BTCUSD: { p: 50000, cur: "USD" }, USDBRL: { p: 5, cur: "BRL" } }),
    loadHist: async () => { throw new Error("histórico falhou"); },
  });
  assert.equal(result.historyErrors.length, 1);
  assert.equal(result.historyErrors[0].sym, "BTCUSD");
  assert.match(result.historyErrors[0].error, /histórico falhou/);
  assert.equal(result.historyCounts.BTCUSD, undefined);
});

test("rodada sem cotação fresca não opera", async () => {
  const robot = newScheduledRobot();
  robot.watch = ["BTCUSD"];
  robot.cls.BTCUSD = "tv:BINANCE:BTCUSDT";
  robot.cfg.markets = ["crypto"];
  const result = await runScheduledBotRound(robot, {
    now: NOW,
    refreshWatchlistEnabled: false,
    quoteProvider: async () => ({}),
    loadHist: async () => { throw new Error("não deve precisar histórico"); },
  });
  assert.equal(result.acts, 0);
  assert.equal(robot.sim.trades.length, 0);
});

test("Durable Object agenda alarme, persiste estado e para sem guardar token", async () => {
  let stored = null;
  let alarmAt = null;
  const storage = {
    get: async () => stored,
    put: async (_key, value) => { stored = value; },
    setAlarm: async (at) => { alarmAt = at; },
    deleteAlarm: async () => { alarmAt = null; },
  };
  const robot = new ScheduledRobot({ storage }, { BRAPI_API_TOKEN: "segredo-teste" });

  const start = await robot.fetch(new Request("https://x/api/server-robot/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cfg: { intervalSec: 15 }, watch: ["BTCUSDT"], cls: { BTCUSD: "tv:BINANCE:BTCUSDT" }, market: "crypto" }),
  }));
  assert.equal(start.status, 200);
  assert.equal(stored.enabled, true);
  assert.equal(stored.cfg.intervalSec, 60); // piso server-side
  assert.ok(alarmAt > Date.now());
  assert.equal(stored.tok, "");
  assert.doesNotMatch(JSON.stringify(stored), /segredo-teste/);

  const stop = await robot.fetch(new Request("https://x/api/server-robot/stop", { method: "POST" }));
  assert.equal(stop.status, 200);
  assert.equal(stored.enabled, false);
  assert.equal(alarmAt, null);
});

test("reset apaga carteira, histórico e alarme do servidor", async () => {
  let stored = null;
  let alarmAt = null;
  const storage = {
    get: async () => stored,
    put: async (_key, value) => { stored = value; },
    setAlarm: async (at) => { alarmAt = at; },
    deleteAlarm: async () => { alarmAt = null; },
  };
  const robot = new ScheduledRobot({ storage }, {});
  await robot.fetch(new Request("https://x/api/server-robot/start", { method: "POST" }));
  stored.sim.positions.BTCUSD = { qty: 1, avgBRL: 100 };
  stored.sim.trades.push({ id: "x", t: 1, sym: "BTCUSD", side: "buy", qty: 1, priceBRL: 100, valueBRL: 100, origin: "bot" });
  stored.botLog.push({ t: 1, sym: "BTCUSD", action: "buy", detail: "teste" });
  stored.runs = 7;

  const reset = await robot.fetch(new Request("https://x/api/server-robot/reset", { method: "POST" }));
  assert.equal(reset.status, 200);
  assert.equal(stored.enabled, false);
  assert.ok(alarmAt == null);
  assert.deepEqual(stored.sim.positions, {});
  assert.deepEqual(stored.sim.trades, []);
  assert.deepEqual(stored.botLog, []);
  assert.equal(stored.runs, 0);
  assert.equal(stored.sim.cash, 100000);
  const status = await reset.json();
  assert.deepEqual(status.positions, {});
  assert.equal(status.trades.length, 0);
});

test("stop durante rodada do alarme não é desfeito (epoch descarta a gravação velha)", async () => {
  let stored = null;
  let alarmAt = null;
  const storage = {
    get: async () => stored,
    put: async (_key, value) => { stored = value; },
    setAlarm: async (at) => { alarmAt = at; },
    deleteAlarm: async () => { alarmAt = null; },
  };
  const robot = new ScheduledRobot({ storage }, {});
  await robot.fetch(new Request("https://x/api/server-robot/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ watch: [], market: "none" }),
  }));
  assert.equal(stored.enabled, true);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const alarmP = robot.alarm(async () => { await gate; return { acts: 0 }; });
  await new Promise((resolve) => setTimeout(resolve, 10)); // alarme já leu o estado e entrou na rodada
  await robot.fetch(new Request("https://x/api/server-robot/stop", { method: "POST" }));
  release();
  await alarmP;
  assert.equal(stored.enabled, false); // cópia velha do alarme não ressuscita o robô
  assert.equal(alarmAt, null);
});

test("alarm do Cloudflare (alarmInfo objeto) roda a rodada real em vez de virar roundFn", async () => {
  let stored = null;
  let alarmAt = null;
  const storage = {
    get: async () => stored,
    put: async (_key, value) => { stored = value; },
    setAlarm: async (at) => { alarmAt = at; },
    deleteAlarm: async () => { alarmAt = null; },
  };
  const robot = new ScheduledRobot({ storage }, {});
  await robot.fetch(new Request("https://x/api/server-robot/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ watch: [], market: "none" }),
  }));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("offline no teste"); };
  try {
    await robot.alarm({ retryCount: 0, isRetry: false }); // formato que o runtime do Cloudflare passa
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(stored.lastError, "");
  assert.equal(stored.runs, 1);
  assert.ok(alarmAt > Date.now()); // reagendou a próxima rodada
});

test("write compacta trades antigos do servidor preservando o realizado", async () => {
  let stored = null;
  const storage = {
    get: async () => stored,
    put: async (_key, value) => { stored = value; },
    setAlarm: async () => {},
    deleteAlarm: async () => {},
  };
  const robot = new ScheduledRobot({ storage }, {});
  await robot.fetch(new Request("https://x/api/server-robot/start", { method: "POST" }));
  stored.sim.trades = Array.from({ length: 502 }, (_, i) => ({ t: i, sym: "X", side: "sell", qty: 1, priceBRL: 10, valueBRL: 10, realizedBRL: 1, origin: "bot", reason: "alvo", cur: "BRL" }));
  await robot.write(stored);
  assert.equal(stored.sim.trades.length, 502);
  assert.equal(stored.sim.trades.reduce((a, t) => a + (t.realizedBRL || 0), 0), 502);
  assert.equal(stored.sim.trades[0].reason, undefined); // antigo compactado
  assert.equal(stored.sim.trades.at(-1).reason, "alvo"); // recente intacto
});

test("capital da tela: start aplica só em sim virgem, reset usa o valor, startedAt renova", async () => {
  let stored = null;
  const storage = {
    get: async () => stored,
    put: async (_key, value) => { stored = value; },
    setAlarm: async () => {},
    deleteAlarm: async () => {},
  };
  const robot = new ScheduledRobot({ storage }, {});
  const post = (action, body) => robot.fetch(new Request(`https://x/api/server-robot/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  await post("start", { initialCash: 300000 }); // sim virgem: aplica
  assert.equal(stored.sim.cash, 300000);
  assert.equal(stored.sim.initialCash, 300000);
  await post("reset", { initialCash: 250000 });
  assert.equal(stored.sim.cash, 250000);
  assert.equal(stored.sim.initialCash, 250000);
  stored.sim.trades.push({ id: "x", t: 1, sym: "X", side: "buy", qty: 1, priceBRL: 1, valueBRL: 1, origin: "bot" });
  stored.startedAt = 123;
  await post("start", { initialCash: 999000 }); // com histórico: não zera na surpresa
  assert.equal(stored.sim.cash, 250000);
  assert.notEqual(stored.startedAt, 123);
  await post("reset", { initialCash: 1 }); // inválido: volta ao padrão
  assert.equal(stored.sim.cash, 100000);
});

test("start com watch local vazio preserva watch do servidor e força rediscovery", async () => {
  let stored = null;
  let alarmAt = null;
  const storage = {
    get: async () => stored,
    put: async (_key, value) => { stored = value; },
    setAlarm: async (at) => { alarmAt = at; },
    deleteAlarm: async () => { alarmAt = null; },
  };
  const robot = new ScheduledRobot({ storage }, {});
  await robot.fetch(new Request("https://x/api/server-robot/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ watch: ["BTCUSD"], market: "crypto" }),
  }));
  stored.watch = ["ETHUSD"];
  stored.lastDiscoveryAt = Date.now();
  stored.lastEvals.ETHUSD = { reason: "antigo" };

  const restart = await robot.fetch(new Request("https://x/api/server-robot/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ market: "crypto" }), // watch local vazio
  }));
  assert.equal(restart.status, 200);
  assert.deepEqual(stored.watch, ["ETHUSD"]);
  assert.equal(stored.lastDiscoveryAt, 0);
  assert.deepEqual(stored.lastEvals, {});
  assert.ok(alarmAt > Date.now());
});

test("um único botão inicia/para backend; scheduler local removido", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const src = await readFile(new URL("../public/src/main.js", import.meta.url), "utf8");
  assert.equal((html.match(/id="btn-autopilot"/g) || []).length, 1);
  assert.doesNotMatch(html, /btn-server-autopilot/);
  assert.doesNotMatch(html, /Ativar autopiloto \(simulado\)/);
  assert.match(html, /Rodar 24\/7 no servidor \(simulado\)/);
  assert.match(src, /\$\("btn-autopilot"\)\.addEventListener\("click"[\s\S]*?serverRobotRequest\("stop"\)[\s\S]*?startServerRobot\(\)/);
  assert.match(src, /serverRobotRequest\("start", serverRobotStartPayload\(\)\)/);
  assert.match(src, /async function resetSimulation[\s\S]*?serverRobotRequest\("reset", \{ initialCash: capital \}\)/);
  assert.doesNotMatch(src, /\$\("btn-server-autopilot"\)/);
  assert.doesNotMatch(src, /\nsetInterval\([\s\S]*?botRun\(false\)/);
  assert.doesNotMatch(src, /botRun\(false\);/);
  assert.doesNotMatch(src, /async function botRun/); // a cópia local morta saiu: só o robô do servidor roda
});
