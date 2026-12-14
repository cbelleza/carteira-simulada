import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../public/src/main.js", import.meta.url), "utf8");

describe("atualização do service worker", () => {
  it("checa na hora ao voltar a aba/online, com throttle próprio no focus", () => {
    assert.match(src, /addEventListener\("visibilitychange", \(\) => \{ if \(!document\.hidden\) check\(true\); \}\)/);
    assert.match(src, /addEventListener\("online", \(\) => check\(true\)\)/);
    assert.match(src, /agora - swFocusAt >= 300000/, "focus no piso de 5min, fora do caminho da volta de aba");
    assert.match(src, /setInterval\(\(\) => check\(true\), 3600000\)/);
    assert.match(src, /let podeRecarregar = false;/, "abertura fria não arma o reload");
    assert.match(src, /if \(!podeRecarregar\) return;/, "claim do boot assume sem reload");
  });

  it("boot força update e o 1º claim não recarrega", () => {
    assert.match(src, /register\("\/sw\.js"\)\.then\(\(reg\) => \{[\s\S]*?check\(\);/, "update() logo após registrar");
    assert.match(src, /if \(!hadController\) \{ hadController = true; return; \}/, "instalação não é update");
  });
});
