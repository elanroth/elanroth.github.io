#!/usr/bin/env bash
# Hi-Lo-Jack local dev: the Firebase Realtime Database emulator + the Vite dev server.
#
#   npm run hilojack:dev            # this computer only  → http://localhost:5173/?tab=hilojack&full=1&lobby=1
#   npm run hilojack:dev -- --host  # also on the LAN, so a phone on the same Wi-Fi can join
#
# The emulator (port 9000) is started only if nothing is listening there yet,
# and is stopped again when Vite exits. Nothing is deployed anywhere.
set -euo pipefail
cd "$(dirname "$0")/.."

EMU_LOG="${TMPDIR:-/tmp}/hilojack-emulator.log"
PROJECT="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(".firebaserc","utf8")).projects.default)}catch{console.log("demo-hilojack")}')"
STARTED_EMU=""

if ! lsof -iTCP:9000 -sTCP:LISTEN -n -P >/dev/null 2>&1; then
  echo "[hilojack-dev] starting database emulator (project $PROJECT) on :9000 …"
  if command -v firebase >/dev/null 2>&1; then FB=firebase; else FB="npx --yes firebase-tools"; fi
  $FB emulators:start --only database --project "$PROJECT" >"$EMU_LOG" 2>&1 &
  STARTED_EMU=$!
  for _ in $(seq 1 60); do
    lsof -iTCP:9000 -sTCP:LISTEN -n -P >/dev/null 2>&1 && break
    sleep 0.5
  done
  lsof -iTCP:9000 -sTCP:LISTEN -n -P >/dev/null 2>&1 || { echo "[hilojack-dev] emulator did not start; see $EMU_LOG"; exit 1; }
  echo "[hilojack-dev] emulator up (log: $EMU_LOG)"
else
  echo "[hilojack-dev] database emulator already running on :9000"
fi

cleanup() { [ -n "$STARTED_EMU" ] && kill "$STARTED_EMU" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

if [[ " $* " == *" --host"* ]]; then
  IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')"
  echo "[hilojack-dev] phone on the same Wi-Fi: http://${IP:-<this-mac-ip>}:5173/?tab=hilojack&full=1&lobby=1"
fi
npx vite "$@"
