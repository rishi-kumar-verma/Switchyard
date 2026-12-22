# Shared by setup-permissions.ps1 and undo-permissions.ps1.
# A service's permissions are one line of text (SDDL): a list of entries in brackets.

# The services the panel controls on this PC, as it finds them itself.
function Get-PanelServices {
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js was not found. Install Node.js 22 or newer, then try again.' }
  $names = @(& $node.Source (Join-Path $PSScriptRoot 'list-services.js'))
  if ($LASTEXITCODE -ne 0) { throw 'The panel could not list its services.' }
  Confirm-ServiceNames $names
}

# Only plain names go into a command that runs as administrator.
function Confirm-ServiceNames([string[]]$Names) {
  foreach ($name in $Names) { if ($name -notmatch '^[\w.$ -]{1,256}$') { throw "Not a service name: $name" } }
  $Names
}

# RP = may start, WP = may stop. Nothing else is granted.
function Get-ControlEntry([string]$Sid) {
  if ($Sid -notmatch '^S-1-(5-21|12-1)(-\d+)+$') { throw "Not a user account id: $Sid" }
  "(A;;RPWP;;;$Sid)"
}

function Split-Permission([string]$Text) {
  if ($Text -notmatch '^(D:[A-Z]*(?:\([^()]*\))+)(S:.*)?$') { throw "Unexpected permission text: $Text" }
  @{ Access = $Matches[1]; Audit = [string]$Matches[2] }
}

function Add-ControlEntry([string]$Text, [string]$Sid) {
  $entry = Get-ControlEntry $Sid
  $parts = Split-Permission $Text
  if ($parts.Access.Contains($entry)) { return $Text }
  $parts.Access + $entry + $parts.Audit
}

function Remove-ControlEntry([string]$Text, [string]$Sid) {
  $entry = Get-ControlEntry $Sid
  $parts = Split-Permission $Text
  $parts.Access.Replace($entry, '') + $parts.Audit
}

# Current permission text of a service, or $null if it is not installed.
function Get-ServicePermission([string]$Service) {
  $output = & "$env:SystemRoot\System32\sc.exe" sdshow $Service
  if ($LASTEXITCODE -ne 0) { return $null }
  ($output | Where-Object { $_ -match '^D:' } | Select-Object -First 1)
}

# Writes the text, reads it back, and says whether it took effect.
function Set-ServicePermission([string]$Service, [string]$Text) {
  & "$env:SystemRoot\System32\sc.exe" sdset $Service $Text | Out-Null
  if ($LASTEXITCODE -ne 0) { return $false }
  (Get-ServicePermission $Service) -eq $Text
}

function Test-Administrator {
  $me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Runs a script again as administrator, for the account that asked. Shows one Windows prompt.
function Start-Elevated([string]$Script, [string]$Sid, [string[]]$Services) {
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$Script`" -Sid $Sid -Services `"$($Services -join '|')`""
  try {
    Start-Process powershell.exe -Verb RunAs -ArgumentList $arguments -Wait
  } catch {
    Write-Host 'Nothing was changed: the Windows prompt was not approved.' -ForegroundColor Yellow
  }
}
