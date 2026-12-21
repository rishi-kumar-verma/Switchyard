# Lets your own account start and stop six services without an admin prompt each time.
# It adds one entry to each service's permissions and changes nothing else.
#   -Preview   shows what would change. Changes nothing and needs no admin rights.
param([string]$Sid, [switch]$Preview)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\service-permissions.ps1"

if (-not $Sid) { $Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }

if (-not $Preview -and -not (Test-Administrator)) {
  Write-Host 'Windows will ask for permission once.'
  Start-Elevated $PSCommandPath $Sid
  return
}

$plan = foreach ($service in $PanelServices) {
  $before = Get-ServicePermission $service
  [pscustomobject]@{
    Service = $service
    Before  = $before
    After   = if ($before) { Add-ControlEntry $before $Sid }
  }
}

if ($Preview) {
  foreach ($item in $plan) {
    if (-not $item.Before) { Write-Host "$($item.Service): not installed, would be skipped" }
    elseif ($item.Before -eq $item.After) { Write-Host "$($item.Service): already set up" }
    else { Write-Host "$($item.Service): would add $(Get-ControlEntry $Sid)" }
  }
  return
}

# Kept for reference and manual recovery. The first backup is never overwritten.
$backup = Join-Path $PSScriptRoot '..\data\service-permissions-backup.json'
if (-not (Test-Path $backup)) {
  New-Item -ItemType Directory -Force (Split-Path $backup) | Out-Null
  $original = [ordered]@{}
  foreach ($item in $plan) { if ($item.Before) { $original[$item.Service] = $item.Before } }
  [IO.File]::WriteAllText($backup, ($original | ConvertTo-Json))
}

$failed = 0
foreach ($item in $plan) {
  if (-not $item.Before) { Write-Host "$($item.Service): not installed, skipped"; continue }
  if ($item.Before -eq $item.After) { Write-Host "$($item.Service): already set up"; continue }
  if (Set-ServicePermission $item.Service $item.After) {
    Write-Host "$($item.Service): done" -ForegroundColor Green
  } else {
    $failed++
    Write-Host "$($item.Service): could not be changed" -ForegroundColor Red
  }
}

Write-Host ''
if ($failed) { Write-Host "$failed service(s) could not be changed. The others are ready." -ForegroundColor Red }
else { Write-Host 'Ready. The Dev panel can now start and stop these services.' -ForegroundColor Green }
Write-Host 'To reverse this, run undo-permissions.cmd.'
Read-Host 'Press Enter to close'
