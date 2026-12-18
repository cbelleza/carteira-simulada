import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// O @cloudflare/vite-plugin (root do Vite = public/) escreve o Build Output
// Specification em public/.cloudflare/output/<versão>/workers/<nome>/assets.
// É esse diretório que o `cf deploy --prebuilt` publica rodando em public/.
async function assetsDoBuildOutput() {
  const base = join(root, "public/.cloudflare/output");
  for (const versao of await readdir(base)) {
    for (const worker of await readdir(join(base, versao, "workers"))) {
      const dir = join(base, versao, "workers", worker, "assets");
      try {
        await access(join(dir, ".vite/manifest.json"));
        return dir;
      } catch {}
    }
  }
  throw new Error("Build Output do Cloudflare sem assets/.vite/manifest.json");
}

// Pela CLI: o `vite build` programático não gera o config.json do Build Output,
// que o `cf deploy --prebuilt` exige.
execFileSync(join(root, "node_modules/.bin/vite"), ["build"], { stdio: "inherit" });
const output = await assetsDoBuildOutput();
await mkdir(join(output, "icons"), { recursive: true });
await cp(join(root, "public/icons"), join(output, "icons"), { recursive: true });
await cp(join(root, "public/vendor"), join(output, "vendor"), { recursive: true });
for (const file of ["sw.js"]) {
  await copyFile(join(root, "public", file), join(output, file));
}

const manifest = JSON.parse(await readFile(join(output, ".vite/manifest.json"), "utf8"));
const files = new Set(["/", "/index.html"]);
function addEntry(entry) {
  if (!entry) return;
  files.add(`/${entry.file}`);
  entry.css?.forEach((file) => files.add(`/${file}`));
  entry.assets?.forEach((file) => files.add(`/${file}`));
  entry.imports?.forEach((key) => addEntry(manifest[key]));
}
Object.values(manifest).forEach(addEntry);
for (const file of ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/vendor/lightweight-charts.standalone.production.js"]) {
  files.add(file);
}

const shell = [...files].sort();
const hash = createHash("sha256");
for (const file of shell) {
  hash.update(file);
  try { hash.update(await readFile(join(output, file === "/" ? "index.html" : file.slice(1)))); } catch {}
}
const version = hash.digest("hex").slice(0, 12);
const index = await readFile(join(output, "index.html"), "utf8");
await writeFile(join(output, "index.html"), index.replace(/\?v=(?:dev|[a-f0-9]{12})/g, `?v=${version}`));
const sourceSw = (await readFile(join(root, "public/sw.js"), "utf8"))
  .replace(/const V = "cs-v[^"]+"/, `const V = "cs-v${version}"`)
  .replace(/const SHELL = \[[\s\S]*?\];/, `const SHELL = ${JSON.stringify(shell.map((file) => file === "/" ? "/" : `${file}?v=${version}`))};`);
await writeFile(join(output, "sw.js"), sourceSw);
await rm(join(output, ".vite"), { recursive: true, force: true });
// dist/ espelha o resultado só por compatibilidade: smoke/shots leem daqui;
// o deploy publica o Build Output, não dist.
await rm(join(root, "dist"), { recursive: true, force: true });
await cp(output, join(root, "dist"), { recursive: true });
console.log(`Assets versionados: ${version}`);
