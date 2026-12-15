@echo off
rem Database backup for the scheduled tasks:  backup.cmd <folder under data\backups> <copies to keep>
cd /d "%~dp0\..\.."
set "PYTHONHOME="
set "PYTHONPATH="
.venv\Scripts\python.exe -m server.cli backup data\backups\%1 --keep %2 >> data\logs\backup.log 2>&1
