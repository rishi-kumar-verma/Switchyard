# Removes exactly the entry that setup-permissions.ps1 added. Everything else stays as it is.
param([string]$Sid)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\service-permissions.ps1"

if (-not $Sid) { $Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }

if (-not (Test-Administrator)) {
  Write-Host 'Windows will ask for permission once.'
  Start-Elevated $PSCommandPath $Sid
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
