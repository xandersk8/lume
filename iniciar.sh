#!/usr/bin/env bash
# Lume — inicia o servidor local e abre a interface no navegador.
# Uso: ./iniciar.sh            (ou LUME_PORT=9000 ./iniciar.sh)
# Para só subir o servidor, sem abrir o navegador: LUME_NO_BROWSER=1 ./iniciar.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${LUME_PORT:-8765}"
URL="http://127.0.0.1:${PORT}"

cd "$APP_DIR"
mkdir -p data

if ! curl -fsS -m 1 "${URL}/api/health" >/dev/null 2>&1; then
  (setsid nohup env LUME_PORT="$PORT" python3 "${APP_DIR}/server.py" > "${APP_DIR}/data/server.log" 2>&1 &)
  for _ in $(seq 1 40); do
    curl -fsS -m 1 "${URL}/api/health" >/dev/null 2>&1 && break
    sleep 0.25
  done
fi

if ! curl -fsS -m 1 "${URL}/api/health" >/dev/null 2>&1; then
  echo "Não foi possível iniciar o Lume. Veja o log em ${APP_DIR}/data/server.log" >&2
  exit 1
fi

echo "Lume no ar em ${URL}"

if [ "${LUME_NO_BROWSER:-0}" != "1" ] \
  && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] \
  && command -v xdg-open >/dev/null 2>&1; then
  xdg-open "${URL}" >/dev/null 2>&1 &
fi
