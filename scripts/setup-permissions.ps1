# Lets your own account start and stop the services the panel found without an admin prompt each time.
# It adds one entry to each service's permissions and changes nothing else.
#   -Preview   shows what would change. Changes nothing and needs no admin rights.
param([string]$Sid, [string]$Services, [switch]$Preview)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\service-permissions.ps1"

# An error is shown and waits for a key, so the window does not close on it.
try {
  if (-not $Sid) { $Sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
  Get-ControlEntry $Sid | Out-Null # stops here if it is not a user account
  $list = if ($Services) { Confirm-ServiceNames ($Services -split '\|') } else { Get-PanelServices }
  if (-not $list) { Write-Host 'No services to set up on this PC.'; return }

  if (-not $Preview -and -not (Test-Administrator)) {
    Write-Host "Services: $($list -join ', ')"
    Write-Host 'Windows will ask for permission once.'
    Start-Elevated $PSCommandPath $Sid $list
    $entry = Get-ControlEntry $Sid
    $missing = @($list | Where-Object { $now = Get-ServicePermission $_; $now -and -not $now.Contains($entry) })
    if ($missing) { Write-Host "Not set up yet: $($missing -join ', '). Run this again and choose Yes when Windows asks." -ForegroundColor Yellow }
    else { Write-Host 'Checked: the panel can now start and stop these services.' -ForegroundColor Green }
    Read-Host 'Press Enter to close'
    return
  }

  $plan = foreach ($service in $list) {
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

  # Kept for reference and manual recovery. What was saved first is never overwritten.
  $backup = Join-Path $PSScriptRoot '..\data\service-permissions-backup.json'
  $saved = [ordered]@{}
  if (Test-Path $backup) {
    foreach ($entry in (Get-Content -Raw $backup | ConvertFrom-Json).PSObject.Properties) { $saved[$entry.Name] = $entry.Value }
  }
  foreach ($item in $plan) { if ($item.Before -and -not $saved.Contains($item.Service)) { $saved[$item.Service] = $item.Before } }
  New-Item -ItemType Directory -Force (Split-Path $backup) | Out-Null
  [IO.File]::WriteAllText($backup, ($saved | ConvertTo-Json))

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
} catch {
  Write-Host "Stopped early: $($_.Exception.Message)" -ForegroundColor Red
  if ([Environment]::UserInteractive -and -not [Environment]::GetCommandLineArgs().Contains('-NonInteractive')) { Read-Host 'Press Enter to close' }
  exit 1
}
