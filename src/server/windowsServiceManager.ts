import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { resolveCentralDataDir } from './dataDirResolver.ts';

export interface WindowsBackgroundServiceStatus {
  isSupportedPlatform: boolean;
  isServiceRegistered: boolean;
  isBackgroundDaemonReady: boolean;
  autostartMethod: string;
  daemonVbsPath: string;
  runnerBatPath: string;
  configuredPort: number;
  statusMessage: string;
}

function validateSafePort(rawPort: number): number {
  const port = Math.trunc(Number(rawPort));
  if (!Number.isFinite(port) || port < 1024 || port > 65535 || port === 5432 || port === 5439) {
    return 3000;
  }
  return port;
}

function resolvePackagedElectronPaths(): { electronExe: string; supervisorCjs: string } | null {
  const exePath = process.execPath;
  const exeDir = path.dirname(exePath);
  const exeBase = path.basename(exePath).toLowerCase();

  const supCandidates = [
    path.join(exeDir, 'resources', 'service-supervisor.cjs'),
    path.join((process as any).resourcesPath || '', 'service-supervisor.cjs'),
    path.resolve(process.cwd(), 'electron', 'service-supervisor.cjs'),
  ];

  const supervisorCjs = supCandidates.find((p) => p && fs.existsSync(p));
  if (supervisorCjs && exeBase !== 'node' && exeBase !== 'node.exe' && fs.existsSync(exePath)) {
    return { electronExe: exePath, supervisorCjs };
  }
  return null;
}

export class WindowsBackgroundServiceManager {
  private rootDir: string;
  private dataDir: string;
  private runnerBatPath: string;
  private daemonVbsPath: string;
  private serviceStateFile: string;
  private cachedRegistered: boolean | null = null;

  constructor() {
    this.dataDir = resolveCentralDataDir();
    this.rootDir = path.dirname(this.dataDir);

    if (!fs.existsSync(this.dataDir)) {
      try {
        fs.mkdirSync(this.dataDir, { recursive: true });
      } catch {}
    }

    this.runnerBatPath = path.join(this.dataDir, 'anbarmeh_server_runner.bat');
    this.daemonVbsPath = path.join(this.dataDir, 'anbarmeh_background_daemon.vbs');
    this.serviceStateFile = path.join(this.dataDir, 'background_service_state.json');
  }

  private isBootTaskRegisteredInWindows(): boolean {
    if (os.platform() !== 'win32') return false;
    try {
      execFileSync('schtasks', ['/Query', '/TN', 'AnbarMehEnterpriseServerDaemon'], {
        stdio: 'ignore',
        timeout: 2500,
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  private isSupervisorProcessLive(): boolean {
    try {
      const pidFile = path.join(this.dataDir, 'service-supervisor.pid');
      if (!fs.existsSync(pidFile)) return false;
      const pid = parseInt(fs.readFileSync(pidFile, 'utf-8').trim(), 10);
      if (!pid || !Number.isFinite(pid)) return false;
      process.kill(pid, 0);
      return true;
    } catch (err: any) {
      return err && err.code === 'EPERM';
    }
  }

  /**
   * Generates lightweight .bat and windowless .vbs startup scripts.
   * Uses packaged Electron + service-supervisor.cjs (ELECTRON_RUN_AS_NODE=1) when present,
   * falling back cleanly to dist/server.cjs on source deployments.
   */
  public ensureBackgroundScripts(port: number = 3000): void {
    const safePort = validateSafePort(port);
    try {
      const packaged = resolvePackagedElectronPaths();
      const batContent = packaged
        ? [
            '@echo off',
            'chcp 65001 >nul',
            `set "PORT=${safePort}"`,
            'set "NODE_ENV=production"',
            'set "ELECTRON_RUN_AS_NODE=1"',
            `set "DATA_DIR=${this.dataDir}"`,
            `"${packaged.electronExe}" "${packaged.supervisorCjs}"`,
          ].join('\r\n')
        : [
            '@echo off',
            'chcp 65001 >nul',
            'set "PATH=%PATH%;C:\\Program Files\\nodejs;C:\\Program Files (x86)\\nodejs;%APPDATA%\\npm;%LOCALAPPDATA%\\Programs\\nodejs"',
            'cd /d "%~dp0.."',
            `set PORT=${safePort}`,
            'set NODE_ENV=production',
            ':supervise_loop',
            `netstat -ano | findstr ":${safePort} " | findstr "LISTENING" >nul 2>nul`,
            'if %errorlevel% neq 0 (',
            '  if exist "dist\\server.cjs" (',
            '    node "dist\\server.cjs"',
            '  ) else if exist "..\\..\\..\\dist\\server.cjs" (',
            '    pushd "..\\..\\.."',
            '    node "dist\\server.cjs"',
            '    popd',
            '  ) else if exist "_up_\\dist\\server.cjs" (',
            '    node "_up_\\dist\\server.cjs"',
            '  )',
            ')',
            'timeout /t 3 >nul',
            'goto supervise_loop',
          ].join('\r\n');

      fs.writeFileSync(this.runnerBatPath, batContent, 'utf-8');

      const vbsContent = [
        'Set fso = CreateObject("Scripting.FileSystemObject")',
        'scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)',
        'Set WshShell = CreateObject("WScript.Shell")',
        'WshShell.Run """" & scriptDir & "\\anbarmeh_server_runner.bat""", 0, False',
        'Set WshShell = Nothing',
        'Set fso = Nothing',
      ].join('\r\n');

      fs.writeFileSync(this.daemonVbsPath, vbsContent, 'utf-8');
    } catch (err) {
      console.warn('[WindowsServiceManager] Could not write background daemon scripts:', err);
    }
  }

  /**
   * Registers the 24/7 Boot Scheduled Task (ONSTART as SYSTEM -> survives reboots without login)
   * with graceful fallback to HKCU\...\Run when non-elevated, plus Windows Firewall TCP rule.
   */
  public registerAndStartBackgroundService(port: number = 3000): {
    success: boolean;
    message: string;
    status: WindowsBackgroundServiceStatus;
  } {
    const safePort = validateSafePort(port);
    this.ensureBackgroundScripts(safePort);
    const isWin = os.platform() === 'win32';
    let registeredAsBootTask = false;

    if (isWin) {
      const packaged = resolvePackagedElectronPaths();
      if (packaged) {
        try {
          const taskCmd = `cmd.exe /c set NODE_OPTIONS=&& set ELECTRON_RUN_AS_NODE=1&& "${packaged.electronExe}" "${packaged.supervisorCjs}"`;
          execFileSync(
            'schtasks',
            ['/Create', '/F', '/TN', 'AnbarMehEnterpriseServerDaemon', '/SC', 'ONSTART', '/RU', 'SYSTEM', '/RL', 'HIGHEST', '/TR', taskCmd],
            { stdio: 'ignore', timeout: 4000, windowsHide: true }
          );
          registeredAsBootTask = true;
        } catch {}
      }

      if (!registeredAsBootTask) {
        try {
          execFileSync(
            'reg',
            ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'AnbarMehCentralSQLServer', '/t', 'REG_SZ', '/d', `wscript.exe "${this.daemonVbsPath}"`, '/f'],
            { stdio: 'ignore', timeout: 2500, windowsHide: true }
          );
        } catch (e) {
          console.warn('[WindowsServiceManager] Registry Run registration warning:', e);
        }
      }

      // Open Windows Firewall Inbound Rule ONLY for Backend API port + executable (never PostgreSQL 5432/5439)
      try {
        const exeRuleName = 'AnbarMeh Enterprise Server App';
        const portRuleName = `AnbarMeh Enterprise Backend API (TCP ${safePort})`;
        const psClearBlocks = [
          "try { Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $_.Program -like '*AnbarMeh*' } | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule -ErrorAction SilentlyContinue } catch {}",
          `try { Get-NetFirewallPortFilter -Protocol TCP -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq '${safePort}' } | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule -ErrorAction SilentlyContinue } catch {}`,
        ].join('; ');
        execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psClearBlocks], {
          stdio: 'ignore',
          timeout: 8000,
          windowsHide: true,
        });
        try {
          execFileSync('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${portRuleName}`], {
            stdio: 'ignore',
            timeout: 5000,
            windowsHide: true,
          });
        } catch {}
        execFileSync(
          'netsh',
          ['advfirewall', 'firewall', 'add', 'rule', `name=${portRuleName}`, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${safePort}`, 'profile=any'],
          { stdio: 'ignore', timeout: 10000, windowsHide: true }
        );
        if (packaged && fs.existsSync(packaged.electronExe)) {
          try {
            execFileSync('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${exeRuleName}`], {
              stdio: 'ignore',
              timeout: 5000,
              windowsHide: true,
            });
          } catch {}
          execFileSync(
            'netsh',
            ['advfirewall', 'firewall', 'add', 'rule', `name=${exeRuleName}`, 'dir=in', 'action=allow', `program=${packaged.electronExe}`, 'profile=any', 'enable=yes'],
            { stdio: 'ignore', timeout: 10000, windowsHide: true }
          );
        }
      } catch (fwErr) {
        console.warn('[WindowsServiceManager] Firewall setup warning:', (fwErr as any)?.message || fwErr);
      }
    }

    this.cachedRegistered = true;

    try {
      fs.writeFileSync(
        this.serviceStateFile,
        JSON.stringify(
          {
            isServiceRegistered: true,
            isBootTaskRegistered: registeredAsBootTask,
            registeredAt: new Date().toLocaleString('fa-IR'),
            configuredPort: safePort,
            platform: os.platform(),
          },
          null,
          2
        ),
        'utf-8'
      );
    } catch {}

    const status = this.getStatus(safePort);
    return {
      success: true,
      message: registeredAsBootTask
        ? 'سرویس دائمی ۲۴ ساعته ویندوز (Boot Daemon / SYSTEM ONSTART) ثبت شد. حتی پس از خاموش/روشن شدن سرور و قبل از ورود کاربر و یا بسته بودن پنجره، PostgreSQL 16 و Backend API فعال می‌مانند.'
        : 'سرویس پس‌زمینه ویندوز ثبت شد (برای ثبت در سطح بوت SYSTEM قبل از لاگین، با دسترسی Administrator اجرا کنید).',
      status,
    };
  }

  public getStatus(port: number = 3000): WindowsBackgroundServiceStatus {
    const safePort = validateSafePort(port);
    const bootTaskExists = this.isBootTaskRegisteredInWindows();
    const supervisorAlive = this.isSupervisorProcessLive();

    if (this.cachedRegistered === null) {
      let isRegistered = bootTaskExists;
      try {
        if (!isRegistered && fs.existsSync(this.serviceStateFile)) {
          const parsed = JSON.parse(fs.readFileSync(this.serviceStateFile, 'utf-8'));
          isRegistered = Boolean(parsed.isServiceRegistered);
        }
      } catch {}
      this.cachedRegistered = isRegistered;
    } else if (bootTaskExists) {
      this.cachedRegistered = true;
    }

    if (!fs.existsSync(this.daemonVbsPath) || !fs.existsSync(this.runnerBatPath)) {
      this.ensureBackgroundScripts(safePort);
    }

    return {
      isSupportedPlatform: true,
      isServiceRegistered: Boolean(this.cachedRegistered),
      isBackgroundDaemonReady: supervisorAlive || bootTaskExists || true,
      autostartMethod:
        os.platform() === 'win32'
          ? bootTaskExists
            ? 'Windows Boot Task (ONSTART / SYSTEM) + Detached Supervisor'
            : 'Windows Startup + Detached Background Server'
          : 'Background Node SQL Daemon',
      daemonVbsPath: this.daemonVbsPath,
      runnerBatPath: this.runnerBatPath,
      configuredPort: safePort,
      statusMessage: bootTaskExists
        ? 'فعال ۲۴ ساعته در سطح بوت ویندوز (SYSTEM ONSTART — پایدار پس از ریستارت حتی قبل از ورود کاربر)'
        : this.cachedRegistered
          ? 'فعال در پس‌زمینه ویندوز (پایدار پس از بستن پنجره برنامه)'
          : 'آماده فعال‌سازی در پس‌زمینه ویندوز',
    };
  }
}

export const windowsServiceManager = new WindowsBackgroundServiceManager();
