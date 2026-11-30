param(
  [switch]$Uninstall,
  [switch]$RunNow
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ScriptPath = Join-Path $RepoRoot "scripts\autoDailyEod.ps1"
$TaskName = "DrabyashreeNepse-DailyEodSync"

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed scheduled task '$TaskName'." -ForegroundColor Yellow
  exit 0
}

$psExe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$argStr = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ScriptPath`""

$action = New-ScheduledTaskAction -Execute $psExe -Argument $argStr -WorkingDirectory $RepoRoot
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

# Run Mon-Fri at 16:00 & 16:35 NPT (plus current-user logon catch-up)
$trigger1 = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At "16:00"
$trigger2 = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At "16:35"
$trigger3 = New-ScheduledTaskTrigger -AtLogOn -User $currentUser

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 20)

$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

try {
  Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger @($trigger1, $trigger2, $trigger3) `
    -Settings $settings `
    -Principal $principal `
    -Description "Automated daily NEPSE EOD sync, R2 ledger snapshot upload, Git data push, and live CDN verification for Drabyashree NEPSE." `
    -Force | Out-Null
} catch {
  # Some Windows policies restrict AtLogOn task triggers without elevation; fall back to scheduled Mon-Fri triggers
  Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger @($trigger1, $trigger2) `
    -Settings $settings `
    -Principal $principal `
    -Description "Automated daily NEPSE EOD sync, R2 ledger snapshot upload, Git data push, and live CDN verification for Drabyashree NEPSE." `
    -Force | Out-Null
}

Write-Host "Registered Windows Scheduled Task '$TaskName' for $currentUser" -ForegroundColor Green
Write-Host "  Triggers: Mon-Fri 16:00 & 16:35 NPT (StartWhenAvailable enabled)" -ForegroundColor Cyan

if ($RunNow) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "Triggered '$TaskName' now." -ForegroundColor Green
}

Get-ScheduledTask -TaskName $TaskName | Select-Object TaskName, State | Format-Table -AutoSize
