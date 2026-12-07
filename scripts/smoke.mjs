import { readFile } from "node:fs/promises";

// shortcut: URL fixa da conta da casa; upgrade: passar SMOKE_URL ao publicar em outra conta/domínio.
const base = new URL(process.env.SMOKE_URL || "https://carteira-simulada.ofbizbrazil1.workers.dev");
const localHtml = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
const localSw = await readFile(new URL("../dist/sw.js", import.meta.url), "utf8");
const localSwHash = localSw.match(/const V = "cs-v([a-f0-9]{12})"/)?.[1];
const localAssets = [...localHtml.matchAll(/["'](\/assets\/[^"']+\.(?:js|css))(?:\?v=[^"']*)?["']/g)].map((m) => m[1]);
if (!localSwHash || !localAssets.length) throw new Error("build local sem shell versionado");

async function smoke() {
  // `cache: no-store` manda o header ao browser, mas o edge do Cloudflare
  // responde de cache próprio (`cf-cache-status: HIT`) logo após o upload — o
  // SW remoto ainda é o anterior e o smoke acusava hash divergente num deploy
  // que estava certo. O parametro de bust garante ler o objeto novo.
  const bust = `?smoke=${localSwHash}`;
  const [rootResponse, swResponse] = await Promise.all([
    fetch(new URL(`/${bust}`, base), { cache: "no-store" }),
    fetch(new URL(`/sw.js${bust}`, base), { cache: "no-store" }),
  ]);
  if (rootResponse.status !== 200) throw new Error(`root: HTTP ${rootResponse.status}`);
  if (swResponse.status !== 200) throw new Error(`sw.js: HTTP ${swResponse.status}`);
  const html = await rootResponse.text();
  const sw = await swResponse.text();
  const swHash = sw.match(/const V = "cs-v([a-f0-9]{12})"/)?.[1];
  for (const asset of localAssets) if (!html.includes(asset)) throw new Error(`HTML remoto sem ${asset}`);
  if (swHash !== localSwHash) throw new Error(`hash SW divergente: remoto ${swHash || "ausente"}, local ${localSwHash}`);
  console.log(`Smoke OK: ${base.origin} (${localSwHash})`);
}

for (let attempt = 0; attempt < 12; attempt++) {
  try {
    await smoke();
    break;
  } catch (error) {
    if (attempt === 11) throw error;
    // Espera crescente: o deploy termina antes de o edge propagar. 12 tentativas
    // somam ~35s, o suficiente para o edge girar o SW.
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * (attempt + 1), 5000)));
  }
}
