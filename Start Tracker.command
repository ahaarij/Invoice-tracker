#!/bin/bash
# Opens the E-Invoicing Planner at http://127.0.0.1:8765 (this Mac only; data stays in the browser).
DIR="$(cd "$(dirname "$0")" && pwd)"
if ! lsof -i :8765 >/dev/null 2>&1; then
  (cd "$DIR/app" && python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 &)
fi
sleep 1
open "http://127.0.0.1:8765/index.html"
