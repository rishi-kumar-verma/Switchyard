# Shared by setup-permissions.ps1 and undo-permissions.ps1.
# A service's permissions are one line of text (SDDL): a list of entries in brackets.

$PanelServices = @(
  'postgresql-x64-15', 'pgagent-pg15', 'MongoDB',
  'wampapache64', 'wampmysqld64', 'wampmariadb64'
)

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
function Start-Elevated([string]$Script, [string]$Sid) {
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$Script`" -Sid $Sid"
  try {
    Start-Process powershell.exe -Verb RunAs -ArgumentList $arguments -Wait
  } catch {
    Write-Host 'Nothing was changed: the Windows prompt was not approved.' -ForegroundColor Yellow
  }
}
