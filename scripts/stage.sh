#!/usr/bin/env bash
# A private test copy of Nexus for trying changes before they go live (scripts/deploy.sh does that part).
# Builds into web/dist-stage and runs a second server on 127.0.0.1:38397 that serves it, with its own copy of
# the data in ~/.local/share/nexus-stage (accounts, user databases, media) so nothing real is touched.
# It has no OpenRouter key, so it cannot spend money; replies and helpers need NEXUS_OPENROUTER_API pointed
# at a local stand-in (the tests do that) or a key put in its config yourself.
# Usage: scripts/stage.sh [--fresh] [--stop]     --fresh recopies the live data first
set -euo pipefail
cd "$(dirname "$0")/.."
STAGE="${NEXUS_STAGE_DIR:-$HOME/.local/share/nexus-stage}"
LIVE="${NEXUS_DATA:-$HOME/.local/share/nexus}"
PORT="${NEXUS_STAGE_PORT:-38397}"

stop() { local p; p=$(lsof -ti "tcp:$PORT" -sTCP:LISTEN 2>/dev/null || true); [ -n "$p" ] && kill $p && sleep 0.5; return 0; }
if [ "${1:-}" = "--stop" ]; then stop; echo "Stage server stopped."; exit 0; fi

npm run build --silent >/dev/null
echo "Built web/dist-stage."

if [ "${1:-}" = "--fresh" ] || [ ! -f "$STAGE/data/accounts.sqlite" ]; then
  stop
  rm -rf "$STAGE/data"; mkdir -p "$STAGE/data/users" "$STAGE/config" "$STAGE/backups"; chmod 700 "$STAGE" "$STAGE/config"
  node -e "$(cat <<'JS'
const { DatabaseSync } = require('node:sqlite'); const fs = require('fs');
const [live, stage] = process.argv.slice(1);
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const copy = (a, b) => new DatabaseSync(a, { readOnly: true }).exec(`VACUUM INTO ${lit(b)}`);
copy(`${live}/accounts.sqlite`, `${stage}/data/accounts.sqlite`);
for (const f of fs.readdirSync(`${live}/users`).filter((f) => /^\d+\.sqlite$/.test(f))) copy(`${live}/users/${f}`, `${stage}/data/users/${f}`);
JS
)" "$LIVE" "$STAGE" 2>/dev/null
  cp -a "$LIVE/media" "$STAGE/data/media"
  echo "Copied live data into $STAGE/data."
fi

stop
NEXUS_DATA="$STAGE/data" NEXUS_CONFIG="$STAGE/config" NEXUS_BACKUPS="$STAGE/backups" NEXUS_PORT="$PORT" NEXUS_NO_NIGHTLY=1 \
  NEXUS_INSECURE_COOKIES=1 NEXUS_WEB_DIST=web/dist-stage nohup node server/index.js > "$STAGE/server.log" 2>&1 &
for _ in $(seq 1 30); do curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 0.5; done
curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null || { echo "Stage server did not start: see $STAGE/server.log"; exit 1; }
echo "Stage server: http://127.0.0.1:$PORT (same logins as live; ssh -L $PORT:127.0.0.1:$PORT kali to open it from another machine)."
