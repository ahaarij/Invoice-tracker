@echo off
setlocal
cd /d "%~dp0"
:: Builds dist\EInvoicingTracker\EInvoicingTracker.exe (same steps as AMail's build_exe.bat).
:: Needs Python 3.10+ from python.org with "Add Python to PATH" ticked.

set "REPO=%CD%"
set "VENV=%REPO%\.venv"
set "PYTHON=%VENV%\Scripts\python.exe"

echo.
echo Project folder: "%REPO%"
if not exist "%REPO%\tracker.spec" (
    echo ERROR: tracker.spec not found. Run this from the Invoice-tracker folder.
    pause
    exit /b 1
)

echo Creating a clean virtual environment...
if exist "%VENV%" rmdir /s /q "%VENV%"
py -3 -m venv "%VENV%"
if errorlevel 1 (
    echo ERROR: Could not create the virtual environment. Is Python 3.10+ installed?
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
