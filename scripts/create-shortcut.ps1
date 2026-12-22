# Puts a "Switchyard" shortcut on your desktop. Delete the shortcut to undo this.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$path = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Switchyard.lnk'
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
$shortcut.TargetPath = Join-Path $root 'start-switchyard.cmd'
$shortcut.WorkingDirectory = $root
$shortcut.Description = 'Start and stop development tools'
$shortcut.WindowStyle = 7 # minimised
$shortcut.Save()
Write-Host "Created $path"
