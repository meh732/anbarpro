; AnbarMeh Enterprise Server Edition - Custom Port Wizard & Firewall Hook
; SECURITY ARCHITECTURE:
;   - Prompts admin during installation for their custom Backend API Port (1024-65535, default 3000).
;   - Explicitly blocks PostgreSQL ports (5432 / 5439) so PostgreSQL stays 100% loopback-isolated.
;   - Saves chosen port to %APPDATA%\AnbarMeh Enterprise Server\data\server_node_config.json BEFORE first boot.
;   - Opens Windows Firewall ONLY for the user's chosen Backend API port.

!ifndef BUILD_UNINSTALLER
  !include "nsDialogs.nsh"
  !include "LogicLib.nsh"

  Var AnbarMehPortDialog
  Var AnbarMehPortInput
  Var AnbarMehPort

  !macro customInit
    StrCpy $AnbarMehPort "3000"
    nsExec::ExecToStack `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$dir = Join-Path $$env:APPDATA 'AnbarMeh Enterprise Server\data'; $$file = Join-Path $$dir 'server_node_config.json'; if (Test-Path $$file) { try { $$c = Get-Content $$file -Raw | ConvertFrom-Json; if ($$c.configuredPort -ge 1024 -and $$c.configuredPort -le 65535 -and $$c.configuredPort -ne 5432 -and $$c.configuredPort -ne 5439) { [Console]::Write([string]$$c.configuredPort) } } catch {} }"`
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
        !insertmacro MUI_HEADER_TEXT "Server Network Port Configuration" "Choose the Backend API port for LAN / Mobile / Desktop clients (default: 3000)"
      !endif

      nsDialogs::Create 1018
      Pop $AnbarMehPortDialog
      ${If} $AnbarMehPortDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 8u 100% 24u "Enter your desired Server Backend API Port (1024 - 65535). All Windows Clients and Mobile devices will connect to this port:"
      Pop $0

      ${NSD_CreateLabel} 0 38u 35% 12u "Backend API Port:"
      Pop $0

      ${NSD_CreateNumber} 38% 36u 35% 14u "$AnbarMehPort"
      Pop $AnbarMehPortInput

      ${NSD_CreateLabel} 0 60u 100% 34u "Security & Data Safety: PostgreSQL 16 runs strictly on 127.0.0.1 (Loopback Only; ports 5432/5439 blocked). Upgrading keeps 100% of your existing database, backups, and license safe in AppData."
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

    DetailPrint "Ensuring any running embedded PostgreSQL instance is cleanly stopped before upgrade..."
    ${If} ${FileExists} "$INSTDIR\resources\pgsql\bin\pg_ctl.exe"
      nsExec::ExecToLog `"$INSTDIR\resources\pgsql\bin\pg_ctl.exe" -D "$APPDATA\AnbarMeh Enterprise Server\data\pgdata" -m fast stop`
    ${EndIf}

    DetailPrint "Saving chosen Server Backend API Port ($AnbarMehPort)..."
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$dir = Join-Path $$env:APPDATA 'AnbarMeh Enterprise Server\data'; New-Item -ItemType Directory -Force -Path $$dir | Out-Null; $$file = Join-Path $$dir 'server_node_config.json'; $$obj = [pscustomobject]@{}; if (Test-Path $$file) { try { $$parsed = Get-Content $$file -Raw | ConvertFrom-Json; if ($$parsed) { $$obj = $$parsed } } catch {} }; $$obj | Add-Member -NotePropertyName 'configuredPort' -NotePropertyValue ([int]$AnbarMehPort) -Force; $$obj | ConvertTo-Json -Depth 4 | Set-Content -Path $$file -Encoding UTF8"`

    DetailPrint "Opening Windows Firewall ONLY for Backend API Port $AnbarMehPort (NEVER PostgreSQL 5432)..."
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AnbarMeh Enterprise Backend API (TCP $AnbarMehPort)"'
    nsExec::ExecToLog 'netsh advfirewall firewall add rule name="AnbarMeh Enterprise Backend API (TCP $AnbarMehPort)" dir=in action=allow protocol=TCP localport=$AnbarMehPort profile=any'
  !macroend
!endif

!ifdef BUILD_UNINSTALLER
  !macro customUnInstall
    DetailPrint "Cleaning up AnbarMeh Enterprise Backend API firewall rules..."
    nsExec::ExecToLog `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-NetFirewallRule -DisplayName 'AnbarMeh Enterprise Backend API*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue"`
  !macroend
!endif
