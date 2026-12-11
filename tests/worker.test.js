// Handler do Worker (worker.js): origem, rotas do robô, /env.js e rate-limit.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const fakeEnv = () => ({
  ASSETS: { fetch: async () => new Response("asset", { status: 200 }) },
  SERVER_ROBOT: {
    idFromName: (name) => name,
    get: () => ({ fetch: async () => new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } }) }),
  },
});
const req = (path, init = {}) => new Request(`https://x${path}`, init);

describe("worker fetch", () => {
  it("health e env.js vazio em produção", async () => {
    const h = await worker.fetch(req("/api/health"), fakeEnv());
    assert.equal(h.status, 200);
    assert.deepEqual(await h.json(), { ok: true });
    const e = await worker.fetch(req("/env.js"), fakeEnv());
    assert.equal(await e.text(), "window.__ENV={};");
  });

  it("127.0.0.1 em navegação GET redireciona p/ localhost (localStorage único); /api não", async () => {
    const nav = await worker.fetch(new Request("http://127.0.0.1:8788/algum/caminho?x=1"), fakeEnv());
    assert.equal(nav.status, 302);
    assert.equal(nav.headers.get("location"), "http://localhost:8788/algum/caminho?x=1");
    const api = await worker.fetch(new Request("http://127.0.0.1:8788/api/health"), fakeEnv());
    assert.notEqual(api.status, 302, "/api nunca redireciona (fetch quebraria)");
  });

  it("POST cross-origin é barrado antes do robô", async () => {
    const r = await worker.fetch(req("/api/server-robot/start", {
      method: "POST", headers: { origin: "https://evil.test" }, body: "{}",
    }), fakeEnv());
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { error: "origem_nao_permitida" });
  });

  it("rotas do robô sem token (sem login por desenho): qualquer chamada passa", async () => {
    const r = await worker.fetch(req("/api/server-robot/start", { method: "POST", body: "{}" }), fakeEnv());
    assert.equal(r.status, 200);
  });

  it("rate-limit por IP em /api após 120/min", async () => {
    const env = fakeEnv();
    let last;
    for (let i = 0; i < 121; i++) {
      last = await worker.fetch(req("/api/health", { headers: { "cf-connecting-ip": "rl-teste-ip" } }), env);
    }
    assert.equal(last.status, 429);
  });
});
