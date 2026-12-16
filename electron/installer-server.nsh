; AnbarMeh Enterprise Server Edition - Windows Server 24/7 Daemon, Port Wizard & Firewall Hook
; SECURITY & HIGH-AVAILABILITY ARCHITECTURE:
;   - Per-Machine Windows / Windows Server installation under Program Files.
;   - Unifies machine-wide data path in %ProgramData%\AnbarMeh Enterprise Server\data_path.txt so
;     Session-0 SYSTEM boot service and interactive RDP Admins share the exact same database.
;   - Preserves 100% of legacy %APPDATA%\AnbarMeh Enterprise Server\data on upgrades.
;   - Registers & launches Windows Scheduled Task "AnbarMehEnterpriseServerDaemon" (SC ONSTART, RU SYSTEM,
;     unlimited execution time, auto-restart) so Embedded PostgreSQL 16 + Backend API run 24/7 even
;     immediately after Windows Server reboot BEFORE any user signs in.
;   - Opens Windows Firewall ONLY for the chosen Backend API TCP port (never PostgreSQL 5432/5439).

!ifndef BUILD_UNINSTALLER
  !include "nsDialogs.nsh"
  !include "LogicLib.nsh"

  Var AnbarMehPortDialog
  Var AnbarMehPortInput
  Var AnbarMehPort
  Var AnbarMehDataDir

  !macro customInit
    StrCpy $AnbarMehPort "3000"
    ExpandEnvStrings $0 "%ProgramData%"
    ${If} $0 == ""
    ${OrIf} $0 == "%ProgramData%"
      StrCpy $0 "C:\ProgramData"
    ${EndIf}
    StrCpy $AnbarMehDataDir "$0\AnbarMeh Enterprise Server\data"

    ; Resolve authoritative data dir (existing pointer -> legacy APPDATA -> ProgramData)
    nsExec::ExecToStack `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$pd = Join-Path $$env:ProgramData 'AnbarMeh Enterprise Server'; $$ptr = Join-Path $$pd 'data_path.txt'; $$legacy = Join-Path $$env:APPDATA 'AnbarMeh Enterprise Server\data'; $$fresh = Join-Path $$pd 'data'; $$chosen = $$fresh; if (Test-Path $$ptr) { $$t = (Get-Content $$ptr -Raw).Trim([char]0xFEFF).Trim(); if ($$t) { $$chosen = $$t } } elseif ((Test-Path (Join-Path $$legacy 'pgdata')) -or (Test-Path (Join-Path $$legacy 'server_database.json')) -or (Test-Path (Join-Path $$legacy 'server_node_config.json'))) { $$chosen = $$legacy }; [Console]::Write($$chosen)"`
    Pop $0
    Pop $1
    ${If} $0 == 0
      ${If} $1 != ""
        StrCpy $AnbarMehDataDir $1
      ${EndIf}
    ${EndIf}

    nsExec::ExecToStack `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$file = Join-Path '$AnbarMehDataDir' 'server_node_config.json'; if (Test-Path $$file) { try { $$raw = ([System.IO.File]::ReadAllText($$file)).Trim([char]0xFEFF); $$c = $$raw | ConvertFrom-Json; if ($$c.configuredPort -ge 1024 -and $$c.configuredPort -le 65535 -and $$c.configuredPort -ne 5432 -and $$c.configuredPort -ne 5439) { [Console]::Write([string]$$c.configuredPort) } } catch {} }"`
    Pop $0
    Pop $1
    ${If} $0 == 0
      ${If} $1 != ""
        StrCpy $AnbarMehPort $1
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customPageAfterChangeDir
    Page custom anbarmehPortPageCreate anbarmehPortPageLeave

    Function anbarmehPortPageCreate
      !ifmacrodef MUI_HEADER_TEXT
        !insertmacro MUI_HEADER_TEXT "Windows Server Service & Network Port" "Configure Backend API port and 24/7 Always-On Boot Daemon (default: 3000)"
      !endif

      nsDialogs::Create 1018
      Pop $AnbarMehPortDialog
      ${If} $AnbarMehPortDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 8u 100% 24u "Enter your desired Server Backend API Port (1024 - 65535). All Windows Clients, LAN PCs, and Mobile devices will connect to this port:"
      Pop $0

      ${NSD_CreateLabel} 0 38u 35% 12u "Backend API Port:"
      Pop $0

      ${NSD_CreateNumber} 38% 36u 35% 14u "$AnbarMehPort"
      Pop $AnbarMehPortInput

      ${NSD_CreateLabel} 0 60u 100% 42u "Always-On 24/7 Server Daemon & Security: Registers an automatic Windows Boot Service (SYSTEM / ONSTART) so PostgreSQL 16 and Backend API stay online after any server reboot. PostgreSQL remains 100% loopback-isolated (127.0.0.1); existing databases and licenses are preserved."
      Pop $0

      nsDialogs::Show
    FunctionEnd

    Function anbarmehPortPageLeave
      ${NSD_GetText} $AnbarMehPortInput $AnbarMehPort
      ${If} $AnbarMehPort == ""
        StrCpy $AnbarMehPort "3000"
      ${EndIf}

      IntCmp $AnbarMehPort 1024 port_min_ok port_invalid port_min_ok
      port_min_ok:
      IntCmp $AnbarMehPort 65535 port_max_ok port_max_ok port_invalid
      port_max_ok:
      StrCmp $AnbarMehPort "5432" port_pg_blocked
      StrCmp $AnbarMehPort "5439" port_pg_blocked
      Return

      port_pg_blocked:
      MessageBox MB_ICONEXCLAMATION|MB_OK "Ports 5432 and 5439 are reserved for internal PostgreSQL isolation. Please enter a different Backend API port (e.g., 3000, 4000, 8080)."
      Abort

      port_invalid:
      MessageBox MB_ICONEXCLAMATION|MB_OK "Please enter a valid TCP port number between 1024 and 65535 (e.g., 3000, 4000, 8080)."
      Abort
    FunctionEnd
  !macroend

  !macro customInstall
    ${If} $AnbarMehPort == ""
      StrCpy $AnbarMehPort "3000"
    ${EndIf}

    DetailPrint "Stopping any previous AnbarMeh 24/7 daemon, API server, and PostgreSQL before installing updates..."
    nsExec::ExecToLog 'schtasks /End /TN "AnbarMehEnterpriseServerDaemon"'
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq 'AnbarMeh Enterprise Server.exe' -or $$_.CommandLine -match 'service-supervisor\.cjs|server\.cjs|AnbarMeh Enterprise Server' } | ForEach-Object { try { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }"`
    ${If} ${FileExists} "$INSTDIR\resources\pgsql\bin\pg_ctl.exe"
      nsExec::ExecToLog `"$INSTDIR\resources\pgsql\bin\pg_ctl.exe" -D "$AnbarMehDataDir\pgdata" -m fast stop`
    ${EndIf}
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq 'postgres.exe' -and $$_.CommandLine -like '*AnbarMeh*' } | ForEach-Object { try { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }"`

    DetailPrint "Configuring unified machine-wide database directory ($AnbarMehDataDir) & permissions (BOM-free UTF-8)..."
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$utf8NoBom = [System.Text.UTF8Encoding]::new($$false); $$pd = Join-Path $$env:ProgramData 'AnbarMeh Enterprise Server'; New-Item -ItemType Directory -Force -Path $$pd | Out-Null; New-Item -ItemType Directory -Force -Path '$AnbarMehDataDir' | Out-Null; [System.IO.File]::WriteAllText((Join-Path $$pd 'data_path.txt'), '$AnbarMehDataDir', $$utf8NoBom); $$file = Join-Path '$AnbarMehDataDir' 'server_node_config.json'; $$obj = [pscustomobject]@{}; if (Test-Path $$file) { try { $$raw = ([System.IO.File]::ReadAllText($$file)).Trim([char]0xFEFF); $$parsed = $$raw | ConvertFrom-Json; if ($$parsed) { $$obj = $$parsed } } catch {} }; $$obj | Add-Member -NotePropertyName 'configuredPort' -NotePropertyValue ([int]$AnbarMehPort) -Force; $$jsonOut = ($$obj | ConvertTo-Json -Depth 4); [System.IO.File]::WriteAllText($$file, $$jsonOut, $$utf8NoBom)"`
    nsExec::ExecToLog `icacls "$AnbarMehDataDir" /grant "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)F" "*S-1-5-11:(OI)(CI)F" /T /C`

    DetailPrint "Adding Microsoft Defender exclusions for database & server directories (prevents 100% CPU I/O lag)..."
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { if (Get-Command Add-MpPreference -ErrorAction SilentlyContinue) { Add-MpPreference -ExclusionPath '$AnbarMehDataDir','$INSTDIR' -ErrorAction SilentlyContinue } } catch {}"`

    DetailPrint "Opening Windows Firewall for Backend API Port $AnbarMehPort & Server Executable (NEVER PostgreSQL 5432)..."
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $$_.Program -like '*AnbarMeh Enterprise Server*' } | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $$_.Action -eq 'Block' } | Remove-NetFirewallRule -ErrorAction SilentlyContinue } catch {}"`
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AnbarMeh Enterprise Backend API (TCP $AnbarMehPort)"'
    nsExec::ExecToLog 'netsh advfirewall firewall add rule name="AnbarMeh Enterprise Backend API (TCP $AnbarMehPort)" dir=in action=allow protocol=TCP localport=$AnbarMehPort profile=any'
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AnbarMeh Enterprise Server App"'
    nsExec::ExecToLog 'netsh advfirewall firewall add rule name="AnbarMeh Enterprise Server App" dir=in action=allow program="$INSTDIR\AnbarMeh Enterprise Server.exe" profile=any enable=yes'

    DetailPrint "Registering 24/7 Windows Boot Daemon (AnbarMehEnterpriseServerDaemon - ONSTART as SYSTEM)..."
    nsExec::ExecToLog `schtasks /Create /F /TN "AnbarMehEnterpriseServerDaemon" /SC ONSTART /RU SYSTEM /RL HIGHEST /TR "cmd.exe /c set NODE_OPTIONS=&& set ELECTRON_RUN_AS_NODE=1&& \"$INSTDIR\AnbarMeh Enterprise Server.exe\" \"$INSTDIR\resources\service-supervisor.cjs\""`
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { $$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew; Set-ScheduledTask -TaskName 'AnbarMehEnterpriseServerDaemon' -Settings $$s | Out-Null } catch {}"`

    DetailPrint "Ensuring Microsoft Visual C++ 2015-2022 Redistributable (x64) is installed..."
    ${If} ${FileExists} "$INSTDIR\resources\vcredist\vc_redist.x64.exe"
      nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$ok = $$false; try { $$r = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue; if ($$r -and $$r.Installed -eq 1 -and (Test-Path (Join-Path $$env:SystemRoot 'System32\vcruntime140_1.dll')) -and (Test-Path (Join-Path $$env:SystemRoot 'System32\msvcp140.dll'))) { $$ok = $$true } } catch {}; if (-not $$ok) { $$p = Start-Process -FilePath '$INSTDIR\resources\vcredist\vc_redist.x64.exe' -ArgumentList '/install','/quiet','/norestart' -Wait -PassThru; Write-Output ('vc_redist.x64.exe exit code: ' + $$p.ExitCode) } else { Write-Output 'VC++ 2015-2022 x64 already installed.' }"`
    ${EndIf}

    DetailPrint "Initializing and activating Embedded PostgreSQL 16 database engine (default)..."
    nsExec::ExecToLog `cmd.exe /c set NODE_OPTIONS=&& set ELECTRON_RUN_AS_NODE=1&& set "DATA_DIR=$AnbarMehDataDir"&& "$INSTDIR\AnbarMeh Enterprise Server.exe" "$INSTDIR\resources\service-supervisor.cjs" --init-pg-only`
    nsExec::ExecToLog `icacls "$AnbarMehDataDir" /grant "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)F" "*S-1-5-11:(OI)(CI)F" /T /C`

    DetailPrint "Starting AnbarMeh 24/7 PostgreSQL + Backend API service immediately..."
    nsExec::ExecToLog 'schtasks /Run /TN "AnbarMehEnterpriseServerDaemon"'

    DetailPrint "Refreshing Windows shell icon cache..."
    nsExec::ExecToLog 'ie4uinit.exe -show'
  !macroend
!endif

!ifdef BUILD_UNINSTALLER
  !macro customUnInstall
    DetailPrint "Stopping AnbarMeh 24/7 Windows Boot Service, Backend API, and PostgreSQL (preserving database and license)..."
    nsExec::ExecToLog 'schtasks /End /TN "AnbarMehEnterpriseServerDaemon"'
    nsExec::ExecToLog 'schtasks /Delete /F /TN "AnbarMehEnterpriseServerDaemon"'

    ; Stop Embedded PostgreSQL cleanly via pg_ctl before removing application files
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$pd = Join-Path $$env:ProgramData 'AnbarMeh Enterprise Server'; $$ptr = Join-Path $$pd 'data_path.txt'; $$dd = Join-Path $$pd 'data'; if (Test-Path $$ptr) { $$t = (Get-Content $$ptr -Raw).Trim([char]0xFEFF).Trim(); if ($$t) { $$dd = $$t } }; $$pgCtl = Join-Path '$INSTDIR' 'resources\pgsql\bin\pg_ctl.exe'; $$pgData = Join-Path $$dd 'pgdata'; if ((Test-Path $$pgCtl) -and (Test-Path $$pgData)) { try { & $$pgCtl -D $$pgData -m fast stop | Out-Null } catch {} }"`

    ; Terminate ALL remaining AnbarMeh supervisor, API server, GUI, and embedded postgres processes
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq 'AnbarMeh Enterprise Server.exe' -or $$_.CommandLine -match 'service-supervisor\.cjs|server\.cjs|AnbarMeh Enterprise Server' -or ($$_.Name -eq 'postgres.exe' -and $$_.CommandLine -like '*AnbarMeh*') } | ForEach-Object { try { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }"`

    DetailPrint "Cleaning up AnbarMeh Enterprise Backend API firewall rules..."
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-NetFirewallRule -DisplayName 'AnbarMeh Enterprise Backend API*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue; Get-NetFirewallRule -DisplayName 'AnbarMeh Enterprise Server App' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue"`
  !macroend
!endif
