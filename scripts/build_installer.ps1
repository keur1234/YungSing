# Build the Windows installer: dist\YoungSing-Setup-<version>-demo.exe
#   powershell -ExecutionPolicy Bypass -File scripts\build_installer.ps1
# Needs: Inno Setup 6 (winget install JRSoftware.InnoSetup), Node.js, the project's .venv.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$py = Join-Path $root '.venv\Scripts\python.exe'
$iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw 'ไม่พบ Inno Setup 6 — ติดตั้งด้วย: winget install JRSoftware.InnoSetup' }
$version = (& $py -c "import sys; sys.path.insert(0, r'$root\backend'); import youngsing; print(youngsing.__version__)").Trim()

Write-Host "== build หน้าเว็บ (คอม)" -ForegroundColor Yellow
Push-Location (Join-Path $root 'frontend')
try { npx vite build; if ($LASTEXITCODE) { throw 'vite build ล้มเหลว' } } finally { Pop-Location }

Write-Host "== uv (ตัวติดตั้ง Python ฝั่งผู้ใช้)" -ForegroundColor Yellow
$uv = Join-Path $root 'installer\bin\uv.exe'
if (-not (Test-Path $uv)) {
    $tmp = Join-Path $env:TEMP "ys-uv-$(Get-Random)"
    & $py -m pip download uv --only-binary=:all: --platform win_amd64 --no-deps -d $tmp -q
    if ($LASTEXITCODE) { throw 'โหลด uv ไม่สำเร็จ' }
    $whl = Get-ChildItem $tmp -Filter 'uv-*.whl' | Select-Object -First 1
    & $py -I -c "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); n = [x for x in z.namelist() if x.endswith('/uv.exe')][0]; open(sys.argv[2], 'wb').write(z.read(n))" $whl.FullName $uv
    Remove-Item $tmp -Recurse -Force
}

Write-Host "== Inno Setup ($version)" -ForegroundColor Yellow
& $iscc /Qp "/DAppVersion=$version" (Join-Path $root 'installer\youngsing.iss')
if ($LASTEXITCODE) { throw 'Inno Setup ล้มเหลว' }
$out = Join-Path $root "dist\YoungSing-Setup-$version-demo.exe"
'{0}  ({1:N1} MB)' -f $out, ((Get-Item $out).Length / 1MB)
