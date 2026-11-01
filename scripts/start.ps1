<#
Start Young Sing: API server + background worker (two processes).

  scripts\start.ps1          # this computer only: http://127.0.0.1:8765
  scripts\start.ps1 -Lan     # also phones/TVs on the same Wi-Fi (prints the LAN address)
  scripts\start.ps1 -Open    # open the browser once the server answers (desktop shortcut)
Stop with Ctrl+C (the worker is stopped too; unfinished jobs resume next start).
#>
param([switch]$Lan, [switch]$Open, [int]$Port = 0)
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$vpy = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $vpy)) {
  Write-Host "ยังไม่ได้ติดตั้งส่วนประกอบ — รัน scripts\install.ps1 (หรือเมนู Start → ติดตั้งส่วนประกอบใหม่)" -ForegroundColor Red
  Read-Host "กด Enter เพื่อปิด"
  exit 1
}
$Host.UI.RawUI.WindowTitle = "Young Sing — ปิดหน้าต่างนี้เพื่อปิดโปรแกรม"
$env:PYTHONPATH = Join-Path $Root "backend"
$env:PYTHONUTF8 = "1"
if ($Lan) { $env:YS_LAN = "1" } else { Remove-Item Env:YS_LAN -ErrorAction SilentlyContinue }
if ($Port) { $env:YS_PORT = "$Port" }

$worker = Start-Process -FilePath $vpy -ArgumentList "-m", "youngsing.worker" -PassThru -WindowStyle Minimized
if ($Open) {
  # open the app in the default browser as soon as the server answers
  $url = "http://127.0.0.1:$(if ($Port) { $Port } else { 8765 })"
  Start-Process powershell -WindowStyle Hidden -ArgumentList "-NoProfile", "-Command",
    "for (`$i = 0; `$i -lt 90; `$i++) { try { Invoke-WebRequest '$url/api/me' -UseBasicParsing -TimeoutSec 1 | Out-Null; Start-Process '$url'; break } catch { Start-Sleep 1 } }"
}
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
