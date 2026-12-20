const { app, BrowserWindow, Menu, ipcMain, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

let mainWindow = null;
let lastConnectionError = '';

// Single instance lock for Client Edition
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

function getClientConfigPath() {
  const userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  return path.join(userDataDir, 'client_config.json');
}

function readClientConfig() {
  try {
    const p = getClientConfigPath();
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf-8'));
    }
  } catch {}
  return { serverUrl: '' };
}

function writeClientConfig(cfg) {
  try {
    const p = getClientConfigPath();
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf-8');
  } catch (err) {
    console.error('[AnbarMeh Client] Failed to save client_config.json:', err);
  }
}

function normalizeServerUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  return parsed.origin;
}

function pingBackendApi(serverUrl) {
  return new Promise((resolve) => {
    const normalized = normalizeServerUrl(serverUrl);
    if (!normalized) {
      return resolve({ success: false, message: 'فرمت آدرس سرور معتبر نیست. مثال صحیح: http://192.168.1.10:3000' });
    }

    const parsed = new URL(normalized);
    if (parsed.port === '5432' || parsed.port === '5439') {
      return resolve({
        success: false,
        message: 'اتصال مستقیم کلاینت به پورت دیتابیس PostgreSQL مجاز نیست. لطفاً پورت Backend API (پیش‌فرض 3000) را وارد کنید.',
      });
    }

    const healthUrl = new URL('/api/health', normalized);
    const client = healthUrl.protocol === 'https:' ? https : http;
    const startedAt = Date.now();

    const req = client.get(
      {
        hostname: healthUrl.hostname,
        port: healthUrl.port || (healthUrl.protocol === 'https:' ? 443 : 80),
        path: healthUrl.pathname,
        timeout: 4500,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          if (body.length < 32768) {
            body += String(chunk);
          } else {
            req.destroy();
          }
        });
        res.on('end', () => {
          const latencyMs = Date.now() - startedAt;
          if (res.statusCode === 200) {
            try {
              const json = JSON.parse(body);
              if (
                json &&
                json.status === 'ok' &&
                (json.service === 'AnbarMeh-Central-Server' ||
                  json.serverMode === 'centralized_multiuser' ||
                  json.app === 'AnbarMeh')
              ) {
                return resolve({
                  success: true,
                  normalizedUrl: normalized,
                  latencyMs,
                  version: json.version || 'Enterprise',
                });
              }
              if (json && json.status === 'ok') {
                return resolve({
                  success: false,
                  message: `سرویس فعال در آدرس ${normalized} متعلق به سامانه انبارمه نیست (یک نرم‌افزار دیگر از این پورت استفاده می‌کند). لطفاً پورت واقعی سرور انبارمه را وارد کنید.`,
                });
              }
            } catch {}
          }
          return resolve({
            success: false,
            message: `سرور مرکزی در آدرس ${normalized} پاسخ معتبر Backend API نداد (کد وضعیت: ${res.statusCode || 'نامشخص'}).`,
          });
        });
      }
    );

    req.on('error', () => {
      resolve({
        success: false,
        message: `عدم امکان اتصال به ${normalized}. مطمئن شوید برنامه «AnbarMeh Enterprise Server» روی سرور مرکزی روشن است و پورت API (3000) در فایروال باز می‌باشد.`,
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({
        success: false,
        message: `زمان پاسخ سرور (${normalized}) به پایان رسید. آدرس IP و اتصال شبکه LAN را بررسی کنید.`,
      });
    });
  });
}

function getAppIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'public', 'favicon.ico'),
    path.join(process.resourcesPath || '', 'public', 'favicon.ico'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || undefined;
}

function openConnectionScreen(errorMsg = '') {
  lastConnectionError = errorMsg || '';
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadFile(path.join(__dirname, 'client-connect.html')).catch(() => {});
}

function buildClientMenu() {
  const template = [
    {
      label: 'اتصال به سرور (Server)',
      submenu: [
        {
          label: 'تغییر آدرس سرور مرکزی (Ctrl+Shift+S)',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => openConnectionScreen(''),
        },
        {
          label: 'بارگذاری مجدد صفحه (Reload)',
          accelerator: 'F5',
          click: () => mainWindow?.reload(),
        },
        { type: 'separator' },
        {
          label: 'خروج (Quit)',
          accelerator: 'Alt+F4',
          click: () => app.quit(),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createClientWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    title: 'AnbarMeh Enterprise Client — کلاینت سامانه مدیریت انبار و تولید',
    icon: getAppIconPath(),
    autoHideMenuBar: false,
    show: false,
    backgroundColor: '#020617',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(__dirname, 'preload-client.cjs'),
    },
  });

  const isAllowedClientUrl = (rawUrl) => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'file:') {
        const expectedConnect = path.resolve(__dirname, 'client-connect.html').toLowerCase();
        const targetPath = path.resolve(decodeURIComponent(parsed.pathname.replace(/^\/([A-Za-z]:)/, '$1'))).toLowerCase();
        return targetPath === expectedConnect;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const saved = normalizeServerUrl(readClientConfig().serverUrl);
      return Boolean(saved && parsed.origin === saved);
    } catch {
      return false;
    }
  };

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isAllowedClientUrl(navigationUrl)) {
      event.preventDefault();
    }
  });

  buildClientMenu();

  mainWindow.once('ready-to-show', () => {
    mainWindow?.maximize();
    mainWindow?.show();
  });

  // If the remote server drops or fails to load, return cleanly to Server Connection screen
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _errorDesc, validatedURL) => {
    if (errorCode === -3) return; // aborted navigation
    if (validatedURL && /^https?:\/\//i.test(validatedURL)) {
      openConnectionScreen(`ارتباط با سرور مرکزی (${validatedURL}) قطع شد. لطفاً وضعیت سرور را بررسی یا آدرس جدید وارد کنید.`);
    }
  });

  const cfg = readClientConfig();
  if (cfg.serverUrl) {
    const check = await pingBackendApi(cfg.serverUrl);
    if (check.success) {
      mainWindow.loadURL(check.normalizedUrl);
      return;
    }
    openConnectionScreen(check.message);
    return;
  }

  // First launch: MANDATORY pre-login Server Connection setup screen
  openConnectionScreen('');
}

function assertTrustedClientIpcSender(event) {
  const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
  try {
    const parsed = new URL(senderUrl);
    if (parsed.protocol === 'file:') {
      const expectedConnect = path.resolve(__dirname, 'client-connect.html').toLowerCase();
      const targetPath = path.resolve(decodeURIComponent(parsed.pathname.replace(/^\/([A-Za-z]:)/, '$1'))).toLowerCase();
      if (targetPath === expectedConnect) return;
    }
    const saved = normalizeServerUrl(readClientConfig().serverUrl);
    if (saved && parsed.origin === saved) return;
  } catch {}
  throw new Error('Unauthorized client IPC origin');
}

ipcMain.handle('client:get-config', (event) => {
  assertTrustedClientIpcSender(event);
  const cfg = readClientConfig();
  return {
    serverUrl: cfg.serverUrl || '',
    lastError: lastConnectionError,
  };
});

ipcMain.handle('client:test-server', async (event, rawUrl) => {
  assertTrustedClientIpcSender(event);
  return pingBackendApi(rawUrl);
});

ipcMain.handle('client:save-and-connect', async (event, rawUrl) => {
  assertTrustedClientIpcSender(event);
  const check = await pingBackendApi(rawUrl);
  if (!check.success) {
    return check;
  }
  lastConnectionError = '';
  writeClientConfig({
    serverUrl: check.normalizedUrl,
    updatedAt: new Date().toISOString(),
  });
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(check.normalizedUrl);
  }
  return { success: true, serverUrl: check.normalizedUrl };
});

ipcMain.handle('client:open-settings', (event) => {
  assertTrustedClientIpcSender(event);
  openConnectionScreen('');
  return { ok: true };
});

app.whenReady().then(async () => {
  await createClientWindow();
  globalShortcut.register('CommandOrControl+Shift+S', () => {
    openConnectionScreen('');
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
