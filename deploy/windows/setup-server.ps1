# Set up the E-Invoicing Tracker on the Windows server (same scheme as fxlog).
# Run in PowerShell as Administrator from the project folder:
#     powershell -ExecutionPolicy Bypass -File deploy\windows\setup-server.ps1 -Hostname tracker.cred-desk.com
# Safe to run again (after changing these scripts, for example): it never overwrites .env or the database.
param(
    [string]$Hostname = "tracker.cred-desk.com",   # public address through the Cloudflare Tunnel
    [int]$Port = 8765                                # local port the tunnel forwards to (fxlog uses 8000)
)
$ErrorActionPreference = "Stop"
# ZKBioTime (and some other programs) set PYTHONHOME / PYTHONPATH system-wide, which makes every
# python.exe load their library and crash. Keep them away from the tracker (start-server.cmd does the same).
$env:PYTHONHOME = ""; $env:PYTHONPATH = ""
$principalCheck = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principalCheck.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Run this in PowerShell opened with 'Run as administrator'." }
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
Set-Location $root
Write-Host "E-Invoicing Tracker setup in $root"

# 1. Python environment (Python 3.10+ installed for all users: the server runs as SYSTEM)
if (-not (Test-Path ".venv\Scripts\python.exe")) {
    $ErrorActionPreference = "Continue"
    $made = $false
    foreach ($cand in @(@("py", "-3"), @("python"))) {
        if (-not (Get-Command $cand[0] -ErrorAction SilentlyContinue)) { continue }
        $extra = @(); if ($cand.Length -gt 1) { $extra = @($cand[1..($cand.Length - 1)]) }
        & $cand[0] @extra -c "import sys; assert sys.version_info >= (3, 10)" 2>$null
        if ($LASTEXITCODE -eq 0) { & $cand[0] @extra -m venv .venv; $made = ($LASTEXITCODE -eq 0); break }
    }
    $ErrorActionPreference = "Stop"
    if (-not $made) { throw "Python 3.10+ not found. Install it from python.org with 'Install for all users' and 'Add python.exe to PATH' ticked, then run this again." }
}
$base = & .venv\Scripts\python.exe -c "import sys; print(sys.base_prefix)"
if ($base -like "C:\Users\*") {
    Write-Warning "Python is installed under a user profile ($base). The tracker runs as SYSTEM and may not be able to use it. Reinstall Python with 'Install for all users', delete .venv and run this again."
}
Write-Host "Python: $base"
& .venv\Scripts\python.exe -m pip install --quiet --upgrade pip
& .venv\Scripts\python.exe -m pip install --quiet -r requirements-test.txt
if ($LASTEXITCODE -ne 0) { throw "Installing the Python packages failed." }

# 2. Settings: .env holds the secret and is never committed
New-Item -ItemType Directory -Force -Path data\logs, data\backups\hourly, data\backups\daily | Out-Null
if (-not (Test-Path ".env")) {
    $secret = & .venv\Scripts\python.exe -c "import secrets; print(secrets.token_urlsafe(48))"
    @(
        "# E-Invoicing Tracker server settings. Keep this file private; it is git-ignored.",
        "SECRET_KEY=$secret",
        "TRACKER_HTTPS=1",
        "# Tally's XML port as seen from this server (TallyPrime: F1 > Settings > Connectivity, port 9000)",
        "TALLY_URL=http://localhost:9000"
    ) | Set-Content -Encoding ascii .env
    Write-Host "Created .env (new SECRET_KEY; Tally at http://localhost:9000, change TALLY_URL there if Tally is on another PC)."
}

# 3. Lock data\ and .env to Administrators, SYSTEM and this account
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$ErrorActionPreference = "Continue"
& takeown /f data /r /a /d y *> $null
& icacls data /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*${me}:(OI)(CI)F" /Q
if ($LASTEXITCODE -ne 0) { throw "Could not set permissions on data\" }
& icacls "data\*" /reset /T /C /Q *> $null
& icacls .env /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" "*${me}:F" /Q
$ErrorActionPreference = "Stop"

# 4. Git for auto-update (the repository is public, so no key is needed to pull)
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "Git not found. Install Git for Windows (git-scm.com), then run this again." }
$rootSlash = $root -replace "\\", "/"
if (-not (& git config --system --get-all safe.directory | Where-Object { $_ -eq $rootSlash })) {
    & git config --system --add safe.directory $rootSlash     # the update task runs git as SYSTEM
}

# 5. Scheduled tasks (all as SYSTEM): the server at boot, auto-update every 5 minutes, backups
$Task = "E-Invoicing Tracker"
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $Task -Force -Principal $principal -Settings $settings `
    -Trigger (New-ScheduledTaskTrigger -AtStartup) `
    -Action (New-ScheduledTaskAction -Execute "$root\deploy\windows\start-server.cmd" -Argument "$Port" -WorkingDirectory $root) | Out-Null
$short = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
$every = { param($minutes) New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes $minutes) }
Register-ScheduledTask -TaskName "$Task backup (hourly)" -Force -Principal $principal -Settings $short -Trigger (& $every 60) `
    -Action (New-ScheduledTaskAction -Execute "$root\deploy\windows\backup.cmd" -Argument "hourly 48" -WorkingDirectory $root) | Out-Null
Register-ScheduledTask -TaskName "$Task backup (daily)" -Force -Principal $principal -Settings $short -Trigger (New-ScheduledTaskTrigger -Daily -At 2am) `
    -Action (New-ScheduledTaskAction -Execute "$root\deploy\windows\backup.cmd" -Argument "daily 90" -WorkingDirectory $root) | Out-Null
Register-ScheduledTask -TaskName "$Task update" -Force -Principal $principal -Settings $short -Trigger (& $every 5) `
    -Action (New-ScheduledTaskAction -Execute "powershell.exe" -WorkingDirectory $root `
        -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$root\deploy\windows\update-server.ps1`" -Port $Port") | Out-Null

# 6. (Re)start and wait for it
& "$PSScriptRoot\stop-server.ps1"
Start-ScheduledTask -TaskName $Task
Write-Host "Waiting for the tracker to answer (up to 90 s)..."
$h = $null
for ($i = 0; $i -lt 18 -and -not $h; $i++) {
    Start-Sleep -Seconds 5
    try { $h = Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 5 } catch { }
}
if ($h) {
    Write-Host "Tracker is up: $($h | ConvertTo-Json -Compress)"
    $first = Select-String -Path data\logs\server.log -Pattern "Created first login" -SimpleMatch -ErrorAction SilentlyContinue | Select-Object -Last 1
    if ($first) { Write-Host ""; Write-Host $first.Line.Trim() -ForegroundColor Yellow; Write-Host "(only shown once, when the database is new)" }
} else {
    Write-Warning "The tracker did not answer after 90 s. Last lines of data\logs\server.log:"
    if (Test-Path data\logs\server.log) { Get-Content data\logs\server.log -Tail 40 }
    Get-ScheduledTask -TaskName $Task | Get-ScheduledTaskInfo | Format-List LastRunTime, LastTaskResult
}

# 7. Publish through the server's existing Cloudflare Tunnel
Write-Host ""
Write-Host "Cloudflare Tunnel:"
& "$PSScriptRoot\add-tunnel-route.ps1" -Hostname $Hostname -Port $Port
