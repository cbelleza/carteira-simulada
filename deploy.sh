#!/usr/bin/env bash
# carteira-simulada — deploy: valida (test+check, salvo SKIP_VALIDATE=1), build, publica Worker+assets e roda o smoke.
# Sem D1, sem segredos obrigatórios: o token Brapi é do navegador do usuário.
set -euo pipefail
cd "$(dirname "$0")"

command -v node >/dev/null || { echo "Node 20+ necessário: https://nodejs.org"; exit 1; }

if [ -f .dev.vars ]; then
  set -a
  source .dev.vars
  set +a
fi

# O CI já rodou test+check antes de chegar aqui; com SKIP_VALIDATE=1 a
# publicação pula a revalidação. Sem a variável, o script se auto-valida.
if [ "${SKIP_VALIDATE:-0}" = "1" ]; then
  printf '%s\n' "SKIP_VALIDATE=1: pulando test+check (já validados no CI)."
else
  npm test
  npm run check --silent
fi
if [ "${SKIP_BUILD:-0}" = "1" ] && [ -f dist/index.html ]; then
  printf '%s\n' "SKIP_BUILD=1: reusando dist/ já construído no CI."
else
  npm run build
fi
npm run deploy
npm run smoke
