import { bindings, defineConfig, exports } from "cf/config";

// Segredos de dev: o start.sh exporta o .dev.vars no ambiente do processo e
// liga CARTEIRA_DEV_SECRETS=1. Em produção os mesmos nomes são secrets do Worker
// (cf workers secrets update), e o deploy não liga o gate.
const devEnv = process.env.CARTEIRA_DEV_SECRETS === "1"
  ? Object.fromEntries(
    ["BRAPI_API_TOKEN"]
      .filter((nome) => process.env[nome])
      .map((nome) => [nome, bindings.text(process.env[nome] as string)]),
  )
  : {};

/**
 * Config canônica do Worker (assets + Durable Object).
 * - Dev: o @cloudflare/vite-plugin roda o Worker dentro do Vite; não há
 *   servidor separado nem proxy de /api.
 * - `.dev.vars` não é lido pelo cf: o start.sh exporta no ambiente e os
 *   segredos de dev entram aqui via `devEnv`.
 * - O DO `ScheduledRobot` é declarado como export vivo com storage sqlite
 *   (equivalente à antiga migration `v1-server-robot`).
 */
export default defineConfig({
  worker: {
    name: "carteira-simulada",
    compatibilityDate: "2026-09-30",
    entrypoint: "worker.js",
    assets: {
      runWorkerFirst: ["/*"],
    },
    exports: {
      ScheduledRobot: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      ASSETS: bindings.assets(),
      SERVER_ROBOT: bindings.durableObject({ worker: "carteira-simulada", exportName: "ScheduledRobot" }),
      ...devEnv,
    },
  },
});
