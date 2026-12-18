import { defineConfig } from "cf/config";
import root from "../cloudflare.config.ts";

// O plugin do Vite procura `cloudflare.config.ts` na raiz do Vite (public/) e
// resolve o `entrypoint` a partir dela; o cf CLI lê a canônica da raiz do repo.
// Tudo vem da canônica, só o caminho do entrypoint muda.
export default defineConfig({
  worker: { ...root.worker, entrypoint: "../worker.js" },
});
