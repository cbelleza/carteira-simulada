#!/usr/bin/env bash
# carteira-simulada — dev local: Vite/HMR + Worker embutido (um servidor só).
set -euo pipefail
cd "$(dirname "$0")"

command -v node >/dev/null || { echo "Node 20+ necessário: https://nodejs.org"; exit 1; }

# Segredos de dev vão para o ambiente: o cloudflare.config.ts injeta no Worker
# só com o gate ligado (o plugin do Cloudflare não lê .dev.vars sozinho no dev).
if [ -f .dev.vars ]; then set -a; . ./.dev.vars; set +a; fi
export CARTEIRA_DEV_SECRETS=1

PORT="${1:-5173}"

# Um servidor só: o @cloudflare/vite-plugin roda o Worker dentro do Vite.
[ -x node_modules/.bin/vite ] || npm ci --no-audit --no-fund
echo "Carteira local: UI e API em http://localhost:$PORT"
npm run dev -- --port "$PORT" --strictPort
