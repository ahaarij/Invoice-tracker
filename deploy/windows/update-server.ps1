param([int]$Port = 8765)
# Auto-update, run every 5 minutes by the "E-Invoicing Tracker update" scheduled task (as SYSTEM). From fxlog.
# When GitHub's main branch has new commits:
#   back up the database -> pull -> install packages if they changed -> run the tests
#   -> restart the app -> check it answers.
# If the tests or the restart fail, it rolls back to the previous version, keeps the app
# running on it, and skips that commit until a newer one arrives. Log: data\logs\update.log
# Windows PowerShell 5.1: native programs' stderr must not stop the script, so errors are
# checked through $LASTEXITCODE instead of $ErrorActionPreference = "Stop".
$ErrorActionPreference = "Continue"
$env:PYTHONHOME = ""; $env:PYTHONPATH = ""
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
Set-Location $root
$py = "$root\.venv\Scripts\python.exe"
$logFile = "$root\data\logs\update.log"
$skipFile = "$root\data\update-skip.txt"
New-Item -ItemType Directory -Force -Path "$root\data\logs" | Out-Null

function Log($msg) { Add-Content -Path $logFile -Value ("[{0:yyyy-MM-dd HH:mm:ss}] {1}" -f (Get-Date), $msg) }
function Run($exe, [string[]]$argv) {
    # Run a program, append its output to the log, return $true on exit code 0.
    $out = & $exe @argv 2>&1 | Out-String
    if ($out.Trim()) { Add-Content -Path $logFile -Value $out.TrimEnd() }
    return ($LASTEXITCODE -eq 0)
}
function Healthy {
    for ($i = 0; $i -lt 12; $i++) {
        Start-Sleep -Seconds 5
        try { Invoke-RestMethod http://127.0.0.1:$Port/health -TimeoutSec 5 | Out-Null; return $true } catch { }
    }
    return $false
}
function Restart-App {
    & "$PSScriptRoot\stop-server.ps1" | Out-Null
    Start-ScheduledTask -TaskName "E-Invoicing Tracker"
    return (Healthy)
}
# Alerts are optional: a missing or broken notify.ps1 must never stop a deploy.
if (Test-Path "$PSScriptRoot\notify.ps1") { try { . "$PSScriptRoot\notify.ps1" } catch { } }
if (-not (Get-Command Send-DeployAlert -ErrorAction SilentlyContinue)) { function Send-DeployAlert([string]$text) { } }

# 1. Anything new? (quiet when not, so the log only shows real events)
& git fetch -q origin main *> $null
if ($LASTEXITCODE -ne 0) {
    # Log a failing fetch at most once an hour, not every 5 minutes.
    if ((Get-Date).Minute -lt 5) { Log "git fetch failed (network down, or the deploy key was removed from GitHub)" }
    exit 1
}
$old = (& git rev-parse HEAD).Trim()
$new = (& git rev-parse origin/main).Trim()
if ($old -eq $new) { exit 0 }
if ((Test-Path $skipFile) -and ((Get-Content $skipFile -Raw).Trim() -eq $new)) { exit 0 }
if (& git status --porcelain --untracked-files=no) {
    if ((Get-Date).Minute -lt 5) { Log "not updating: files in $root were edited by hand (git status shows changes)" }
    exit 1
}

Log "update $($old.Substring(0,7)) -> $($new.Substring(0,7)): $((& git log -1 --format=%s $new))"

# 2. Safety copy of the database first
Run $py @("-m", "server.cli", "backup", "data\backups\pre-update", "--keep", "20") | Out-Null

# 3. Pull and install
if (-not (Run "git" @("merge", "--ff-only", "-q", "origin/main"))) {
    # main's history was rewritten on GitHub; nothing here was edited by hand (checked above), so take it as it is
    Log "main was rewritten on GitHub: moving to it"
    if (-not (Run "git" @("reset", "-q", "--hard", "origin/main"))) {
        Log "not updating: couldn't move to the rewritten main. Fix by hand: git reset --hard origin/main"
        Set-Content $skipFile $new
        exit 1
    }
}
& git diff --quiet $old $new -- requirements.txt requirements-test.txt
$reqChanged = ($LASTEXITCODE -ne 0)
$ok = $true
if ($reqChanged) { $ok = Run $py @("-m", "pip", "install", "--quiet", "-r", "requirements-test.txt") }

# 4. Test the new code before it goes live (the running app keeps serving meanwhile)
if ($ok) { $ok = Run $py @("-m", "pytest", "-q", "-p", "no:cacheprovider") }

function Roll-Back($why) {
    Log "ROLLING BACK to $($old.Substring(0,7)): $why"
    Send-DeployAlert "[E-Invoicing Tracker] Update rolled back on ${env:COMPUTERNAME}: $why"
    & git reset -q --hard $old
    if ($reqChanged) { Run $py @("-m", "pip", "install", "--quiet", "-r", "requirements-test.txt") | Out-Null }
    Set-Content $skipFile $new
}

if (-not $ok) {
    Roll-Back "packages or tests failed; the app was not restarted"
    exit 1
}

# 5. Go live
if (Restart-App) {
    Log "update OK, app restarted on $($new.Substring(0,7))"
    Send-DeployAlert "[E-Invoicing Tracker] Updated $($old.Substring(0,7)) -> $($new.Substring(0,7)) on $env:COMPUTERNAME"
    Remove-Item $skipFile -ErrorAction SilentlyContinue
    exit 0
}
Roll-Back "the app did not answer after restarting (see data\logs\server.log)"
if (Restart-App) { Log "app back up on $($old.Substring(0,7))" } else { Log "APP IS DOWN: it did not start on the old version either"; Send-DeployAlert "[E-Invoicing Tracker] APP IS DOWN on $env:COMPUTERNAME" }
exit 1
