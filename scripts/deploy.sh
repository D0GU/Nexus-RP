#!/usr/bin/env bash
# Put the current code on the live site (nexus.kdash.site) without disrupting anyone's session:
#   1. tests must pass
#   2. build into web/dist-stage (npm run build never touches the live site)
#   3. only if server code changed since the last deploy: wait until no reply is being written and no voice
#      draft is running, then restart the service (logins survive a restart; they live in accounts.sqlite)
#   4. swap the new web files in at once: web/dist is a symlink to web/releases/<time>; the previous
#      release's hashed assets are kept for 14 days so tabs that are already open keep working
# Usage: scripts/deploy.sh [--restart]   (--restart forces step 3)
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${NEXUS_PORT:-38308}"
health() { curl -sf "http://127.0.0.1:$PORT/api/health" 2>/dev/null || echo '{}'; }
jobs() { health | python3 -c 'import sys, json; d = json.load(sys.stdin); print(d.get("busy", 0) + d.get("drafting", 0))'; }

echo "== tests"
set +e; out=$(npm test 2>&1); code=$?; set -e
echo "$out" | grep -E '^# (pass|fail)' || true
if [ $code -ne 0 ]; then echo "$out" | grep -E '^not ok' | head; echo "Tests failed: nothing deployed."; exit 1; fi

echo "== build (stage)"
npm run build --silent >/dev/null
[ -f web/dist-stage/index.html ] || { echo "Build produced no index.html: nothing deployed."; exit 1; }

sum=$( { find server -name '*.js' -not -path 'server/test/*' -print0 | sort -z | xargs -0 sha256sum; sha256sum package.json; } | sha256sum | cut -c1-16)
if [ "$sum" != "$(cat .deployed-server 2>/dev/null || true)" ] || [ "${1:-}" = "--restart" ]; then
  echo "== server code changed: restarting once nobody is mid-reply"
  n=$(jobs)
  for _ in $(seq 1 120); do [ "$n" = "0" ] && break; echo "   $n job(s) running, waiting…"; sleep 5; n=$(jobs); done
  if [ "$n" != "0" ]; then echo "Still busy after 10 minutes: server not restarted, web files not swapped. Run again later."; exit 1; fi
  systemctl --user restart nexus
  for _ in $(seq 1 30); do [ "$(health)" != "{}" ] && break; sleep 1; done
  [ "$(health)" != "{}" ] || { echo "Nexus did not come back up: check journalctl --user -u nexus"; exit 1; }
  echo "$sum" > .deployed-server
  echo "   restarted"
else
  echo "== server code unchanged: no restart"
fi

echo "== web files"
mkdir -p web/releases
rel="web/releases/$(date +%Y%m%d-%H%M%S)"
cp -a web/dist-stage "$rel"
if [ -d web/dist/assets ]; then cp -a --update=none web/dist/assets/. "$rel/assets/"; fi           # keep what open tabs may still ask for
find "$rel/assets" -type f -mtime +14 -delete 2>/dev/null || true
if [ -d web/dist ] && [ ! -L web/dist ]; then mv web/dist web/releases/before-staging; fi  # one-time: old real folder
ln -sfn "releases/$(basename "$rel")" web/dist.tmp && mv -Tf web/dist.tmp web/dist      # atomic switch
ls -1dt web/releases/*/ | tail -n +4 | xargs -r rm -rf                                   # keep the last 3 releases
echo "   live: $rel"
echo "Deployed. Open tabs pick up the new version on their next reload."
