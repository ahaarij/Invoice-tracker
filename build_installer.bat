@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
:: Builds installer_output\EInvoicingTracker-Setup-<version>.exe with Inno Setup 6 (same as AMail's build_installer.bat).

set "REPO=%~dp0"
set "ISS=%REPO%installer.iss"
set "ISCC="

if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if not defined ISCC (
    for /f "tokens=2,*" %%A in ('reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 6_is1" /v InstallLocation 2^>nul') do (
        if /i "%%A"=="InstallLocation" set "ISCC=%%BISCC.exe"
    )
)
if not defined ISCC (
    for /f "tokens=2,*" %%A in ('reg query "HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Inno Setup 6_is1" /v InstallLocation 2^>nul') do (
        if /i "%%A"=="InstallLocation" set "ISCC=%%BISCC.exe"
    )
)
if not defined ISCC if exist "C:\InnoSetup\ISCC.exe" set "ISCC=C:\InnoSetup\ISCC.exe"
if not defined ISCC (
    echo ERROR: Inno Setup 6 not found. Install it from https://jrsoftware.org/isinfo.php
    pause
    exit /b 1
)
echo Found compiler: "%ISCC%"

if not exist "%REPO%dist\EInvoicingTracker\EInvoicingTracker.exe" (
    echo ERROR: dist\EInvoicingTracker\EInvoicingTracker.exe not found. Run build_exe.bat first.
    pause
    exit /b 1
)

:: Version comes from launcher\version.py, so it is set in one place only.
set "VER="
for /f "tokens=2 delims==" %%V in ('findstr /b /c:"VERSION" "%REPO%launcher\version.py"') do set "VER=%%~V"
set "VER=!VER: =!"
set "VER=!VER:"=!"
if not defined VER (
    echo ERROR: Could not read VERSION from launcher\version.py
    pause
    exit /b 1
)
echo Version: !VER!

if not exist "%REPO%installer_output" mkdir "%REPO%installer_output"
"%ISCC%" /DAppVersion=!VER! "%ISS%"
if errorlevel 1 (
    echo ERROR: Inno Setup compilation failed.
    pause
    exit /b 1
)

echo.
echo Installer built:
dir /b "%REPO%installer_output\*.exe"
echo.
echo To publish it as an update, run:  .venv\Scripts\python.exe scripts\make_release.py
pause
