<#
Start Young Sing: API server + background worker (two processes).

  scripts\start.ps1          # this computer only: http://127.0.0.1:8765
  scripts\start.ps1 -Lan     # also phones/TVs on the same Wi-Fi (prints the LAN address)
Stop with Ctrl+C (the worker is stopped too; unfinished jobs resume next start).
#>
param([switch]$Lan, [int]$Port = 0)
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$vpy = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $vpy)) { Write-Host "ยังไม่ได้ติดตั้ง — รัน scripts\install.ps1 ก่อน" -ForegroundColor Red; exit 1 }
$env:PYTHONPATH = Join-Path $Root "backend"
$env:PYTHONUTF8 = "1"
if ($Lan) { $env:YS_LAN = "1" } else { Remove-Item Env:YS_LAN -ErrorAction SilentlyContinue }
if ($Port) { $env:YS_PORT = "$Port" }

$worker = Start-Process -FilePath $vpy -ArgumentList "-m", "youngsing.worker" -PassThru -WindowStyle Minimized
Write-Host "Worker started (pid $($worker.Id))"
& $vpy -m youngsing.doctor --banner
try {
  & $vpy -m youngsing.main
} finally {
  if (-not $worker.HasExited) {
    Write-Host "กำลังหยุด worker…"
    Stop-Process -Id $worker.Id -ErrorAction SilentlyContinue
  }
}
