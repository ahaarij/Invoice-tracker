@echo off
rem Runs the tracker for the "E-Invoicing Tracker" scheduled task (see setup-server.ps1).
rem Listens on 127.0.0.1 only: the public address comes through Cloudflare Tunnel. Restarts it if it stops.
cd /d "%~dp0\..\.."
set "PORT=%~1"
if "%PORT%"=="" set "PORT=8765"
rem Programs like ZKBioTime set these system-wide; they crash Python.
set "PYTHONHOME="
set "PYTHONPATH="
if not exist data\logs mkdir data\logs
:loop
echo [%date% %time%] starting on port %PORT% >> data\logs\server.log
.venv\Scripts\python.exe -m server.cli serve --host 127.0.0.1 --port %PORT% >> data\logs\server.log 2>&1
echo [%date% %time%] stopped (exit %errorlevel%), restarting in 10 s >> data\logs\server.log
timeout /t 10 /nobreak > nul
goto loop
