const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');

let mainWindow = null;
let splashWindow = null;
let tray = null;
let serverProcess = null;
let isQuitting = false;
let activePort = 3000;
let activePgPort = null;
let activeDataDir = null;
let embeddedPgBinDir = null;
let embeddedPgDataDir = null;

// Enforce single instance so duplicate central servers are never spawned
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function resolveAppDataDir() {
  if (process.env.DATA_DIR) {
    return path.resolve(process.env.DATA_DIR);
  }
  const exeDir = path.dirname(process.execPath);
  const portableData = path.join(exeDir, 'data');
  if (app.isPackaged && fs.existsSync(portableData)) {
    return portableData;
  }
  if (app.isPackaged) {
    const userDataDir = path.join(app.getPath('userData'), 'data');
    fs.mkdirSync(userDataDir, { recursive: true });
    return userDataDir;
  }
  const devData = path.resolve(__dirname, '..', 'data');
  fs.mkdirSync(devData, { recursive: true });
  return devData;
}

function resolveConfiguredPort(dataDir) {
  try {
    const cfgPath = path.join(dataDir, 'server_node_config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      const p = Number(parsed?.configuredPort);
      if (!isNaN(p) && p >= 1024 && p <= 65535) {
        return p;
      }
    }
  } catch {}
  return 3000;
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
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function pickAvailablePostgresPort(preferredPort = 5432) {
  const candidates = [preferredPort, 5439, 5440, 5441, 5442, 5443];
  for (const p of candidates) {
    if (await isLocalTcpPortFree(p)) return p;
  }
  return preferredPort;
}

function runCommandAsync(exePath, args, extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(
      exePath,
      args,
      {
        env: { ...process.env, ...extraEnv },
        windowsHide: true,
        timeout: 60000,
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
 *   - All clients connect exclusively through the Node.js Express Backend API (Port 3000).
 */
async function ensureEmbeddedPostgresReady(dataDir) {
  const pgBin = resolveBundledPostgresBinDir();
  if (!pgBin) {
    // Fallback: if external system PostgreSQL Windows service exists, ensure it's running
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
  const initdbExe = path.join(pgBin, `initdb${ext}`);
  const pgCtlExe = path.join(pgBin, `pg_ctl${ext}`);
  const psqlExe = path.join(pgBin, `psql${ext}`);

  const pgDataDir = path.join(dataDir, 'pgdata');
  const pgLogFile = path.join(dataDir, 'postgres.log');
  const pgConfigFile = path.join(dataDir, 'postgres_config.json');

  embeddedPgBinDir = pgBin;
  embeddedPgDataDir = pgDataDir;

  // Read existing config if already initialized
  let existingCfg = null;
  if (fs.existsSync(pgConfigFile)) {
    try {
      existingCfg = JSON.parse(fs.readFileSync(pgConfigFile, 'utf-8'));
    } catch {}
  }

  // If user explicitly connected to a custom external PostgreSQL server, respect their config
  if (existingCfg && existingCfg.enabled && existingCfg.managedByEmbeddedServer === false) {
    activePgPort = Number(existingCfg.port || 5432);
    return true;
  }

  const pgVersionFile = path.join(pgDataDir, 'PG_VERSION');
  const isFirstInit = !fs.existsSync(pgVersionFile);

  let pgUser = existingCfg?.user || 'anbarmeh_admin';
  let pgDatabase = existingCfg?.database || 'anbarmeh_erp';
  let pgPassword = existingCfg?.password || crypto.randomBytes(24).toString('hex');
  let pgPort = Number(existingCfg?.port || 0);

  if (isFirstInit) {
    updateSplashStatus('نصب و پیکربندی اولیه پایگاه داده PostgreSQL 16 (فقط یک‌بار)...');
    fs.mkdirSync(pgDataDir, { recursive: true });
    pgPort = await pickAvailablePostgresPort(5432);

    // Write temporary password file for initdb (never pass password via CLI args)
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
      ]);
      if (!initRes.ok) {
        console.error('[EmbeddedPG] initdb failed:', initRes.stderr || initRes.stdout);
        return false;
      }
    } finally {
      try {
        if (fs.existsSync(tmpPwFile)) fs.unlinkSync(tmpPwFile);
      } catch {}
    }

    // Strictly harden postgresql.conf (LOOPBACK 127.0.0.1 ONLY — NO LAN EXPOSURE!)
    const confPath = path.join(pgDataDir, 'postgresql.conf');
    const hardenedConf = [
      '',
      '# =========================================================================',
      '# AnbarMeh Enterprise Security Hardening — STRICT LOOPBACK ISOLATION',
      '# Clients MUST connect via Backend API (Port 3000), NEVER directly to PG.',
      '# =========================================================================',
      "listen_addresses = '127.0.0.1'",
      `port = ${pgPort}`,
      'max_connections = 100',
      'shared_buffers = 128MB',
      'effective_cache_size = 256MB',
      'wal_level = replica',
      'synchronous_commit = on',
      'logging_collector = off',
      "password_encryption = 'scram-sha-256'",
      '',
    ].join('\n');
    fs.appendFileSync(confPath, hardenedConf, 'utf-8');

    // Strictly harden pg_hba.conf (LOOPBACK 127.0.0.1 / ::1 ONLY with scram-sha-256)
    const hbaPath = path.join(pgDataDir, 'pg_hba.conf');
    const hardenedHba = [
      '# AnbarMeh Enterprise Security Policy — Loopback ONLY (NO LAN/Remote DB Connections)',
      'host    all             all             127.0.0.1/32            scram-sha-256',
      'host    all             all             ::1/128                 scram-sha-256',
      '',
    ].join('\n');
    fs.writeFileSync(hbaPath, hardenedHba, 'utf-8');
  } else {
    pgPort = pgPort || 5432;
  }

  activePgPort = pgPort;

  // Check if embedded PostgreSQL is already running
  const statusRes = await runCommandAsync(pgCtlExe, ['-D', pgDataDir, 'status']);
  if (!statusRes.ok) {
    updateSplashStatus(`در حال فعال‌سازی سرویس PostgreSQL 16 (پورت داخلی 127.0.0.1:${pgPort})...`);
    // Clean stale postmaster.pid if previous Windows shutdown was abrupt
    const pidFile = path.join(pgDataDir, 'postmaster.pid');
    if (fs.existsSync(pidFile) && (await isLocalTcpPortFree(pgPort))) {
      try {
        fs.unlinkSync(pidFile);
      } catch {}
    }
    const startRes = await runCommandAsync(pgCtlExe, [
      '-D', pgDataDir,
      '-l', pgLogFile,
      '-o', `-h 127.0.0.1 -p ${pgPort}`,
      '-w',
      '-t', '30',
      'start',
    ]);
    if (!startRes.ok) {
      console.error('[EmbeddedPG] pg_ctl start failed:', startRes.stderr || startRes.stdout);
      return false;
    }
  }

  // Ensure database anbarmeh_erp exists
  updateSplashStatus('در حال بررسی و اتصال خودکار به دیتابیس anbarmeh_erp...');
  const checkDbRes = await runCommandAsync(
    psqlExe,
    ['-h', '127.0.0.1', '-p', String(pgPort), '-U', pgUser, '-d', 'postgres', '-tAc', `SELECT 1 FROM pg_database WHERE datname='${pgDatabase}'`],
    { PGPASSWORD: pgPassword }
  );
  if (checkDbRes.ok && checkDbRes.stdout.trim() !== '1') {
    await runCommandAsync(
      psqlExe,
      ['-h', '127.0.0.1', '-p', String(pgPort), '-U', pgUser, '-d', 'postgres', '-c', `CREATE DATABASE ${pgDatabase} ENCODING 'UTF8';`],
      { PGPASSWORD: pgPassword }
    );
  }

  // Persist postgres_config.json automatically so dist/server.cjs connects seamlessly on boot
  const configPayload = {
    enabled: true,
    host: '127.0.0.1',
    port: pgPort,
    database: pgDatabase,
    user: pgUser,
    password: pgPassword,
    ssl: false,
    managedByEmbeddedServer: true,
  };
  fs.writeFileSync(pgConfigFile, JSON.stringify(configPayload, null, 2), { encoding: 'utf-8', mode: 0o600 });
  console.log(`[EmbeddedPG] PostgreSQL 16 active on 127.0.0.1:${pgPort} (Database: ${pgDatabase}, Loopback-Only Hardened)`);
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
  } catch {
    // Ignore if already stopped
  }
}

function checkHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: 800 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForServerReady(port, maxAttempts = 50) {
  for (let i = 0; i < maxAttempts; i++) {
    if (await checkHealth(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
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
    try {
      proc.kill('SIGTERM');
    } catch {
      done();
    }
    setTimeout(() => {
      try {
        if (!proc.killed) proc.kill('SIGKILL');
      } catch {}
      done();
    }, 3500);
  });
}

async function startCentralServer(dataDir, forceRestart = false) {
  activeDataDir = dataDir;
  activePort = resolveConfiguredPort(dataDir);

  if (forceRestart) {
    await stopCentralServerProcess();
  } else if (await checkHealth(activePort)) {
    return true;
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

  let earlyExitCode = null;
  const spawnedProc = spawn(process.execPath, [serverPath], {
    cwd: resolved.isOverride ? path.dirname(resolveBundledServerPath()) : path.dirname(path.dirname(serverPath)),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(activePort),
      DATA_DIR: dataDir,
    },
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
  const candidates = [
    path.join(__dirname, '..', 'public', 'favicon.ico'),
    path.join(__dirname, '..', 'src-tauri', 'icons', 'icon.ico'),
    path.join(process.resourcesPath || '', 'public', 'favicon.ico'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || undefined;
}

function createSplashWindow() {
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
    },
  });
  splashWindow.loadFile(path.join(__dirname, 'server-splash.html')).catch(() => {});
}

function refreshSystemTrayMenu() {
  if (!tray) return;
  tray.setToolTip(`AnbarMeh Enterprise Server (API Port ${activePort})`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'باز کردن پنل سرور انبارمه (Open AnbarMeh Server)',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: `Backend API فعال روی پورت ${activePort} (در دسترس شبکه LAN)`,
      enabled: false,
    },
    {
      label: activePgPort
        ? `PostgreSQL 16 فعال روی 127.0.0.1:${activePgPort} (ایزوله و امن)`
        : 'موتور پایگاه داده: SQLite WAL (آماده اتصال PostgreSQL)',
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'خروج کامل و توقف سرور + PostgreSQL (Quit Server)',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function createSystemTray() {
  const iconPath = getAppIconPath();
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon);
  refreshSystemTrayMenu();
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: 'AnbarMeh Enterprise Server — سرور مرکزی انبار، تولید و پروژه (PostgreSQL 16 + Backend API)',
    icon: getAppIconPath(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    mainWindow?.maximize();
    mainWindow?.show();
  });

  // Keep Central Server + PostgreSQL alive in System Tray when user clicks Close (X)
  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
}

ipcMain.handle('server:get-active-port', () => activePort);

ipcMain.handle('server:apply-new-port', async (_event, rawNewPort) => {
  const portNum = Number(rawNewPort);
  if (!portNum || isNaN(portNum) || portNum < 1024 || portNum > 65535 || portNum === 5432 || portNum === 5439) {
    return { success: false, message: 'شماره پورت نامعتبر یا رزرو شده برای PostgreSQL است.' };
  }

  // Wait briefly until the Express server binds the new port dynamically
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

ipcMain.handle('server:apply-hot-bundle-restart', async () => {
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

ipcMain.handle('server:launch-installer-upgrade', async (_event, rawInstallerPath) => {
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

    isQuitting = true;
    await stopCentralServerProcess();
    stopEmbeddedPostgresSync();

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
    isQuitting = false;
    return { success: false, message: err?.message || 'خطا در اجرای فایل نصاب جدید' };
  }
});

app.whenReady().then(async () => {
  const dataDir = resolveAppDataDir();
  activeDataDir = dataDir;
  createSplashWindow();
  await ensureEmbeddedPostgresReady(dataDir);
  await startCentralServer(dataDir);
  createSystemTray();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      mainWindow?.show();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  if (serverProcess) {
    try {
      serverProcess.kill('SIGTERM');
    } catch {}
  }
  stopEmbeddedPostgresSync();
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit();
  }
});
