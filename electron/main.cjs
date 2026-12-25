const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, ipcMain, session, Notification, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');

let mainWindow = null;
let splashWindow = null;
let tray = null;
let serverProcess = null;
let isQuitting = false;
let explicitFullStop = false;
let isManagedByExternalDaemon = false;
let activePort = 3000;
let activePgPort = null;
let activeDataDir = null;
let embeddedPgBinDir = null;
let embeddedPgDataDir = null;
let serverStartupFinished = false;

const startHiddenInTray = process.argv.includes('--background') || process.argv.includes('--tray');

function getGuiLogFilePath() {
  try {
    const dir = activeDataDir || resolveAppDataDir();
    if (dir) return path.join(dir, 'electron-gui.log');
  } catch {}
  try {
    const fallbackDir = app.getPath('userData');
    fs.mkdirSync(fallbackDir, { recursive: true });
    return path.join(fallbackDir, 'electron-gui.log');
  } catch {}
  return null;
}

function appendGuiLog(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
  if (level === 'ERR') console.error(line.trim());
  else console.log(line.trim());
  try {
    const logPath = getGuiLogFilePath();
    if (!logPath) return;
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      try {
        const rotated = `${logPath}.old`;
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(logPath, rotated);
      } catch {}
    }
    fs.appendFileSync(logPath, line, 'utf-8');
  } catch {}
}

// Prevent Chromium GPU/Renderer sandbox failures on Windows Server 2022 / RDP / elevated Administrator tokens
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-smooth-scrolling');

process.on('uncaughtException', (err) => {
  appendGuiLog('ERR', `uncaughtException: ${err?.stack || err}`);
});
process.on('unhandledRejection', (reason) => {
  appendGuiLog('ERR', `unhandledRejection: ${reason?.stack || reason}`);
});
app.on('child-process-gone', (_event, details) => {
  appendGuiLog('WARN', `child-process-gone: type=${details?.type} reason=${details?.reason} exitCode=${details?.exitCode}`);
});

// Enforce single GUI instance cleanly without flashing a splash window on duplicate launches
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else if (splashWindow && !splashWindow.isDestroyed() && !serverStartupFinished) {
      if (splashWindow.isMinimized()) splashWindow.restore();
      splashWindow.show();
      splashWindow.focus();
    } else if (app.isReady() && serverStartupFinished) {
      createWindow(true);
    }
  });
}

function resolveAppDataDir() {
  if (process.env.DATA_DIR && String(process.env.DATA_DIR).trim()) {
    const resolved = path.resolve(String(process.env.DATA_DIR).trim());
    fs.mkdirSync(resolved, { recursive: true });
    return resolved;
  }

  const exeDir = path.dirname(process.execPath);
  const portableData = path.join(exeDir, 'data');
  if (
    app.isPackaged &&
    (fs.existsSync(path.join(portableData, 'server_database.json')) ||
      fs.existsSync(path.join(portableData, 'pgdata')))
  ) {
    fs.mkdirSync(portableData, { recursive: true });
    return portableData;
  }

  if (!app.isPackaged) {
    const devData = path.resolve(__dirname, '..', 'data');
    fs.mkdirSync(devData, { recursive: true });
    return devData;
  }

  // Unified machine-wide data directory shared with Session-0 SYSTEM daemon
  const programDataRoot = process.env.ProgramData || process.env.ALLUSERSPROFILE;
  if (process.platform === 'win32' && programDataRoot) {
    const sharedRoot = path.join(programDataRoot, 'AnbarMeh Enterprise Server');
    const pointerFile = path.join(sharedRoot, 'data_path.txt');
    if (fs.existsSync(pointerFile)) {
      try {
        const pointed = fs.readFileSync(pointerFile, 'utf-8').replace(/^\uFEFF/, '').trim();
        if (pointed) {
          fs.mkdirSync(pointed, { recursive: true });
          return pointed;
        }
      } catch {}
    }

    const legacyUserData = path.join(app.getPath('userData'), 'data');
    if (
      fs.existsSync(path.join(legacyUserData, 'pgdata')) ||
      fs.existsSync(path.join(legacyUserData, 'server_database.json'))
    ) {
      try {
        fs.mkdirSync(sharedRoot, { recursive: true });
        fs.writeFileSync(pointerFile, legacyUserData, 'utf-8');
      } catch {}
      return legacyUserData;
    }

    const machineData = path.join(sharedRoot, 'data');
    try {
      fs.mkdirSync(machineData, { recursive: true });
      return machineData;
    } catch {}
  }

  const userDataDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(userDataDir, { recursive: true });
  return userDataDir;
}

function sanitizePgIdentifier(raw, fallback) {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_]/g, '');
  if (!cleaned || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned)) return fallback;
  return cleaned;
}

function resolveConfiguredPort(dataDir) {
  try {
    const cfgPath = path.join(dataDir, 'server_node_config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8').replace(/^\uFEFF/, ''));
      const p = Number(parsed?.configuredPort);
      if (!isNaN(p) && p >= 1024 && p <= 65535 && p !== 5432 && p !== 5439) {
        return p;
      }
    }
  } catch {}
  return 3000;
}

function persistConfiguredPort(dataDir, newPort) {
  try {
    const cfgPath = path.join(dataDir, 'server_node_config.json');
    let existing = {};
    if (fs.existsSync(cfgPath)) {
      existing = JSON.parse(fs.readFileSync(cfgPath, 'utf-8').replace(/^\uFEFF/, '')) || {};
    }
    existing.configuredPort = newPort;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(existing, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[CentralServer] Could not persist configuredPort:', err?.message);
  }
}

function resolveBundledServerPath() {
  const candidates = [
    path.join(process.resourcesPath || '', 'dist', 'server.cjs'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'dist', 'server.cjs'),
    path.join(__dirname, '..', 'dist', 'server.cjs'),
    path.join(path.dirname(process.execPath), 'dist', 'server.cjs'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function resolveSupervisorScriptPath() {
  const candidates = [
    path.join(process.resourcesPath || '', 'service-supervisor.cjs'),
    path.join(__dirname, 'service-supervisor.cjs'),
    path.join(path.dirname(process.execPath), 'resources', 'service-supervisor.cjs'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function getOverrideBundlePath(dataDir) {
  return dataDir ? path.join(dataDir, 'updates', 'server.cjs') : '';
}

function resolveServerBundlePath(dataDir) {
  const overridePath = getOverrideBundlePath(dataDir);
  if (overridePath && fs.existsSync(overridePath)) {
    try {
      const stat = fs.statSync(overridePath);
      if (stat.size > 50 * 1024) {
        return { path: overridePath, isOverride: true };
      }
    } catch {}
  }
  return { path: resolveBundledServerPath(), isOverride: false };
}

function rollbackFailedOverrideBundle(dataDir) {
  const updatesDir = path.join(dataDir, 'updates');
  const activeOverride = path.join(updatesDir, 'server.cjs');
  const prevOverride = path.join(updatesDir, 'server.cjs.prev');
  const failedCopy = path.join(updatesDir, `server.cjs.failed-${Date.now()}`);
  try {
    if (fs.existsSync(activeOverride)) {
      fs.renameSync(activeOverride, failedCopy);
    }
    if (fs.existsSync(prevOverride)) {
      fs.renameSync(prevOverride, activeOverride);
    }
  } catch (err) {
    console.error('[Updater] Auto-rollback failed:', err);
  }
}

function resolveBundledPostgresBinDir() {
  const exeName = process.platform === 'win32' ? 'postgres.exe' : 'postgres';
  const candidates = [
    path.join(process.resourcesPath || '', 'pgsql', 'bin'),
    path.join(__dirname, '..', 'vendor', 'pgsql', 'bin'),
    path.join(path.dirname(process.execPath), 'pgsql', 'bin'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, exeName))) {
      return dir;
    }
  }
  return null;
}

function isLocalTcpPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (free) => {
      if (settled) return;
      settled = true;
      try { probe.destroy(); } catch {}
      resolve(free);
    };
    probe.setTimeout(350);
    probe.once('connect', () => finish(false));
    probe.once('timeout', () => finish(false));
    probe.once('error', () => {
      const srv = net.createServer();
      srv.once('error', () => finish(false));
      srv.once('listening', () => {
        srv.close(() => finish(true));
      });
      srv.listen(port, '127.0.0.1');
    });
  });
}

async function pickAvailablePostgresPort(preferredPort = 5439) {
  const candidates = Array.from(new Set([preferredPort, 5439, 5440, 5441, 5442, 5443, 5444, 5432]));
  for (const p of candidates) {
    if (await isLocalTcpPortFree(p)) return p;
  }
  return preferredPort;
}

function isPidAlive(pid) {
  if (!pid || !Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function isExternalSupervisorRunning(dataDir) {
  try {
    const pidPath = path.join(dataDir, 'service-supervisor.pid');
    if (fs.existsSync(pidPath)) {
      const pid = parseInt(fs.readFileSync(pidPath, 'utf-8').trim(), 10);
      if (pid && isPidAlive(pid)) return pid;
    }
  } catch {}
  return null;
}

function readPostmasterPidInfo(pgDataDir) {
  const pidFile = path.join(pgDataDir, 'postmaster.pid');
  if (!fs.existsSync(pidFile)) return { exists: false, pid: null, port: null };
  try {
    const lines = fs.readFileSync(pidFile, 'utf-8').split(/\r?\n/);
    const pid = parseInt((lines[0] || '').trim(), 10);
    const port = parseInt((lines[3] || '').trim(), 10);
    return {
      exists: true,
      pid: Number.isFinite(pid) ? pid : null,
      port: Number.isFinite(port) ? port : null,
    };
  } catch {
    return { exists: true, pid: null, port: null };
  }
}

function updatePostgresConfPort(confPath, newPort) {
  try {
    if (!fs.existsSync(confPath)) return;
    const raw = fs.readFileSync(confPath, 'utf-8');
    if (/^\s*port\s*=/m.test(raw)) {
      const updated = raw.replace(/^\s*port\s*=.*$/gm, `port = ${newPort}`);
      fs.writeFileSync(confPath, updated, 'utf-8');
    } else {
      fs.appendFileSync(confPath, `\nport = ${newPort}\n`, 'utf-8');
    }
  } catch (err) {
    console.warn('[EmbeddedPG] Failed updating postgresql.conf port:', err?.message);
  }
}

function runCommandAsync(exePath, args, extraEnv = {}, timeoutMs = 45000) {
  const exeDir = path.dirname(process.execPath);
  const binDir = path.dirname(exePath);
  const currentPath = process.env.PATH || process.env.Path || '';
  const mergedPath = [binDir, exeDir, currentPath].filter(Boolean).join(path.delimiter);
  return new Promise((resolve) => {
    execFile(
      exePath,
      args,
      {
        env: { ...process.env, PATH: mergedPath, Path: mergedPath, ...extraEnv },
        windowsHide: true,
        timeout: timeoutMs,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? err.code || 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      }
    );
  });
}

function updateSplashStatus(text) {
  if (splashWindow && !splashWindow.isDestroyed()) {
    const safe = JSON.stringify(String(text));
    splashWindow.webContents
      .executeJavaScript(`var el=document.getElementById('status'); if(el) el.textContent=${safe};`)
      .catch(() => {});
  }
}

/**
 * Zero-Click Embedded PostgreSQL 16 Auto-Provisioner & Security Hardener.
 * SECURITY ARCHITECTURE:
 *   - Strictly binds PostgreSQL ONLY to 127.0.0.1 (loopback) — NEVER exposed on LAN/0.0.0.0.
 *   - Enforces scram-sha-256 password authentication with auto-generated 192-bit random password.
 */
async function ensureEmbeddedPostgresReady(dataDir) {
  const pgBin = resolveBundledPostgresBinDir();
  if (!pgBin) {
    if (process.platform === 'win32') {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          "Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'Running' } | Start-Service -ErrorAction SilentlyContinue",
        ],
        { windowsHide: true, timeout: 6000 },
        () => {}
      );
    }
    return false;
  }

  const ext = process.platform === 'win32' ? '.exe' : '';
  const requiredExes = ['postgres', 'initdb', 'pg_ctl', 'psql', 'pg_dump'];
  const missing = requiredExes
    .map((name) => `${name}${ext}`)
    .filter((file) => !fs.existsSync(path.join(pgBin, file)));

  const initdbExe = path.join(pgBin, `initdb${ext}`);
  const pgCtlExe = path.join(pgBin, `pg_ctl${ext}`);
  const psqlExe = path.join(pgBin, `psql${ext}`);

  const pgDataDir = path.join(dataDir, 'pgdata');
  const pgLogFile = path.join(dataDir, 'postgres.log');
  const pgConfigFile = path.join(dataDir, 'postgres_config.json');

  embeddedPgBinDir = pgBin;
  embeddedPgDataDir = pgDataDir;

  if (missing.length > 0) {
    appendGuiLog(
      'ERR',
      `Embedded PostgreSQL 16 bundle in "${pgBin}" is INCOMPLETE! Missing: ${missing.join(', ')}. Rebuild Server Setup installer with full vendor/pgsql binaries.`
    );
    return false;
  }

  let existingCfg = null;
  if (fs.existsSync(pgConfigFile)) {
    try {
      existingCfg = JSON.parse(fs.readFileSync(pgConfigFile, 'utf-8').replace(/^\uFEFF/, ''));
    } catch {}
  }

  if (existingCfg && existingCfg.enabled && existingCfg.managedByEmbeddedServer === false) {
    activePgPort = Number(existingCfg.port || 5432);
    return true;
  }

  const pgVersionFile = path.join(pgDataDir, 'PG_VERSION');
  const isFirstInit = !fs.existsSync(pgVersionFile);

  const pgUser = sanitizePgIdentifier(existingCfg?.user, 'anbarmeh_admin');
  const pgDatabase = sanitizePgIdentifier(existingCfg?.database, 'anbarmeh_erp');
  const pgPassword = existingCfg?.password || crypto.randomBytes(24).toString('hex');
  let pgPort = Number(existingCfg?.port || 0);

  if (isFirstInit) {
    updateSplashStatus('نصب و پیکربندی اولیه پایگاه داده PostgreSQL 16 (فقط یک‌بار)...');
    if (fs.existsSync(pgDataDir)) {
      try {
        fs.rmSync(pgDataDir, { recursive: true, force: true });
      } catch {}
    }
    fs.mkdirSync(pgDataDir, { recursive: true });
    if (process.platform === 'win32') {
      try {
        execFileSync(
          'icacls',
          [
            pgDataDir,
            '/grant', '*S-1-5-18:(OI)(CI)F',
            '/grant', '*S-1-5-32-544:(OI)(CI)F',
            '/grant', '*S-1-5-32-545:(OI)(CI)F',
            '/grant', '*S-1-5-11:(OI)(CI)F',
            '/T', '/C', '/Q',
          ],
          { windowsHide: true, timeout: 10000, stdio: 'ignore' }
        );
      } catch {}
    }
    pgPort = await pickAvailablePostgresPort(5439);

    const tmpPwFile = path.join(dataDir, `.pginit_${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmpPwFile, pgPassword, { encoding: 'utf-8', mode: 0o600 });
      const initRes = await runCommandAsync(initdbExe, [
        '-D', pgDataDir,
        '-U', pgUser,
        '-E', 'UTF8',
        '--locale=C',
        '--auth=scram-sha-256',
        `--pwfile=${tmpPwFile}`,
      ], {}, 60000);
      if (!initRes.ok) {
        const isMissingDll = initRes.code === 3221225781 || initRes.code === -1073741515;
        console.error(
          isMissingDll
            ? '[EmbeddedPG] initdb failed with 0xC0000135: Visual C++ 2015-2022 Redistributable (x64) missing.'
            : `[EmbeddedPG] initdb failed (code ${initRes.code}): ${initRes.stderr || initRes.stdout}`
        );
        return false;
      }
    } finally {
      try {
        if (fs.existsSync(tmpPwFile)) fs.unlinkSync(tmpPwFile);
      } catch {}
    }

    const cpuCount = Math.max(1, os.cpus()?.length || 1);
    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const pgSharedBuffers = totalMemMb <= 4096 ? '128MB' : totalMemMb <= 8192 ? '256MB' : '512MB';
    const pgEffectiveCache = totalMemMb <= 4096 ? '512MB' : totalMemMb <= 8192 ? '1GB' : '2GB';
    const isLowCoreServer = cpuCount <= 2;

    const confPath = path.join(pgDataDir, 'postgresql.conf');
    const hardenedConf = [
      '',
      '# AnbarMeh Enterprise Security Hardening — LOOPBACK ISOLATION & 1-vCPU / 500-USER TUNING',
      "listen_addresses = '127.0.0.1'",
      `port = ${pgPort}`,
      'max_connections = 200',
      `shared_buffers = ${pgSharedBuffers}`,
      `effective_cache_size = ${pgEffectiveCache}`,
      'work_mem = 4MB',
      'maintenance_work_mem = 64MB',
      `max_worker_processes = ${isLowCoreServer ? 2 : 4}`,
      `max_parallel_workers = ${isLowCoreServer ? 0 : 2}`,
      `max_parallel_workers_per_gather = ${isLowCoreServer ? 0 : 1}`,
      `autovacuum_max_workers = ${isLowCoreServer ? 1 : 2}`,
      'autovacuum_naptime = 60s',
      'checkpoint_timeout = 15min',
      'checkpoint_completion_target = 0.9',
      'max_wal_size = 1GB',
      'wal_level = minimal',
      'wal_compression = pglz',
      'max_wal_senders = 0',
      'synchronous_commit = on',
      'commit_delay = 5000',
      'logging_collector = off',
      "password_encryption = 'scram-sha-256'",
      '',
    ].join('\n');
    fs.appendFileSync(confPath, hardenedConf, 'utf-8');

    const hbaPath = path.join(pgDataDir, 'pg_hba.conf');
    const hardenedHba = [
      '# AnbarMeh Enterprise Security Policy — Loopback ONLY (NO LAN/Remote DB Connections)',
      'host    all             all             127.0.0.1/32            scram-sha-256',
      'host    all             all             ::1/128                 scram-sha-256',
      '',
    ].join('\n');
    fs.writeFileSync(hbaPath, hardenedHba, 'utf-8');
  } else {
    pgPort = pgPort || 5439;
    try {
      const cpuCount = Math.max(1, os.cpus()?.length || 1);
      const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
      const pgSharedBuffers = totalMemMb <= 4096 ? '128MB' : totalMemMb <= 8192 ? '256MB' : '512MB';
      const pgEffectiveCache = totalMemMb <= 4096 ? '512MB' : totalMemMb <= 8192 ? '1GB' : '2GB';
      const isLowCoreServer = cpuCount <= 2;

      const confPath = path.join(pgDataDir, 'postgresql.conf');
      if (fs.existsSync(confPath)) {
        const rawConf = fs.readFileSync(confPath, 'utf-8');
        let nextConf = rawConf
          .replace(/^\s*max_connections\s*=\s*(?:60|120)\b/gm, 'max_connections = 200')
          .replace(/^\s*shared_buffers\s*=\s*(?:64MB|256MB|512MB)\b/gm, `shared_buffers = ${pgSharedBuffers}`)
          .replace(/^\s*effective_cache_size\s*=\s*(?:192MB|1GB|2GB)\b/gm, `effective_cache_size = ${pgEffectiveCache}`)
          .replace(/^\s*maintenance_work_mem\s*=\s*32MB\b/gm, 'maintenance_work_mem = 64MB');

        if (isLowCoreServer && !/^\s*max_parallel_workers_per_gather\s*=/m.test(nextConf)) {
          nextConf += [
            '',
            '# 1-vCPU Low-Contention PostgreSQL Tuning',
            'max_worker_processes = 2',
            'max_parallel_workers = 0',
            'max_parallel_workers_per_gather = 0',
            'autovacuum_max_workers = 1',
            'checkpoint_completion_target = 0.9',
            'wal_compression = pglz',
            '',
          ].join('\n');
        }
        if (nextConf !== rawConf) {
          fs.writeFileSync(confPath, nextConf, 'utf-8');
        }
      }
    } catch {}
  }

  activePgPort = pgPort;

  const pidFile = path.join(pgDataDir, 'postmaster.pid');
  const pidInfo = readPostmasterPidInfo(pgDataDir);
  let pgAlreadyRunning = false;

  if (pidInfo.exists && pidInfo.pid && isPidAlive(pidInfo.pid)) {
    const runningPort = pidInfo.port || pgPort;
    if (!(await isLocalTcpPortFree(runningPort))) {
      const quickStatus = await runCommandAsync(pgCtlExe, ['-D', pgDataDir, 'status'], {}, 5000);
      if (quickStatus.ok) {
        pgAlreadyRunning = true;
        pgPort = runningPort;
        activePgPort = pgPort;
      }
    }
  }

  if (!pgAlreadyRunning) {
    if (fs.existsSync(pidFile)) {
      try { fs.unlinkSync(pidFile); } catch {}
    }

    if (!(await isLocalTcpPortFree(pgPort))) {
      const freePort = await pickAvailablePostgresPort(5439);
      if (freePort !== pgPort) {
        console.warn(`[EmbeddedPG] Port ${pgPort} is occupied by another service. Switching embedded PG to ${freePort}.`);
        pgPort = freePort;
        activePgPort = pgPort;
        updatePostgresConfPort(path.join(pgDataDir, 'postgresql.conf'), pgPort);
      }
    }

    updateSplashStatus(`در حال فعال‌سازی سریع سرویس PostgreSQL 16 (پورت داخلی 127.0.0.1:${pgPort})...`);
    const startRes = await runCommandAsync(
      pgCtlExe,
      [
        '-D', pgDataDir,
        '-l', pgLogFile,
        '-o', `-h 127.0.0.1 -p ${pgPort}`,
        '-w',
        '-t', '15',
        'start',
      ],
      {},
      22000
    );
    if (!startRes.ok) {
      console.error('[EmbeddedPG] pg_ctl start failed:', startRes.stderr || startRes.stdout);
      return false;
    }
  }

  let dbInitialized = Boolean(existingCfg?.dbInitialized && existingCfg?.database === pgDatabase);
  if (!dbInitialized) {
    updateSplashStatus('در حال بررسی و ساخت دیتابیس اولیه anbarmeh_erp...');
    const checkDbRes = await runCommandAsync(
      psqlExe,
      ['-h', '127.0.0.1', '-p', String(pgPort), '-U', pgUser, '-d', 'postgres', '-tAc', `SELECT 1 FROM pg_database WHERE datname='${pgDatabase}'`],
      { PGPASSWORD: pgPassword },
      10000
    );
    if (checkDbRes.ok && checkDbRes.stdout.trim() !== '1') {
      await runCommandAsync(
        psqlExe,
        ['-h', '127.0.0.1', '-p', String(pgPort), '-U', pgUser, '-d', 'postgres', '-c', `CREATE DATABASE "${pgDatabase}" ENCODING 'UTF8';`],
        { PGPASSWORD: pgPassword },
        12000
      );
      dbInitialized = true;
    } else if (checkDbRes.ok) {
      dbInitialized = true;
    }
  }

  if (
    !existingCfg ||
    existingCfg.port !== pgPort ||
    existingCfg.database !== pgDatabase ||
    existingCfg.user !== pgUser ||
    existingCfg.password !== pgPassword ||
    existingCfg.dbInitialized !== dbInitialized ||
    !existingCfg.enabled
  ) {
    const configPayload = {
      enabled: true,
      host: '127.0.0.1',
      port: pgPort,
      database: pgDatabase,
      user: pgUser,
      password: pgPassword,
      ssl: false,
      managedByEmbeddedServer: true,
      dbInitialized,
    };
    fs.writeFileSync(pgConfigFile, JSON.stringify(configPayload, null, 2), { encoding: 'utf-8', mode: 0o600 });
  }
  console.log(`[EmbeddedPG] PostgreSQL 16 active on 127.0.0.1:${pgPort} (Database: ${pgDatabase})`);
  return true;
}

function stopEmbeddedPostgresSync() {
  if (!embeddedPgBinDir || !embeddedPgDataDir) return;
  const ext = process.platform === 'win32' ? '.exe' : '';
  const pgCtlExe = path.join(embeddedPgBinDir, `pg_ctl${ext}`);
  if (!fs.existsSync(pgCtlExe) || !fs.existsSync(path.join(embeddedPgDataDir, 'PG_VERSION'))) return;
  try {
    execFileSync(pgCtlExe, ['-D', embeddedPgDataDir, '-m', 'fast', 'stop'], {
      windowsHide: true,
      timeout: 10000,
      stdio: 'ignore',
    });
    console.log('[EmbeddedPG] PostgreSQL 16 stopped cleanly.');
  } catch {}
}

function probePortIdentity(port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status) => {
      if (settled) return;
      settled = true;
      resolve(status);
    };

    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          if (body.length < 16384) body += String(chunk);
        });
        res.on('end', () => {
          if (res.statusCode === 200) {
            try {
              const json = JSON.parse(body);
              if (
                json &&
                (json.service === 'AnbarMeh-Central-Server' ||
                  json.serverMode === 'centralized_multiuser' ||
                  json.app === 'AnbarMeh')
              ) {
                return finish('anbarmeh');
              }
            } catch {}
          }
          finish('occupied_other');
        });
      }
    );
    req.on('error', async (err) => {
      if (err && err.code === 'ECONNREFUSED') {
        const free = await isLocalTcpPortFree(port);
        return finish(free ? 'free' : 'busy');
      }
      finish('busy');
    });
    req.on('timeout', () => {
      req.destroy();
      finish('busy');
    });
  });
}

async function probePortWithRetries(port, attempts = 4, delayMs = 700) {
  let lastStatus = 'busy';
  for (let i = 0; i < attempts; i++) {
    lastStatus = await probePortIdentity(port, 2500);
    if (lastStatus === 'anbarmeh' || lastStatus === 'free') {
      return lastStatus;
    }
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return lastStatus;
}

async function checkHealth(port) {
  return (await probePortIdentity(port, 2000)) === 'anbarmeh';
}

async function waitForServerReady(port, maxAttempts = 60, dataDir = null) {
  for (let i = 0; i < maxAttempts; i++) {
    if (await checkHealth(port)) return true;
    if (dataDir) {
      const latestCfgPort = resolveConfiguredPort(dataDir);
      if (latestCfgPort && latestCfgPort !== port && (await checkHealth(latestCfgPort))) {
        activePort = latestCfgPort;
        return true;
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function stopCentralServerProcess() {
  if (!serverProcess) return;
  const proc = serverProcess;
  serverProcess = null;
  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    proc.once('exit', done);
    try { proc.kill('SIGTERM'); } catch { done(); }
    setTimeout(() => {
      try { if (!proc.killed) proc.kill('SIGKILL'); } catch {}
      done();
    }, 3500);
  });
}

async function stopExternalDaemonAndPostgres(dataDir) {
  if (process.platform === 'win32') {
    try {
      execFileSync('schtasks', ['/End', '/TN', 'AnbarMehEnterpriseServerDaemon'], {
        windowsHide: true,
        timeout: 4000,
        stdio: 'ignore',
      });
    } catch {}
  }
  const supPid = isExternalSupervisorRunning(dataDir);
  if (supPid) {
    try { process.kill(supPid, 'SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  await stopCentralServerProcess();
  stopEmbeddedPostgresSync();
}

async function launchDetachedSupervisorIfAvailable(dataDir) {
  const supScript = resolveSupervisorScriptPath();
  if (!supScript) return false;

  // If an external supervisor is already booting PostgreSQL/API, wait patiently instead of duplicating
  if (isExternalSupervisorRunning(dataDir)) {
    updateSplashStatus('در حال تکمیل راه‌اندازی پایگاه داده PostgreSQL 16 و هسته سرور...');
    const ready = await waitForServerReady(activePort, 90, dataDir);
    if (ready) {
      isManagedByExternalDaemon = true;
      return true;
    }
  }

  // Try starting registered SYSTEM Scheduled Task first on Windows
  if (process.platform === 'win32') {
    const runTask = await runCommandAsync('schtasks', ['/Run', '/TN', 'AnbarMehEnterpriseServerDaemon'], {}, 5000);
    if (runTask.ok) {
      updateSplashStatus('در حال اتصال به سرویس ۲۴ ساعته پس‌زمینه ویندوز...');
      const ready = await waitForServerReady(activePort, 80, dataDir);
      if (ready) {
        isManagedByExternalDaemon = true;
        return true;
      }
    }
  }

  // Fallback: launch headless service-supervisor.cjs detached so it keeps PostgreSQL & API alive when GUI closes
  try {
    const supEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      DATA_DIR: dataDir,
    };
    delete supEnv.NODE_OPTIONS;

    const child = spawn(process.execPath, [supScript], {
      cwd: path.dirname(supScript),
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: supEnv,
    });
    child.unref();
    isManagedByExternalDaemon = true;
    updateSplashStatus('در حال راه‌اندازی سرویس دائمی پس‌زمینه و PostgreSQL 16...');
    return await waitForServerReady(activePort, 80, dataDir);
  } catch (err) {
    appendGuiLog('WARN', `Could not launch detached supervisor: ${err?.message}`);
    return false;
  }
}

async function startCentralServer(dataDir, forceRestart = false) {
  activeDataDir = dataDir;
  activePort = resolveConfiguredPort(dataDir);

  if (forceRestart) {
    if (isManagedByExternalDaemon) {
      await stopExternalDaemonAndPostgres(dataDir);
      isManagedByExternalDaemon = false;
    } else {
      await stopCentralServerProcess();
    }
  }

  // Check if Session-0 Windows Service or another live AnbarMeh daemon is already running!
  const initialIdentity = await probePortWithRetries(activePort, 3, 500);
  if (initialIdentity === 'anbarmeh') {
    isManagedByExternalDaemon = Boolean(isExternalSupervisorRunning(dataDir)) || !serverProcess;
    try {
      const pgCfgPath = path.join(dataDir, 'postgres_config.json');
      if (fs.existsSync(pgCfgPath)) {
        const pgCfg = JSON.parse(fs.readFileSync(pgCfgPath, 'utf-8'));
        if (pgCfg?.port) activePgPort = Number(pgCfg.port);
      }
    } catch {}
    return true;
  }

  // On packaged builds, prefer running headless supervisor so closing GUI never kills LAN clients/PostgreSQL
  if (app.isPackaged && !forceRestart) {
    const startedViaSupervisor = await launchDetachedSupervisorIfAvailable(dataDir);
    if (startedViaSupervisor) {
      try {
        const pgCfgPath = path.join(dataDir, 'postgres_config.json');
        if (fs.existsSync(pgCfgPath)) {
          const pgCfg = JSON.parse(fs.readFileSync(pgCfgPath, 'utf-8'));
          if (pgCfg?.port) activePgPort = Number(pgCfg.port);
        }
      } catch {}
      return true;
    }
  }

  await ensureEmbeddedPostgresReady(dataDir);

  // Re-read configuredPort & re-probe AFTER PostgreSQL initialization (never use stale pre-boot probe!)
  activePort = resolveConfiguredPort(dataDir);
  const liveIdentity = await probePortWithRetries(activePort, 4, 700);
  if (liveIdentity === 'anbarmeh') {
    isManagedByExternalDaemon = Boolean(isExternalSupervisorRunning(dataDir)) || !serverProcess;
    return true;
  }
  if (liveIdentity === 'busy') {
    appendGuiLog('WARN', `Configured port ${activePort} is busy/booting; waiting for AnbarMeh on port ${activePort} without changing port.`);
    return await waitForServerReady(activePort, 40, dataDir);
  }
  if (liveIdentity === 'occupied_other') {
    appendGuiLog(
      'ERR',
      `Configured port ${activePort} is occupied by another application. Refusing to silently switch to 3010 or overwrite server_node_config.json.`
    );
    return false;
  }

  const resolved = resolveServerBundlePath(dataDir);
  const serverPath = resolved.path;
  if (!fs.existsSync(serverPath)) {
    dialog.showErrorBox(
      'AnbarMeh Enterprise Server',
      `فایل هسته سرور مرکزی یافت نشد:\n${serverPath}\nلطفاً ابتدا دستور npm run build را اجرا کنید.`
    );
    return false;
  }

  updateSplashStatus(
    resolved.isOverride
      ? `در حال اجرای نسخه آپدیت‌شده هسته سرور مرکزی روی پورت ${activePort}...`
      : `در حال راه‌اندازی لایه Backend API سرور مرکزی روی پورت ${activePort}...`
  );

  const cpuCount = Math.max(1, os.cpus()?.length || 1);
  const uvPoolSize = String(Math.min(16, Math.max(4, cpuCount * 2)));
  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    UV_THREADPOOL_SIZE: uvPoolSize,
    PORT: String(activePort),
    DATA_DIR: dataDir,
    ...(app.isPackaged ? { ANBARMEH_INSTALL_DIR: path.dirname(process.execPath) } : {}),
    ...(embeddedPgBinDir ? { ANBARMEH_PG_BIN_DIR: embeddedPgBinDir } : {}),
  };
  delete childEnv.NODE_OPTIONS;

  let earlyExitCode = null;
  const spawnedProc = spawn(process.execPath, [serverPath], {
    cwd: resolved.isOverride ? path.dirname(resolveBundledServerPath()) : path.dirname(path.dirname(serverPath)),
    env: childEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProcess = spawnedProc;

  spawnedProc.stdout?.on('data', (chunk) => {
    console.log(`[CentralServer] ${String(chunk).trim()}`);
  });
  spawnedProc.stderr?.on('data', (chunk) => {
    console.error(`[CentralServer:ERR] ${String(chunk).trim()}`);
  });

  spawnedProc.on('exit', (code) => {
    if (serverProcess === spawnedProc) {
      serverProcess = null;
      earlyExitCode = code;
      if (!isQuitting && code !== 0 && !forceRestart) {
        setTimeout(() => {
          if (!isQuitting && !serverProcess) {
            void startCentralServer(dataDir);
          }
        }, 2000);
      }
    }
  });

  const ready = await waitForServerReady(activePort, 50);
  if ((!ready || earlyExitCode !== null) && resolved.isOverride) {
    console.error('[Updater] Updated server.cjs failed healthcheck! Rolling back automatically...');
    await stopCentralServerProcess();
    rollbackFailedOverrideBundle(dataDir);
    return await startCentralServer(dataDir, false);
  }
  return ready;
}

function getAppIconPath() {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath || '', 'public', 'favicon.ico'),
        path.join(path.dirname(process.execPath), 'resources', 'public', 'favicon.ico'),
        path.join(__dirname, '..', 'public', 'favicon.ico'),
      ]
    : [
        path.join(__dirname, '..', 'public', 'favicon.ico'),
        path.join(__dirname, '..', 'src-tauri', 'icons', 'icon.ico'),
        path.join(process.resourcesPath || '', 'public', 'favicon.ico'),
      ];
  return candidates.find((p) => p && fs.existsSync(p)) || undefined;
}

function createSplashWindow() {
  if (startHiddenInTray) return;
  try {
    splashWindow = new BrowserWindow({
      width: 520,
      height: 360,
      frame: false,
      resizable: false,
      center: true,
      alwaysOnTop: true,
      backgroundColor: '#020617',
      icon: getAppIconPath(),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
      },
    });
    splashWindow.webContents.on('render-process-gone', (_e, details) => {
      appendGuiLog('WARN', `Splash renderer gone: ${details?.reason} (${details?.exitCode})`);
    });
    splashWindow.loadFile(path.join(__dirname, 'server-splash.html')).catch((err) => {
      appendGuiLog('WARN', `Splash loadFile warning: ${err?.message || err}`);
    });
  } catch (err) {
    appendGuiLog('WARN', `createSplashWindow error: ${err?.message || err}`);
    splashWindow = null;
  }
}

function refreshSystemTrayMenu() {
  if (!tray) return;
  tray.setToolTip(`AnbarMeh Enterprise Server (API Port ${activePort})`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'باز کردن پنل سرور انبارمه (Open AnbarMeh Server)',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        } else {
          createWindow(true);
        }
      },
    },
    {
      label: `Backend API فعال روی پورت ${activePort} (در دسترس شبکه LAN)`,
      enabled: false,
    },
    {
      label: activePgPort
        ? `PostgreSQL 16 فعال روی 127.0.0.1:${activePgPort} (موتور پیش‌فرض و ایزوله)`
        : 'PostgreSQL 16: در حال راه‌اندازی خودکار (پشتیبان موقت SQLite WAL)',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'راه‌اندازی مجدد سرویس پس‌زمینه (Restart Server)',
      click: () => {
        const dataDir = activeDataDir || resolveAppDataDir();
        void startCentralServer(dataDir, true).then(() => {
          refreshSystemTrayMenu();
          if (mainWindow && !mainWindow.isDestroyed()) {
            void mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
          }
        });
      },
    },
    {
      label: 'بستن پنجره رابط کاربری (حفظ فعالیت سرور در پس‌زمینه)',
      click: () => {
        explicitFullStop = false;
        isQuitting = true;
        app.quit();
      },
    },
    { type: 'separator' },
    {
      label: 'توقف کامل سرویس سرور و PostgreSQL (Full Stop)',
      click: () => {
        explicitFullStop = true;
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function createSystemTray() {
  try {
    const iconPath = getAppIconPath();
    const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    tray = new Tray(icon);
    refreshSystemTrayMenu();
    tray.on('double-click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      } else {
        createWindow(true);
      }
    });
  } catch (err) {
    appendGuiLog('WARN', `createSystemTray failed (non-fatal): ${err?.message || err}`);
    tray = null;
  }
}

function buildDiagnosticErrorDataUrl(title, message, targetUrl) {
  const esc = (v) =>
    String(v || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const logFile = getGuiLogFilePath() || 'C:\\ProgramData\\AnbarMeh Enterprise Server\\data\\electron-gui.log';
  const safeTargetAttr = esc(targetUrl);
  const html = `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head><meta charset="utf-8" /><title>${esc(title)}</title>
<style>
  body { font-family: 'Segoe UI', Tahoma, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
  .box { max-width: 620px; width: 90%; background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.5); }
  h1 { font-size: 20px; color: #f87171; margin: 0 0 12px; }
  p { font-size: 14px; line-height: 1.8; color: #cbd5e1; margin: 0 0 14px; }
  .meta { background: #020617; border: 1px solid #334155; border-radius: 10px; padding: 12px; font-family: Consolas, monospace; font-size: 12px; color: #38bdf8; direction: ltr; text-align: left; word-break: break-all; margin-bottom: 18px; }
  button { background: #4f46e5; color: #fff; border: 0; border-radius: 10px; padding: 10px 20px; font-size: 14px; font-weight: bold; cursor: pointer; font-family: inherit; }
</style></head>
<body>
  <div class="box">
    <h1>${esc(title)}</h1>
    <p>${esc(message)}</p>
    <div class="meta">Target URL: ${safeTargetAttr}<br/>Log File: ${esc(logFile)}</div>
    <button id="retry-btn">تلاش مجدد برای اتصال به سرور</button>
  </div>
  <script>
    document.getElementById('retry-btn').addEventListener('click', function () {
      window.location.href = ${JSON.stringify(String(targetUrl || 'http://127.0.0.1:3000'))};
    });
  </script>
</body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function createWindow(showImmediately = !startHiddenInTray) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (showImmediately) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    return;
  }

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    center: true,
    backgroundColor: '#0f172a',
    title: 'AnbarMeh Enterprise Server — سرور مرکزی انبار، تولید و پروژه (PostgreSQL 16 + Backend API)',
    icon: getAppIconPath(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  // Strict Electron Security Boundary: block external navigations and unauthorized popup windows
  const isAllowedServerNavigation = (rawUrl) => {
    try {
      if (typeof rawUrl !== 'string') return false;
      if (rawUrl.startsWith('data:text/html;charset=utf-8,')) return true;
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:') return false;
      const host = parsed.hostname.toLowerCase();
      if (host !== '127.0.0.1' && host !== 'localhost') return false;
      const expectedPort = String(activePort || resolveConfiguredPort(activeDataDir || resolveAppDataDir()));
      return String(parsed.port || '80') === expectedPort;
    } catch {
      return false;
    }
  };

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isAllowedServerNavigation(navigationUrl)) {
      appendGuiLog('WARN', `Blocked unauthorized navigation attempt in Server GUI: ${navigationUrl}`);
      event.preventDefault();
    }
  });

  mainWindow.on('minimize', () => {
    try { mainWindow?.webContents.setBackgroundThrottling(true); } catch {}
  });
  mainWindow.on('hide', () => {
    try { mainWindow?.webContents.setBackgroundThrottling(true); } catch {}
  });
  mainWindow.on('show', () => {
    try { mainWindow?.webContents.setBackgroundThrottling(false); } catch {}
  });
  mainWindow.on('restore', () => {
    try { mainWindow?.webContents.setBackgroundThrottling(false); } catch {}
  });
  mainWindow.on('focus', () => {
    try { mainWindow?.webContents.setBackgroundThrottling(false); } catch {}
  });

  let windowShownOnce = false;
  const revealMainWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (showImmediately && !windowShownOnce) {
      windowShownOnce = true;
      try {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            try { mainWindow.maximize(); } catch {}
            try { mainWindow.focus(); } catch {}
          }
        }, 60);
      } catch (err) {
        appendGuiLog('ERR', `revealMainWindow failed: ${err?.message || err}`);
      }
    }
    if (splashWindow && !splashWindow.isDestroyed()) {
      setTimeout(() => {
        try {
          if (splashWindow && !splashWindow.isDestroyed()) {
            splashWindow.close();
          }
        } catch {}
        splashWindow = null;
      }, 180);
    }
  };

  mainWindow.once('ready-to-show', () => {
    appendGuiLog('INFO', 'mainWindow ready-to-show fired.');
    revealMainWindow();
  });

  // Safety fallback: never leave mainWindow stuck invisible if ready-to-show is delayed
  const fallbackShowTimer = setTimeout(() => {
    if (!windowShownOnce) {
      appendGuiLog('WARN', 'mainWindow fallback 5s show timer triggered.');
      revealMainWindow();
    }
  }, 5000);
  mainWindow.once('closed', () => clearTimeout(fallbackShowTimer));

  let loadRetryCount = 0;
  let renderCrashCount = 0;

  mainWindow.webContents.on('did-finish-load', () => {
    const loadedUrl = mainWindow?.webContents.getURL() || '';
    if (loadedUrl.startsWith('http://')) {
      loadRetryCount = 0;
      renderCrashCount = 0;
      appendGuiLog('INFO', `mainWindow finished loading ${loadedUrl}`);
      revealMainWindow();
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || isQuitting) return;
    if (errorCode === -3) return; // Aborted navigation
    appendGuiLog('WARN', `mainWindow did-fail-load (${errorCode}: ${errorDescription}) url=${validatedURL} attempt=${loadRetryCount + 1}`);
    if (loadRetryCount < 10 && mainWindow && !mainWindow.isDestroyed()) {
      loadRetryCount += 1;
      const retryPort = resolveConfiguredPort(activeDataDir || resolveAppDataDir());
      activePort = retryPort || activePort;
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
          void mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
        }
      }, 1500);
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      revealMainWindow();
      const targetUrl = `http://127.0.0.1:${activePort}`;
      void mainWindow.loadURL(
        buildDiagnosticErrorDataUrl(
          'عدم دریافت پاسخ از سرویس مرکزی انبارمه',
          `رابط کاربری نتوانست به آدرس ${targetUrl} متصل شود (${errorDescription || errorCode}). لطفاً وضعیت سرویس را بررسی یا دکمه تلاش مجدد را بزنید.`,
          targetUrl
        )
      );
    }
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    appendGuiLog('ERR', `mainWindow render-process-gone: reason=${details?.reason} exitCode=${details?.exitCode} crashCount=${renderCrashCount + 1}`);
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    if (renderCrashCount < 3) {
      renderCrashCount += 1;
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
          void mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
        }
      }, 1200);
    } else {
      revealMainWindow();
      const targetUrl = `http://127.0.0.1:${activePort}`;
      void mainWindow.loadURL(
        buildDiagnosticErrorDataUrl(
          'خطا در موتور نمایشگر پنجره سرور',
          `پردازش گرافیکی پنجره با خطا متوقف شد (${details?.reason || 'crashed'}, code ${details?.exitCode ?? 'unknown'}). سرویس وب در پس‌زمینه همچنان فعال است و فایل لاگ جهت بررسی ذخیره شد.`,
          targetUrl
        )
      );
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && isManagedByExternalDaemon) {
      // External 24/7 SYSTEM/background supervisor keeps PostgreSQL + API online:
      // close the Chromium GUI cleanly to free ~400MB RAM on Windows Server!
      explicitFullStop = false;
      isQuitting = true;
      return;
    }
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const latestConfiguredPort = resolveConfiguredPort(activeDataDir || resolveAppDataDir());
  if (latestConfiguredPort && latestConfiguredPort !== activePort) {
    activePort = latestConfiguredPort;
    refreshSystemTrayMenu();
  }
  const targetUrl = `http://127.0.0.1:${activePort}`;
  appendGuiLog('INFO', `Loading mainWindow URL: ${targetUrl}`);
  void mainWindow.loadURL(targetUrl).catch((err) => {
    appendGuiLog('ERR', `mainWindow.loadURL initial error: ${err?.message || err}`);
  });
}

function assertTrustedServerIpcSender(event) {
  try {
    const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
    const parsed = new URL(senderUrl);
    if (parsed.protocol !== 'http:') {
      throw new Error('Unauthorized IPC protocol');
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
      throw new Error('Unauthorized IPC host');
    }
    const dataDir = activeDataDir || resolveAppDataDir();
    const configured = String(resolveConfiguredPort(dataDir));
    const current = String(activePort || configured);
    const senderPort = String(parsed.port || '80');
    if (senderPort !== current && senderPort !== configured) {
      throw new Error('Unauthorized IPC port');
    }
  } catch {
    throw new Error('دسترسی IPC فقط برای رابط کاربری محلی سرور مجاز است.');
  }
}

ipcMain.handle('server:get-active-port', (event) => {
  assertTrustedServerIpcSender(event);
  const dataDir = activeDataDir || resolveAppDataDir();
  const latest = resolveConfiguredPort(dataDir);
  if (latest && latest !== activePort) {
    activePort = latest;
    refreshSystemTrayMenu();
  }
  return activePort;
});

ipcMain.handle('server:get-daemon-status', (event) => {
  assertTrustedServerIpcSender(event);
  const dataDir = activeDataDir || resolveAppDataDir();
  const latest = resolveConfiguredPort(dataDir);
  if (latest && latest !== activePort) {
    activePort = latest;
    refreshSystemTrayMenu();
  }
  return {
    activePort,
    activePgPort,
    isManagedByExternalDaemon,
    externalSupervisorPid: isExternalSupervisorRunning(dataDir),
  };
});

ipcMain.handle('server:restart-daemon', async (event) => {
  assertTrustedServerIpcSender(event);
  const dataDir = activeDataDir || resolveAppDataDir();
  const ok = await startCentralServer(dataDir, true);
  refreshSystemTrayMenu();
  if (ok && mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
  }
  return { success: ok, activePort };
});

ipcMain.handle('server:full-stop-all', async (event) => {
  assertTrustedServerIpcSender(event);
  explicitFullStop = true;
  isQuitting = true;
  setTimeout(() => app.quit(), 150);
  return { success: true };
});

ipcMain.handle('server:apply-new-port', async (event, rawNewPort) => {
  assertTrustedServerIpcSender(event);
  const portNum = Number(rawNewPort);
  if (!portNum || isNaN(portNum) || portNum < 1024 || portNum > 65535 || portNum === 5432 || portNum === 5439) {
    return { success: false, message: 'شماره پورت نامعتبر یا رزرو شده برای PostgreSQL است.' };
  }

  const ready = await waitForServerReady(portNum, 25);
  if (!ready) {
    return { success: false, message: `پورت ${portNum} هنوز آماده دریافت درخواست نیست.` };
  }

  activePort = portNum;
  refreshSystemTrayMenu();

  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
  }
  return { success: true, activePort };
});

ipcMain.handle('server:apply-hot-bundle-restart', async (event) => {
  assertTrustedServerIpcSender(event);
  try {
    const dataDir = activeDataDir || resolveAppDataDir();
    const ok = await startCentralServer(dataDir, true);
    refreshSystemTrayMenu();
    if (ok && mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
    }
    return { success: ok, activePort };
  } catch (err) {
    return { success: false, message: err?.message || 'خطا در راه‌اندازی مجدد هسته سرور پس از آپدیت' };
  }
});

ipcMain.handle('server:launch-installer-upgrade', async (event, rawInstallerPath) => {
  assertTrustedServerIpcSender(event);
  try {
    const dataDir = activeDataDir || resolveAppDataDir();
    const installersBaseDir = path.resolve(dataDir, 'updates', 'installers');
    const resolvedPath = path.resolve(String(rawInstallerPath || ''));

    if (!resolvedPath.startsWith(installersBaseDir + path.sep) || !resolvedPath.toLowerCase().endsWith('.exe')) {
      return { success: false, message: 'مسیر فایل نصاب آپدیت معتبر نیست.' };
    }
    if (!fs.existsSync(resolvedPath)) {
      return { success: false, message: 'فایل نصاب دانلودشده یافت نشد.' };
    }

    explicitFullStop = true;
    isQuitting = true;
    await stopExternalDaemonAndPostgres(dataDir);

    const child = spawn(resolvedPath, [], {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: false,
    });
    child.unref();

    setTimeout(() => {
      app.exit(0);
    }, 500);

    return { success: true };
  } catch (err) {
    explicitFullStop = false;
    isQuitting = false;
    return { success: false, message: err?.message || 'خطا در اجرای فایل نصاب جدید' };
  }
});

const ALLOWED_SERVER_PERMISSIONS = new Set([
  'notifications',
  'media',
  'audioCapture',
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
]);

function isTrustedServerOrigin(rawUrl) {
  try {
    if (!rawUrl || rawUrl === 'null') return false;
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return false;
    const dataDir = activeDataDir || resolveAppDataDir();
    const configured = String(resolveConfiguredPort(dataDir));
    const current = String(activePort || configured);
    const port = String(parsed.port || '80');
    return port === current || port === configured;
  } catch {
    return false;
  }
}

function configureServerSessionPermissions() {
  try {
    const sess = session.defaultSession;
    if (!sess) return;
    sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const candidateOrigin = details?.requestingUrl || webContents?.getURL?.() || '';
      const allowed = ALLOWED_SERVER_PERMISSIONS.has(permission) && isTrustedServerOrigin(candidateOrigin);
      callback(allowed);
    });
    sess.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      const candidateOrigin = requestingOrigin || webContents?.getURL?.() || '';
      return ALLOWED_SERVER_PERMISSIONS.has(permission) && isTrustedServerOrigin(candidateOrigin);
    });
  } catch (err) {
    appendGuiLog('ERR', `Failed to configure server session permissions: ${err?.message || err}`);
  }
}

ipcMain.handle('desktop:get-app-version', (event) => {
  assertTrustedServerIpcSender(event);
  return app.getVersion();
});

ipcMain.handle('desktop:show-notification', (event, payload) => {
  assertTrustedServerIpcSender(event);
  try {
    if (!Notification.isSupported()) {
      return { success: false, unsupported: true };
    }
    const title = String(payload?.title || 'AnbarMeh Enterprise Server').slice(0, 140);
    const body = String(payload?.body || '').slice(0, 400);
    const linkTab = typeof payload?.linkTab === 'string' ? payload.linkTab.slice(0, 64) : undefined;
    const metadata = payload?.metadata && typeof payload.metadata === 'object' ? payload.metadata : undefined;

    const notif = new Notification({
      title,
      body,
      icon: getAppIconPath(),
      silent: true,
    });

    notif.on('click', () => {
      revealMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:notification-clicked', { linkTab, metadata });
      }
    });

    notif.show();
    return { success: true };
  } catch (err) {
    return { success: false, message: err?.message || 'Notification failed' };
  }
});

function getSavedCredentialsFilePath() {
  const userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  return path.join(userDataDir, 'saved_credentials.enc');
}

ipcMain.handle('desktop:get-saved-credentials', (event) => {
  assertTrustedServerIpcSender(event);
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
      return { supported: false, saved: false };
    }
    const filePath = getSavedCredentialsFilePath();
    if (!fs.existsSync(filePath)) {
      return { supported: true, saved: false };
    }
    const encrypted = fs.readFileSync(filePath);
    if (!encrypted || encrypted.length === 0) {
      return { supported: true, saved: false };
    }
    const raw = safeStorage.decryptString(encrypted);
    const parsed = JSON.parse(raw);
    const username = typeof parsed?.username === 'string' ? parsed.username.trim().slice(0, 120) : '';
    const password = typeof parsed?.password === 'string' ? parsed.password.slice(0, 256) : '';
    if (!username) {
      return { supported: true, saved: false };
    }
    return { supported: true, saved: true, username, password };
  } catch {
    return { supported: true, saved: false };
  }
});

ipcMain.handle('desktop:save-credentials', (event, payload) => {
  assertTrustedServerIpcSender(event);
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
      return { success: false, unsupported: true };
    }
    const username = typeof payload?.username === 'string' ? payload.username.trim().slice(0, 120) : '';
    const password = typeof payload?.password === 'string' ? payload.password.slice(0, 256) : '';
    if (!username || !password) {
      return { success: false, message: 'نام کاربری و رمز عبور معتبر نیست.' };
    }
    const encrypted = safeStorage.encryptString(JSON.stringify({ username, password }));
    const filePath = getSavedCredentialsFilePath();
    fs.writeFileSync(filePath, encrypted, { mode: 0o600 });
    return { success: true };
  } catch {
    return { success: false, message: 'خطا در ذخیره‌سازی امن اطلاعات ورود.' };
  }
});

ipcMain.handle('desktop:clear-credentials', (event) => {
  assertTrustedServerIpcSender(event);
  try {
    const filePath = getSavedCredentialsFilePath();
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    return { success: true };
  } catch {
    return { success: false };
  }
});

if (gotTheLock) {
  app.whenReady()
    .then(async () => {
      if (process.platform === 'win32') {
        try {
          app.setAppUserModelId('com.anbarmeh.enterprise.server');
        } catch {}
      }
      configureServerSessionPermissions();

      const dataDir = resolveAppDataDir();
      activeDataDir = dataDir;
      appendGuiLog('INFO', `Electron GUI booting (packaged=${app.isPackaged}, dataDir=${dataDir}, execPath=${process.execPath})`);

      if (app.isPackaged && process.platform === 'win32') {
        // 24/7 Boot Daemon (AnbarMehEnterpriseServerDaemon) handles startup as SYSTEM;
        // do not auto-launch heavy Chromium GUI at every Windows Server RDP login.
        try {
          app.setLoginItemSettings({
            openAtLogin: false,
            args: ['--background'],
          });
        } catch {}
      }

      createSplashWindow();
      const serverStarted = await startCentralServer(dataDir);
      appendGuiLog('INFO', `startCentralServer finished: ok=${serverStarted} port=${activePort} pgPort=${activePgPort} externalDaemon=${isManagedByExternalDaemon}`);
      serverStartupFinished = true;

      createSystemTray();
      if (!startHiddenInTray) {
        createWindow(true);
      }

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createWindow(true);
        } else {
          mainWindow?.show();
        }
      });
    })
    .catch((err) => {
      serverStartupFinished = true;
      appendGuiLog('ERR', `Fatal startup error in app.whenReady(): ${err?.stack || err}`);
      try {
        if (splashWindow && !splashWindow.isDestroyed()) {
          splashWindow.close();
        }
      } catch {}
      splashWindow = null;
      dialog.showErrorBox(
        'AnbarMeh Enterprise Server — خطای راه‌اندازی',
        `اجرای پنجره سرور با خطا مواجه شد:\n${err?.message || err}\n\nفایل لاگ جهت بررسی:\n${getGuiLogFilePath() || ''}`
      );
    });
}

app.on('before-quit', () => {
  isQuitting = true;
  const dataDir = activeDataDir || resolveAppDataDir();
  // Only stop PostgreSQL/Daemon if user explicitly clicked "Full Stop" or running local dev mode without external daemon
  if (explicitFullStop || (!app.isPackaged && !isManagedByExternalDaemon)) {
    if (explicitFullStop) {
      void stopExternalDaemonAndPostgres(dataDir);
    } else {
      if (serverProcess) {
        try { serverProcess.kill('SIGTERM'); } catch {}
      }
      stopEmbeddedPostgresSync();
    }
  }
});

app.on('window-all-closed', () => {
  if (isQuitting && !mainWindow && process.platform !== 'darwin') {
    app.quit();
  }
});
