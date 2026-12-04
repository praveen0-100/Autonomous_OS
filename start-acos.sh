#!/usr/bin/env sh
# ACOS launcher for macOS / Linux.  Usage: ./start-acos.sh [fullscreen|nobrowser]
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "[ACOS] Node.js 18+ is required: https://nodejs.org"; exit 1; }
PORT="${ACOS_PORT:-7777}"
URL="http://localhost:$PORT"

open_ui() {
  i=0; while [ $i -lt 40 ]; do curl -s "$URL/api/health" >/dev/null 2>&1 && break; sleep 0.5; i=$((i+1)); done
  FLAG="--app=$URL"; [ "$1" = "fullscreen" ] && FLAG="--kiosk $URL"
  PROFILE="${HOME}/.acos/browser-profile"; mkdir -p "$PROFILE"
  for b in google-chrome chromium chromium-browser microsoft-edge; do
    command -v "$b" >/dev/null 2>&1 && { "$b" $FLAG --user-data-dir="$PROFILE" --no-first-run >/dev/null 2>&1 & return; }
  done
  if [ -d "/Applications/Google Chrome.app" ]; then open -na "Google Chrome" --args $FLAG --user-data-dir="$PROFILE"; return; fi
  (command -v xdg-open >/dev/null && xdg-open "$URL") || open "$URL"
}

[ "$1" != "nobrowser" ] && open_ui "$1" &
while :; do
  node server.js; code=$?
  [ "$code" = "3" ] && { echo "[ACOS] Restarting kernel..."; continue; }
  break
done
