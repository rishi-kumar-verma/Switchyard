# Removes exactly the entry that setup-permissions.ps1 added. Everything else stays as it is.
param([string]$Sid)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\service-permissions.ps1"

# An error is shown and waits for a key, so the window does not close on it.
try {
  if (-not $Sid) { $Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
  Get-ControlEntry $Sid | Out-Null # stops here if it is not a user account

  if (-not (Test-Administrator)) {
    Write-Host 'Windows will ask for permission once.'
    Start-Elevated $PSCommandPath $Sid
    Read-Host 'Press Enter to close'
    return
  }

  foreach ($service in $PanelServices) {
    $before = Get-ServicePermission $service
    if (-not $before) { Write-Host "${service}: not installed, skipped"; continue }
    $after = Remove-ControlEntry $before $Sid
    if ($after -eq $before) { Write-Host "${service}: nothing to undo"; continue }
    if (Set-ServicePermission $service $after) { Write-Host "${service}: permission removed" -ForegroundColor Green }
    else { Write-Host "${service}: could not be changed" -ForegroundColor Red }
  }
  Read-Host 'Press Enter to close'
} catch {
  Write-Host "Stopped early: $($_.Exception.Message)" -ForegroundColor Red
  if ([Environment]::UserInteractive -and -not [Environment]::GetCommandLineArgs().Contains('-NonInteractive')) { Read-Host 'Press Enter to close' }
  exit 1
}
