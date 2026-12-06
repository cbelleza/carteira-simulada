import { createHash } from "node:crypto";
import { cp, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = join(root, "dist");

await build();
await mkdir(join(output, "icons"), { recursive: true });
await cp(join(root, "public/icons"), join(output, "icons"), { recursive: true });
await cp(join(root, "public/vendor"), join(output, "vendor"), { recursive: true });
for (const file of ["sw.js", "manifest.webmanifest", "favicon.svg", "apple-touch-icon.png"]) {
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
for (const file of ["/manifest.webmanifest", "/favicon.svg", "/apple-touch-icon.png", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/vendor/lightweight-charts.standalone.production.js"]) {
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
console.log(`Assets versionados: ${version}`);
