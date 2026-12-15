@echo off
rem Run the tracker server on this PC: http://localhost:8765
cd /d "%~dp0"
set "PYTHONHOME="
set "PYTHONPATH="
if not exist .venv\Scripts\python.exe py -3 -m venv .venv
.venv\Scripts\python.exe -m pip install -q -r requirements.txt
.venv\Scripts\python.exe -m server.cli serve --host 127.0.0.1 --port 8765
pause
