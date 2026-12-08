#!/bin/sh
set -eu

POT_HOST="127.0.0.1"
POT_PORT="4416"

if [ -f /opt/bgutil-pot-provider/server/build/main.js ]; then
  node /opt/bgutil-pot-provider/server/build/main.js --host "$POT_HOST" --port "$POT_PORT" &
  POT_PID=$!
  export POT_PROVIDER_URL="${POT_PROVIDER_URL:-http://${POT_HOST}:${POT_PORT}}"
  trap 'kill "$POT_PID" 2>/dev/null || true' EXIT INT TERM
fi

exec node dist/index.js
