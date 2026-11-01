<#
Young Sing installer (Windows 10/11, PowerShell 5.1+)

  powershell -ExecutionPolicy Bypass -File scripts\install.ps1            # auto: CUDA if an NVIDIA GPU is found
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Cpu       # force CPU-only PyTorch
  ... -WithYouTube      also install the optional yt-dlp adapter
  ... -DownloadModels   pre-download the default AI models now (otherwise on first use)
#>
param([switch]$Cpu, [switch]$WithYouTube, [switch]$DownloadModels)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Step($m) { Write-Host "`n==> $m" -ForegroundColor Yellow }

Step "ตรวจ Python 3.11"
$py = $null
try { & py -3.11 -c "import sys" 2>$null; if ($LASTEXITCODE -eq 0) { $py = "py -3.11" } } catch {}
if (-not $py) {
  Write-Host "ไม่พบ Python 3.11 — ติดตั้งด้วย: winget install Python.Python.3.11" -ForegroundColor Red
  exit 1
}

Step "ตรวจ FFmpeg"
$ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
$ffLink = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\ffmpeg.exe"
if (-not $ff -and -not (Test-Path $ffLink)) {
  Write-Host "ติดตั้ง FFmpeg (gyan.dev full build: มี rubberband + libass) ผ่าน winget"
  winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
}

Step "ตรวจ Node.js (สำหรับ build หน้าเว็บ)"
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Host "ไม่พบ Node.js — ติดตั้งด้วย: winget install OpenJS.NodeJS.LTS แล้วรันสคริปต์นี้ใหม่" -ForegroundColor Red
  exit 1
}

Step "สร้าง virtualenv (.venv)"
if (-not (Test-Path .venv\Scripts\python.exe)) { Invoke-Expression "$py -m venv .venv" }
$vpy = Join-Path $Root ".venv\Scripts\python.exe"
& $vpy -m pip install --upgrade pip wheel

$gpu = $false
if (-not $Cpu) { try { nvidia-smi -L | Out-Null; if ($LASTEXITCODE -eq 0) { $gpu = $true } } catch {} }
if ($gpu) {
  Step "ติดตั้ง PyTorch (CUDA 12.6) สำหรับ NVIDIA GPU (~2.5 GB)"
  & $vpy -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cu126
} else {
  Step "ติดตั้ง PyTorch (CPU)"
  & $vpy -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cpu
}

Step "ติดตั้ง backend dependencies"
& $vpy -m pip install -r backend\requirements.txt
if ($WithYouTube) { & $vpy -m pip install -r backend\requirements-youtube.txt }

Step "Build หน้าเว็บ"
Push-Location frontend
npm ci
npm run build
Pop-Location

if (-not (Test-Path config.toml)) { Copy-Item config.example.toml config.toml }

Step "ตรวจระบบ"
$env:PYTHONPATH = Join-Path $Root "backend"
& $vpy -m youngsing.doctor

if ($DownloadModels) {
  Step "ดาวน์โหลดโมเดล AI"
  & $vpy -m youngsing.doctor --download
}
Write-Host "`nติดตั้งเสร็จ — เริ่มโปรแกรมด้วย: scripts\start.ps1  (หรือ scripts\start.ps1 -Lan เพื่อให้มือถือ/ทีวีเข้าได้)" -ForegroundColor Green
