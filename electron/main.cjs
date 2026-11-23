const { app, BrowserWindow, Tray, Menu, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn, execFile } = require('child_process');

let mainWindow = null;
let tray = null;
let serverProcess = null;
let isQuitting = false;
let activePort = 3000;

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
  // When packaged as an installed Windows app, persist data safely under %APPDATA%\AnbarMeh Enterprise\data
  // (or alongside executable if a local `data` folder already exists in portable mode)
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

function resolveServerBundlePath() {
  const candidates = [
    path.join(__dirname, '..', 'dist', 'server.cjs'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'dist', 'server.cjs'),
    path.join(process.resourcesPath || '', 'dist', 'server.cjs'),
    path.join(path.dirname(process.execPath), 'dist', 'server.cjs'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function ensureLocalPostgresServiceStarted() {
  if (process.platform !== 'win32') return;
  // Non-blocking check: if PostgreSQL Windows service is installed but stopped, attempt to start it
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

async function waitForServerReady(port, maxAttempts = 40) {
  for (let i = 0; i < maxAttempts; i++) {
    if (await checkHealth(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function startCentralServer(dataDir) {
  activePort = resolveConfiguredPort(dataDir);

  // If central server is already running (e.g. background service), attach cleanly
  if (await checkHealth(activePort)) {
    return;
  }

  const serverPath = resolveServerBundlePath();
  if (!fs.existsSync(serverPath)) {
    dialog.showErrorBox(
      'AnbarMeh Enterprise Server',
      `فایل هسته سرور مرکزی یافت نشد:\n${serverPath}\nلطفاً ابتدا دستور npm run build را اجرا کنید.`
    );
    return;
  }

  // Use Electron's bundled Node runtime (ELECTRON_RUN_AS_NODE=1) so target Windows servers
  // do NOT need a separate Node.js installation!
  serverProcess = spawn(process.execPath, [serverPath], {
    cwd: path.dirname(path.dirname(serverPath)),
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

  serverProcess.stdout?.on('data', (chunk) => {
    console.log(`[CentralServer] ${String(chunk).trim()}`);
  });
  serverProcess.stderr?.on('data', (chunk) => {
    console.error(`[CentralServer:ERR] ${String(chunk).trim()}`);
  });

  serverProcess.on('exit', (code) => {
    serverProcess = null;
    if (!isQuitting && code !== 0) {
      // Auto-restart central server after 2s if it exited unexpectedly
      setTimeout(() => {
        if (!isQuitting) {
          void startCentralServer(dataDir);
        }
      }, 2000);
    }
  });

  await waitForServerReady(activePort, 40);
}

function getAppIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'public', 'favicon.ico'),
    path.join(__dirname, '..', 'src-tauri', 'icons', 'icon.ico'),
    path.join(process.resourcesPath || '', 'public', 'favicon.ico'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || undefined;
}

function createSystemTray(dataDir) {
  const iconPath = getAppIconPath();
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.setToolTip(`AnbarMeh Enterprise Central Server (Port ${activePort})`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'باز کردن پنل انبارمه (Open AnbarMeh)',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: `وضعیت سرور مرکزی: فعال روی پورت ${activePort}`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'خروج کامل و توقف سرور مرکزی (Quit Server)',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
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
    title: 'AnbarMeh Enterprise — سامانه یکپارچه مدیریت انبار، تولید و پروژه (نسخه سرور مرکزی)',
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
    mainWindow?.maximize();
    mainWindow?.show();
  });

  // Keep Central Server alive in System Tray when user clicks Close (X)
  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${activePort}`);
}

app.whenReady().then(async () => {
  const dataDir = resolveAppDataDir();
  ensureLocalPostgresServiceStarted();
  await startCentralServer(dataDir);
  createSystemTray(dataDir);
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
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit();
  }
});
