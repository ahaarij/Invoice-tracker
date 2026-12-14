@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
:: Builds dist\EInvoicingTracker\EInvoicingTracker.exe (same steps as AMail's build_exe.bat).
:: Python is only needed to BUILD. The installed tracker runs without it.
::
::   build_exe.bat                                   find Python by itself
::   build_exe.bat "C:\Program Files\Python312\python.exe"   use this one
::
:: Python is searched for the way the AMail backend installer does it: the given path, then the
:: "py -3" launcher, then python on PATH, then the usual python.org install folders.

:: Another program may set PYTHONHOME / PYTHONPATH system-wide (ZKBioTime does). That makes every
:: python.exe load that program's library and crash. Clear them for this build only.
set "PYTHONHOME="
set "PYTHONPATH="

set "REPO=%CD%"
set "VENV=%REPO%\.venv"
set "PYTHON=%VENV%\Scripts\python.exe"
set "CHECK=import sys; assert sys.version_info >= (3, 10); print(sys.executable)"

if not exist "%REPO%\tracker.spec" (
    echo ERROR: tracker.spec not found. Run this from the Invoice-tracker folder.
    pause
    exit /b 1
)

set "SYSPY="
if not "%~1"=="" (
    "%~1" -c "%CHECK%" >nul 2>&1 && set "SYSPY="%~1""
    if not defined SYSPY (
        echo ERROR: "%~1" is not Python 3.10 or newer.
        pause
        exit /b 1
    )
)
if not defined SYSPY ( py -3 -c "%CHECK%" >nul 2>&1 && set "SYSPY=py -3" )
if not defined SYSPY ( python -c "%CHECK%" >nul 2>&1 && set "SYSPY=python" )
if not defined SYSPY (
    for /d %%D in ("%ProgramFiles%\Python3*" "%LOCALAPPDATA%\Programs\Python\Python3*") do (
        if not defined SYSPY if exist "%%~D\python.exe" (
            "%%~D\python.exe" -c "%CHECK%" >nul 2>&1 && set "SYSPY="%%~D\python.exe""
        )
    )
)
if not defined SYSPY (
    echo ERROR: Python 3.10 or newer was not found on this PC.
    echo Install it from https://www.python.org/downloads/ with "Add python.exe to PATH" ticked,
    echo then run this again. Or pass the path:  build_exe.bat "C:\Program Files\Python312\python.exe"
    pause
    exit /b 1
)
for /f "delims=" %%P in ('!SYSPY! -c "%CHECK%"') do set "FOUND=%%P"
echo Using Python: !FOUND!

echo Creating a clean virtual environment...
if exist "%VENV%" rmdir /s /q "%VENV%"
!SYSPY! -m venv "%VENV%"
if errorlevel 1 (
    echo ERROR: Could not create the virtual environment.
    pause
    exit /b 1
)

echo Installing build tools...
"%PYTHON%" -m pip install --upgrade pip
if errorlevel 1 goto :error
"%PYTHON%" -m pip install -r "%REPO%\requirements-build.txt"
if errorlevel 1 goto :error

echo Building the Windows application...
if exist "%REPO%\build" rmdir /s /q "%REPO%\build"
if exist "%REPO%\dist\EInvoicingTracker" rmdir /s /q "%REPO%\dist\EInvoicingTracker"
"%PYTHON%" -m PyInstaller "%REPO%\tracker.spec" --noconfirm
if errorlevel 1 goto :error

echo.
echo Build completed: dist\EInvoicingTracker\EInvoicingTracker.exe
echo Next: build_installer.bat
pause
exit /b 0

:error
echo.
echo ERROR: Build failed.
pause
exit /b 1
