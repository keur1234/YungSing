<#
Young Sing — first-time setup, run by the Windows installer (Setup.exe) after copying files.
Installs a private Python 3.11 + the AI libraries into the app folder (nothing system-wide),
finds or installs FFmpeg, and optionally pre-downloads the AI models.

  setup.ps1 -App <folder> [-Cpu] [-Models] [-YouTube] [-NoPause]
Re-running is safe: finished steps are skipped. Log: <App>\data\logs\setup.log
#>
param([Parameter(Mandatory = $true)][string]$App, [switch]$Cpu, [switch]$Models, [switch]$YouTube, [switch]$NoPause)
$ErrorActionPreference = 'Stop'
$Host.UI.RawUI.WindowTitle = 'Young Sing — กำลังติดตั้งส่วนประกอบ'
New-Item -ItemType Directory -Force (Join-Path $App 'data\logs') | Out-Null
Start-Transcript -Path (Join-Path $App 'data\logs\setup.log') -Append | Out-Null

$uv = Join-Path $App 'installer\bin\uv.exe'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $App 'python'   # Python lives inside the app folder
$env:UV_CACHE_DIR = Join-Path $App 'data\.uv-cache'
$env:UV_LINK_MODE = 'copy'
$venv = Join-Path $App '.venv'
$py = Join-Path $venv 'Scripts\python.exe'

function Step($m) { Write-Host "`n==> $m" -ForegroundColor Yellow }
function Check($what) { if ($LASTEXITCODE) { throw "$what ไม่สำเร็จ (รหัส $LASTEXITCODE)" } }

try {
    Step 'ติดตั้ง Python 3.11 (เฉพาะในโฟลเดอร์โปรแกรม)'
    # --no-bin/--no-registry: nothing outside the app folder (no PATH or registry entries)
    & $uv python install 3.11 --no-bin --no-registry
    # uv also makes a "cpython-3.11" junction to the exact version; some PCs refuse to follow such
    # links (os error 448), so remove it and build the venv from the real interpreter folder
    Get-ChildItem $env:UV_PYTHON_INSTALL_DIR -Directory |
        Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } |
        ForEach-Object { [IO.Directory]::Delete($_.FullName) }
    $base = Get-ChildItem $env:UV_PYTHON_INSTALL_DIR -Directory -Filter 'cpython-3.11.*' |
        Where-Object { Test-Path (Join-Path $_.FullName 'python.exe') } |
        Sort-Object Name -Descending | Select-Object -First 1
    if (-not $base) { throw 'ติดตั้ง Python ไม่สำเร็จ' }
    $cfgFile = Join-Path $venv 'pyvenv.cfg'
    if ((Test-Path $cfgFile) -and -not (Select-String -Path $cfgFile -SimpleMatch -Quiet $base.FullName)) {
        Remove-Item $venv -Recurse -Force  # made by an older setup against the junction
    }
    if (-not (Test-Path $py)) { & (Join-Path $base.FullName 'python.exe') -m venv $venv; Check 'สร้าง virtualenv' }

    $gpu = $false
    if (-not $Cpu) { try { nvidia-smi -L | Out-Null; $gpu = ($LASTEXITCODE -eq 0) } catch {} }
    $index = if ($gpu) { 'https://download.pytorch.org/whl/cu126' } else { 'https://download.pytorch.org/whl/cpu' }
    Step ("ติดตั้ง PyTorch สำหรับ " + $(if ($gpu) { 'การ์ดจอ NVIDIA (~2.5 GB)' } else { 'CPU (~200 MB)' }))
    & $uv pip install --python $py torch==2.8.0 torchaudio==2.8.0 --index-url $index; Check 'ติดตั้ง PyTorch'

    Step 'ติดตั้งไลบรารีของ Young Sing'
    & $uv pip install --python $py -r (Join-Path $App 'installer\requirements-lock.txt'); Check 'ติดตั้งไลบรารี'
    if ($YouTube) { & $uv pip install --python $py yt-dlp; Check 'ติดตั้ง yt-dlp' }

    Step 'ตรวจ FFmpeg'
    $ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
    $wingetFf = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages') -Filter 'Gyan.FFmpeg*' -Directory -ErrorAction SilentlyContinue
    if (-not $ff -and -not $wingetFf) {
        Write-Host 'ติดตั้ง FFmpeg (gyan.dev full build) ผ่าน winget'
        winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements --silent
        if ($LASTEXITCODE) { Write-Host 'ติดตั้ง FFmpeg อัตโนมัติไม่สำเร็จ — ติดตั้งเองภายหลังด้วย: winget install Gyan.FFmpeg' -ForegroundColor Red }
    } else { Write-Host 'พบ FFmpeg แล้ว' }

    $cfg = Join-Path $App 'config.toml'
    if (-not (Test-Path $cfg)) { Copy-Item (Join-Path $App 'config.example.toml') $cfg }

    $env:PYTHONPATH = Join-Path $App 'backend'
    $env:PYTHONUTF8 = '1'
    if ($Models) {
        Step 'ดาวน์โหลดโมเดล AI (แยกเสียง + ถอดเนื้อร้อง ~2 GB)'
        & $py -m youngsing.doctor --download
        if ($LASTEXITCODE) { Write-Host 'โหลดโมเดลไม่ครบ — โปรแกรมจะโหลดต่อเองตอนใช้งานครั้งแรก' -ForegroundColor Red }
    }
    Step 'ตรวจระบบ'
    & $py -m youngsing.doctor 2>&1 | ForEach-Object { Write-Host $_ }  # Write-Host: also lands in the log
    if ($LASTEXITCODE) { throw 'ตรวจระบบพบส่วนที่ยังไม่พร้อม (ดูรายการ [!!] ด้านบน)' }
    Set-Content (Join-Path $App 'data\.setup-ok') (Get-Date -Format o)
    Write-Host "`nติดตั้งเสร็จแล้ว — เปิด Young Sing จากไอคอนบนเดสก์ท็อปหรือเมนู Start" -ForegroundColor Green
    Start-Sleep 3
    exit 0
} catch {
    Write-Host "`nติดตั้งไม่สำเร็จ: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วเปิด “ติดตั้งส่วนประกอบใหม่” จากเมนู Start (ขั้นที่เสร็จแล้วจะข้ามให้)'
    Write-Host "บันทึกอยู่ที่ $App\data\logs\setup.log"
    if (-not $NoPause) { Read-Host 'กด Enter เพื่อปิด' }
    exit 1
} finally {
    Stop-Transcript | Out-Null
}
