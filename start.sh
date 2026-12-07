#!/usr/bin/env bash
# carteira-simulada — dev local: Vite/HMR :5173 + Worker :8788 (sem D1)
set -euo pipefail
cd "$(dirname "$0")"

command -v node >/dev/null || { echo "Node 20+ necessário: https://nodejs.org"; exit 1; }

WORKER_PORT="${1:-8788}"
export VITE_API_TARGET="http://127.0.0.1:$WORKER_PORT"
# Porta da API ocupada por outro processo (um `wrangler dev` anterior que não
# morreu, outro projeto, etc.). Sem esta checagem o wrangler falha em silêncio
# com "Address already in use", o Worker não sobe, e o Vite — que faz proxy de
# /api para a porta da API — despeja ECONNREFUSED a cada requisição. O sintoma
# ("erro de conexão") aparece longe da causa.
porta_ocupada() {
  if command -v ss >/dev/null; then ss -tln 2>/dev/null | grep -q ":$WORKER_PORT[[:space:]]"
  elif command -v lsof >/dev/null; then lsof -iTCP:"$WORKER_PORT" -sTCP:LISTEN >/dev/null 2>&1
  else return 1; fi
}
dono_da_porta() {
  if command -v ss >/dev/null; then ss -tlnp 2>/dev/null | grep ":$WORKER_PORT[[:space:]]" | head -1
  elif command -v lsof >/dev/null; then lsof -iTCP:"$WORKER_PORT" -sTCP:LISTEN -P -n 2>/dev/null | tail -n +2 | head -1
  fi
}
if porta_ocupada; then
  echo "ERRO: a porta $WORKER_PORT (API) já está em uso por outro processo:" >&2
  dono_da_porta | sed 's/^/  /' >&2
  echo "Feche o outro servidor (Ctrl+C no terminal dele). Achou o PID na linha" >&2
  echo "acima e não sabe de onde veio? Mate o GRUPO, nunca o processo por nome:" >&2
  echo "  kill -TERM -- -\$(ps -o pgid= -p <PID> | tr -d ' ')" >&2
  exit 1
fi
# wrangler é devDependency (binário local, sem `npx @latest` baixando a cada
# boot); sem node_modules ele instala a versão mais recente antes de subir.
[ -x node_modules/.bin/wrangler ] || npm update --no-package-lock
# wrangler dev exige assets.directory (dist/) mesmo em dev; clone novo não tem dist/.
[ -f dist/index.html ] || npm run build
# Worker com grupo próprio (setsid): o trap mata o GRUPO — `kill`/`pkill` no PID
# pegava o wrangler e o workerd ignorava o TERM, segurando a porta e obrigando
# dois Ctrl+C. Aqui um basta: TERM, 1s, KILL no grupo.
SAIR=""
WORKER_PGID=""
cleanup() {
  SAIR=1
  [ -n "${WORKER_PGID:-}" ] || return 0
  kill -TERM -- "-$WORKER_PGID" 2>/dev/null || true
  sleep 1
  kill -KILL -- "-$WORKER_PGID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM
setsid ./node_modules/.bin/wrangler dev --port "$WORKER_PORT" &
WORKER_PGID=$!
ready=
# O wrangler leva ~30s para responder (mais no primeiro boot); 30s passava no
# limite e falhava em boot lento, subindo o Vite com a API fora (ECONNREFUSED).
for _ in $(seq 1 120); do
  if [ -n "$SAIR" ]; then exit 130; fi # Ctrl+C no meio da espera: sai, sem subir o Vite
  if curl -fsS -o /dev/null "http://127.0.0.1:$WORKER_PORT/api/health"; then
    ready=1
    break
  fi
  sleep 1
done
[ -n "$ready" ] || echo "aviso: API :$WORKER_PORT ainda não respondeu — veja o log do wrangler"
echo "Carteira local: UI http://localhost:5173 · API http://localhost:$WORKER_PORT"
npm run dev
