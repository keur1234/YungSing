<#
  scripts\backup.ps1                 # database + metadata + lyrics + covers  -> data\backups\*.zip
  scripts\backup.ps1 -Media          # full backup including audio files (large)
  scripts\backup.ps1 -Restore file.zip
#>
param([switch]$Media, [string]$Restore)
$Root = Split-Path -Parent $PSScriptRoot
$vpy = Join-Path $Root ".venv\Scripts\python.exe"
$env:PYTHONPATH = Join-Path $Root "backend"
$env:PYTHONUTF8 = "1"
Set-Location $Root
if ($Restore) { & $vpy -m youngsing.backup restore $Restore }
elseif ($Media) { & $vpy -m youngsing.backup create --media }
else { & $vpy -m youngsing.backup create }
