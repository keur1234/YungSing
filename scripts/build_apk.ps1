# Build the Young Sing Android app (user mode) with the current published library inside.
#   powershell -ExecutionPolicy Bypass -File scripts\build_apk.ps1            # export songs + build
#   powershell -ExecutionPolicy Bypass -File scripts\build_apk.ps1 -SkipExport  # reuse mobile\offline
# Output: dist\YoungSing-<date>.apk (debug-signed, for sideloading)
param([switch]$SkipExport)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$mobile = Join-Path $root 'mobile'

if (-not $env:JAVA_HOME) {
    $jdk = Get-ChildItem 'C:\Program Files\Microsoft' -Filter 'jdk-21*' -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $jdk) { throw 'ไม่พบ JDK 21 — ติดตั้งด้วย: winget install Microsoft.OpenJDK.21' }
    $env:JAVA_HOME = $jdk.FullName
}
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = 'F:\Android\sdk' }
if (-not (Test-Path "$env:ANDROID_HOME\platforms")) { throw "ไม่พบ Android SDK ที่ $env:ANDROID_HOME (ตั้งค่า ANDROID_HOME)" }
$env:Path = "$env:JAVA_HOME\bin;$env:Path"

if (-not $SkipExport) {
    Write-Host '== ส่งออกเพลงที่เผยแพร่แล้ว' -ForegroundColor Yellow
    $env:PYTHONIOENCODING = 'utf-8'
    & (Join-Path $root '.venv\Scripts\python.exe') (Join-Path $root 'scripts\export_mobile_bundle.py')
    if ($LASTEXITCODE) { throw 'ส่งออกเพลงไม่สำเร็จ' }
}

Write-Host '== build หน้าแอป (โหมดมือถือ)' -ForegroundColor Yellow
Push-Location (Join-Path $root 'frontend')
try {
    npx vite build --mode mobile --outDir ..\mobile\www --emptyOutDir
    if ($LASTEXITCODE) { throw 'vite build ล้มเหลว' }
} finally { Pop-Location }
Copy-Item (Join-Path $mobile 'offline') (Join-Path $mobile 'www\offline') -Recurse -Force

Write-Host '== Capacitor sync + Gradle' -ForegroundColor Yellow
Push-Location $mobile
try {
    if (-not (Test-Path 'node_modules')) { npm install }
    npx cap sync android
    if ($LASTEXITCODE) { throw 'cap sync ล้มเหลว' }
    Set-Content 'android\local.properties' ("sdk.dir=" + ($env:ANDROID_HOME -replace '\\', '\\')) -Encoding ascii
    Push-Location android
    try {
        .\gradlew.bat assembleDebug --no-daemon -q
        if ($LASTEXITCODE) { throw 'Gradle build ล้มเหลว' }
    } finally { Pop-Location }
} finally { Pop-Location }

$apk = Join-Path $mobile 'android\app\build\outputs\apk\debug\app-debug.apk'
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$out = Join-Path $dist ("YoungSing-{0}.apk" -f (Get-Date -Format 'yyyyMMdd'))
Copy-Item $apk $out -Force
'{0}  ({1:N1} MB)' -f $out, ((Get-Item $out).Length / 1MB)
