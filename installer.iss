; Inno Setup 6 installer for the E-Invoicing Tracker (modelled on AMail's installer.iss).
; Build: build_exe.bat, then build_installer.bat (it passes /DAppVersion from launcher\version.py).

#define AppName    "E-Invoicing Tracker"
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#define AppExe     "EInvoicingTracker.exe"
#define SourceDir  "dist\EInvoicingTracker"

[Setup]
AppId=EInvoicingTracker
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=E-Invoicing Tracker
AppPublisherURL=
AppSupportURL=
AppUpdatesURL=

DefaultDirName={autopf}\EInvoicingTracker
DefaultGroupName={#AppName}
AllowNoIcons=yes

OutputDir=installer_output
OutputBaseFilename=EInvoicingTracker-Setup-{#AppVersion}
#ifexist "assets\tracker.ico"
SetupIconFile=assets\tracker.ico
#endif

Compression=lzma2/ultra64
SolidCompression=yes
LZMAUseSeparateProcess=yes

; Program Files needs admin. The tracker's data is not in the install folder:
; it is in the browser (for http://127.0.0.1:8765) and in %APPDATA%\EInvoicingTracker.
PrivilegesRequired=admin
CloseApplications=yes
CloseApplicationsFilter=*{#AppExe}
RestartApplications=yes

WizardStyle=modern
DisableProgramGroupPage=yes

UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\{#AppExe}
CreateUninstallRegKey=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Shortcuts:"
Name: "startup"; Description: "Start the tracker when Windows starts"; GroupDescription: "Shortcuts:"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; Remove files from an older version that are no longer part of the app
Type: filesandordirs; Name: "{app}\_internal\app"

[Icons]
Name: "{group}\{#AppName}";            Filename: "{app}\{#AppExe}"
Name: "{group}\Stop {#AppName}";       Filename: "{app}\{#AppExe}"; Parameters: "--stop"
Name: "{group}\Uninstall {#AppName}";  Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}";      Filename: "{app}\{#AppExe}"; Tasks: desktopicon
Name: "{commonstartup}\{#AppName}";    Filename: "{app}\{#AppExe}"; Tasks: startup

[Run]
Filename: "{app}\{#AppExe}"; Description: "Open the {#AppName}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\{#AppExe}"; Parameters: "--stop --quiet"; Flags: runhidden skipifdoesntexist; RunOnceId: "StopApp"
Filename: "taskkill.exe"; Parameters: "/f /im {#AppExe}"; Flags: runhidden skipifdoesntexist; RunOnceId: "KillApp"

[Code]
// Refuse to install an older version over a newer one (same check as AMail).
function InitializeSetup(): Boolean;
var
  installedVer: String;
  installedTuple, newTuple: array of Integer;
  i, maxIndex: Integer;
  parts: TStringList;
begin
  Result := True;
  if not RegQueryStringValue(HKLM, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\EInvoicingTracker_is1', 'DisplayVersion', installedVer) then
    Exit;
  parts := TStringList.Create;
  try
    parts.Delimiter := '.'; parts.StrictDelimiter := True; parts.DelimitedText := installedVer;
    SetArrayLength(installedTuple, parts.Count);
    for i := 0 to parts.Count - 1 do installedTuple[i] := StrToIntDef(parts[i], 0);
  finally
    parts.Free;
  end;
  parts := TStringList.Create;
  try
    parts.Delimiter := '.'; parts.StrictDelimiter := True; parts.DelimitedText := '{#AppVersion}';
    SetArrayLength(newTuple, parts.Count);
    for i := 0 to parts.Count - 1 do newTuple[i] := StrToIntDef(parts[i], 0);
  finally
    parts.Free;
  end;
  if High(installedTuple) < High(newTuple) then maxIndex := High(installedTuple) else maxIndex := High(newTuple);
  for i := 0 to maxIndex do
  begin
    if newTuple[i] > installedTuple[i] then Exit;
    if newTuple[i] < installedTuple[i] then
    begin
      MsgBox('Version ' + installedVer + ' is already installed. Uninstall it first to install an older version.', mbError, MB_OK);
      Result := False;
      Exit;
    end;
  end;
end;
