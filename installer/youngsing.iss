; Young Sing — Windows installer (Inno Setup 6). Build: scripts\build_installer.ps1
; Per-user install, no admin needed. Copies the app, then installer\setup.ps1 installs a private
; Python + AI libraries into the app folder (needs internet), FFmpeg (winget) and optionally models.

#ifndef AppVersion
  #define AppVersion "0.9.0"
#endif

[Setup]
AppId={{0C7776AC-C82D-4A2C-BCD9-C70DB9102208}
AppName=Young Sing
AppVersion={#AppVersion}
AppVerName=Young Sing {#AppVersion} Demo
AppPublisher=Young Sing
DefaultDirName={localappdata}\Programs\YoungSing
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=YoungSing-Setup-{#AppVersion}-demo
SetupIconFile=youngsing.ico
UninstallDisplayIcon={app}\installer\youngsing.ico
WizardStyle=modern
WizardImageFile=wizard-side.bmp
WizardSmallImageFile=wizard-small.bmp
InfoBeforeFile=info-before.txt
Compression=lzma2/ultra64
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
CloseApplications=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "สร้างไอคอน Young Sing บนเดสก์ท็อป"
Name: "models"; Description: "ดาวน์โหลดโมเดล AI ตอนติดตั้งเลย (~2 GB — ถ้าไม่เลือกจะโหลดตอนนำเข้าเพลงครั้งแรก)"
Name: "cpu"; Description: "ใช้ CPU เท่านั้น (เลือกเมื่อเครื่องไม่มีการ์ดจอ NVIDIA — ปกติระบบตรวจให้เอง)"; Flags: unchecked
Name: "youtube"; Description: "รองรับนำเข้าลิงก์ YouTube (ติดตั้ง yt-dlp)"; Flags: unchecked
Name: "lan"; Description: "ให้มือถือ/ทีวีในบ้านเข้าใช้ได้ (เปิดไฟร์วอลล์เครือข่ายส่วนตัว — จะขอสิทธิ์ผู้ดูแล)"; Flags: unchecked

[Files]
Source: "..\backend\*"; DestDir: "{app}\backend"; Excludes: "__pycache__,*.pyc"; Flags: recursesubdirs ignoreversion
Source: "..\frontend\dist\*"; DestDir: "{app}\frontend\dist"; Flags: recursesubdirs ignoreversion
Source: "..\scripts\start.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\scripts\backup.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\config.example.toml"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "setup.ps1"; DestDir: "{app}\installer"; Flags: ignoreversion
Source: "requirements-lock.txt"; DestDir: "{app}\installer"; Flags: ignoreversion
Source: "bin\uv.exe"; DestDir: "{app}\installer\bin"; Flags: ignoreversion
Source: "youngsing.ico"; DestDir: "{app}\installer"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Young Sing"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\start.ps1"" -Open"; WorkingDir: "{app}"; IconFilename: "{app}\installer\youngsing.ico"; Comment: "เปิด Young Sing"
Name: "{autoprograms}\Young Sing (มือถือ ทีวีในบ้านเข้าได้)"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\start.ps1"" -Open -Lan"; WorkingDir: "{app}"; IconFilename: "{app}\installer\youngsing.ico"
Name: "{autoprograms}\Young Sing - ติดตั้งส่วนประกอบใหม่"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\installer\setup.ps1"" -App ""{app}"""; WorkingDir: "{app}"; IconFilename: "{app}\installer\youngsing.ico"
Name: "{autodesktop}\Young Sing"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\start.ps1"" -Open"; WorkingDir: "{app}"; IconFilename: "{app}\installer\youngsing.ico"; Tasks: desktopicon

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\installer\setup.ps1"" {code:SetupArgs}"; StatusMsg: "กำลังติดตั้ง Python และไลบรารี AI (ต้องต่ออินเทอร์เน็ต ใช้เวลาประมาณ 5–20 นาที)…"; Flags: waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -Command ""if (-not (Get-NetFirewallRule -DisplayName 'Young Sing (LAN)' -ErrorAction SilentlyContinue)) {{ New-NetFirewallRule -DisplayName 'Young Sing (LAN)' -Direction Inbound -Protocol TCP -LocalPort 8765,8443 -Action Allow -Profile Private }"""; Verb: "runas"; Flags: shellexec runhidden waituntilterminated; Tasks: lan
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\start.ps1"" -Open"; WorkingDir: "{app}"; Description: "เปิด Young Sing ตอนนี้"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\.venv"
Type: filesandordirs; Name: "{app}\python"
Type: filesandordirs; Name: "{app}\backend"
Type: filesandordirs; Name: "{app}\data\.uv-cache"

[Code]
function SetupArgs(Param: String): String;
begin
  Result := '-App "' + ExpandConstant('{app}') + '"';
  if WizardIsTaskSelected('cpu') then Result := Result + ' -Cpu';
  if WizardIsTaskSelected('models') then Result := Result + ' -Models';
  if WizardIsTaskSelected('youtube') then Result := Result + ' -YouTube';
  if WizardSilent then Result := Result + ' -NoPause';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Code: Integer;
begin
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{app}\data')) then
    if MsgBox('ลบเพลง คลังเพลง เสียงที่อัด และโมเดล AI ที่เก็บไว้ด้วยหรือไม่?' + #13#10 +
              '(เลือก No เพื่อเก็บไว้ใช้ต่อเมื่อติดตั้งใหม่)', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
    begin
      // imported originals are stored read-only (protection against accidental edits)
      Exec(ExpandConstant('{cmd}'), '/c attrib -R "' + ExpandConstant('{app}') + '\*" /S /D', '', SW_HIDE, ewWaitUntilTerminated, Code);
      DelTree(ExpandConstant('{app}'), True, True, True);
    end;
end;
