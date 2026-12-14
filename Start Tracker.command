#!/bin/bash
# Opens the E-Invoicing Tracker at http://127.0.0.1:8765 and starts the Tally connector on port 8770.
# Both are local only. Tally's address is set in tally-connector/config.json.
DIR="$(cd "$(dirname "$0")" && pwd)"
if ! lsof -i :8765 >/dev/null 2>&1; then
  (cd "$DIR/app" && python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 &)
fi
if ! lsof -i :8770 >/dev/null 2>&1; then
  (python3 "$DIR/tally-connector/tally_bridge.py" >> "$DIR/tally-connector/connector.log" 2>&1 &)
fi
sleep 1
open "http://127.0.0.1:8765/index.html"
