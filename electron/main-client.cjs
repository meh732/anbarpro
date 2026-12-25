const { app, BrowserWindow, Menu, ipcMain, globalShortcut, session, Notification, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');

let mainWindow = null;
let lastConnectionError = '';
let trustedOriginAppliedAtBoot = '';

const ALLOWED_APP_PERMISSIONS = new Set([
  'notifications',
  'media',
  'audioCapture',
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
]);

if (process.platform === 'win32') {
  try {
    app.setAppUserModelId('com.anbarmeh.enterprise.client');
  } catch {}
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

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '::1' || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function isPrivateOrInternalLanHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  if (isLoopbackHost(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  const m172 = h.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal')) return true;
  // Single-label corporate intranet hostname (e.g. http://erp-server:3033)
  if (!h.includes('.') && /^[a-z0-9-]+$/i.test(h)) return true;
  return false;
}

// Before app.whenReady(): mark ONLY the configured private/internal LAN HTTP server origin as a trusted secure context
// so Chromium enables Web Notifications, Clipboard, Camera barcode scanner, and WebCrypto seamlessly.
try {
  const bootCfg = readClientConfig();
  const bootOrigin = normalizeServerUrl(bootCfg.serverUrl);
  if (bootOrigin) {
    const parsedBoot = new URL(bootOrigin);
    if (parsedBoot.protocol === 'http:' && isPrivateOrInternalLanHost(parsedBoot.hostname)) {
      app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', parsedBoot.origin);
      trustedOriginAppliedAtBoot = parsedBoot.origin;
    }
  }
} catch {}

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

function isTrustedOriginForPermissions(rawOrigin) {
  try {
    if (!rawOrigin || rawOrigin === 'null') return false;
    const parsed = new URL(rawOrigin);
    const saved = normalizeServerUrl(readClientConfig().serverUrl);
    return Boolean(saved && parsed.origin === saved);
  } catch {
    return false;
  }
}

function configureClientSessionPermissions() {
  try {
    const sess = session.defaultSession;
    if (!sess) return;
    sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const candidateOrigin = details?.requestingUrl || webContents?.getURL?.() || '';
      const allowed = ALLOWED_APP_PERMISSIONS.has(permission) && isTrustedOriginForPermissions(candidateOrigin);
      callback(allowed);
    });
    sess.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      const candidateOrigin = requestingOrigin || webContents?.getURL?.() || '';
      return ALLOWED_APP_PERMISSIONS.has(permission) && isTrustedOriginForPermissions(candidateOrigin);
    });
  } catch (err) {
    console.error('[AnbarMeh Client] Failed to configure session permissions:', err);
  }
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
                  version: json.appVersion || json.version || 'Enterprise',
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
    backgroundColor: '#0f172a',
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

function downloadFileFromTrustedServer(targetUrl, destPath) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const fileStream = fs.createWriteStream(destPath);
    let totalBytes = 0;

    const req = client.get(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        timeout: 180000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          fileStream.close(() => {
            try { fs.unlinkSync(destPath); } catch {}
            reject(new Error(`خطا در دانلود فایل آپدیت از سرور (کد ${res.statusCode || 'نامشخص'}).`));
          });
          return;
        }
        res.on('data', (chunk) => {
          totalBytes += chunk.length;
        });
        res.pipe(fileStream);
        fileStream.on('finish', () => {
          fileStream.close(() => resolve(totalBytes));
        });
        fileStream.on('error', (err) => {
          try { fs.unlinkSync(destPath); } catch {}
          reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('زمان دانلود فایل آپدیت به پایان رسید.'));
    });

    req.on('error', (err) => {
      try { fs.unlinkSync(destPath); } catch {}
      reject(err);
    });
  });
}

ipcMain.handle('desktop:get-app-version', (event) => {
  assertTrustedClientIpcSender(event);
  return app.getVersion();
});

ipcMain.handle('desktop:show-notification', (event, payload) => {
  assertTrustedClientIpcSender(event);
  try {
    if (!Notification.isSupported()) {
      return { success: false, unsupported: true };
    }
    const title = String(payload?.title || 'AnbarMeh Enterprise').slice(0, 140);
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
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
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
  assertTrustedClientIpcSender(event);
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
  assertTrustedClientIpcSender(event);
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
  assertTrustedClientIpcSender(event);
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

ipcMain.handle('client:get-config', (event) => {
  assertTrustedClientIpcSender(event);
  const cfg = readClientConfig();
  return {
    serverUrl: cfg.serverUrl || '',
    lastError: lastConnectionError,
    appVersion: app.getVersion(),
    trustedOriginAppliedAtBoot,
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

  // If connecting to a new internal LAN HTTP origin that wasn't registered before app.whenReady(),
  // relaunch cleanly once so Chromium marks that exact origin as a trusted secure context.
  const parsedNext = new URL(check.normalizedUrl);
  if (
    parsedNext.protocol === 'http:' &&
    !isLoopbackHost(parsedNext.hostname) &&
    isPrivateOrInternalLanHost(parsedNext.hostname) &&
    parsedNext.origin !== trustedOriginAppliedAtBoot
  ) {
    app.relaunch();
    setTimeout(() => app.exit(0), 120);
    return { success: true, serverUrl: check.normalizedUrl, relaunching: true };
  }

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

ipcMain.handle('client:download-and-install-update', async (event, rawDownloadUrl) => {
  assertTrustedClientIpcSender(event);
  try {
    const savedOrigin = normalizeServerUrl(readClientConfig().serverUrl);
    if (!savedOrigin) {
      return { success: false, message: 'آدرس سرور مرکزی تنظیم نشده است.' };
    }
    const targetUrl = new URL(String(rawDownloadUrl || ''), savedOrigin);
    if (targetUrl.origin !== savedOrigin) {
      return { success: false, message: 'دانلود آپدیت فقط از همان سرور مرکزی مجاز است.' };
    }
    if (!targetUrl.pathname.startsWith('/api/client-releases/download/')) {
      return { success: false, message: 'مسیر فایل آپدیت نامعتبر است.' };
    }
    const rawFileName = decodeURIComponent(path.basename(targetUrl.pathname));
    if (!rawFileName || rawFileName.includes('..') || !/\.(exe|msi)$/i.test(rawFileName)) {
      return { success: false, message: 'پسوند فایل نصاب آپدیت مجاز نیست.' };
    }

    const tempUpdatesDir = path.join(app.getPath('temp'), 'anbarmeh-client-updates');
    fs.mkdirSync(tempUpdatesDir, { recursive: true });
    const safeFileName = rawFileName.replace(/[^a-zA-Z0-9._\- ]/g, '_');
    const destPath = path.join(tempUpdatesDir, safeFileName);

    const bytes = await downloadFileFromTrustedServer(targetUrl.toString(), destPath);
    if (bytes < 100 * 1024) {
      try { fs.unlinkSync(destPath); } catch {}
      return { success: false, message: 'حجم فایل دانلودشده معتبر نیست.' };
    }

    const child = spawn(destPath, [], {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: false,
    });
    child.unref();

    setTimeout(() => {
      app.exit(0);
    }, 500);

    return { success: true, downloadedBytes: bytes, fileName: safeFileName };
  } catch (err) {
    return { success: false, message: err?.message || 'خطا در دانلود یا اجرای فایل آپدیت کلاینت.' };
  }
});

app.whenReady().then(async () => {
  configureClientSessionPermissions();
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
