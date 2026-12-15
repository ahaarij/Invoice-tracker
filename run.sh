#!/bin/bash
# Run the tracker server on this computer: http://localhost:8765
cd "$(dirname "$0")"
[ -d .venv ] || python3 -m venv .venv
.venv/bin/python -m pip install -q -r requirements.txt
exec .venv/bin/python -m server.cli serve --host 127.0.0.1 --port 8765
