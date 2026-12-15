# Stops the tracker (for updates or a database restore). Run as Administrator.
# Start it again with:  Start-ScheduledTask -TaskName "E-Invoicing Tracker"
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
if (Get-ScheduledTask -TaskName "E-Invoicing Tracker" -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName "E-Invoicing Tracker" }
Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq "cmd.exe" -and $_.CommandLine -like "*$root\deploy\windows\start-server.cmd*") -or
    ($_.Name -eq "python.exe" -and $_.ExecutablePath -like "$root\.venv\*" -and $_.CommandLine -like "*server.cli serve*")
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Write-Host "E-Invoicing Tracker stopped."
