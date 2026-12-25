import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import {
  Lock,
  User as UserIcon,
  LogIn,
  Key,
  Eye,
  EyeOff,
  ShieldCheck,
  AlertCircle,
  Globe,
  Network,
  Server,
  Palette,
  Trash2,
  Layers,
  ScanBarcode,
  FileCheck2,
} from 'lucide-react';
import { getAccountLockoutStatus, normalizeUsername } from '../utils/security';
import { PWAInstallPrompt } from './PWAInstallPrompt';
import { ServerClientSetupModal } from './ServerClientSetupModal';
import { isDesktopAppRuntime, isElectronRuntime } from '../utils/hardwareLicense';

const SAVED_USERNAME_STORAGE_KEY = 'anbarmeh_saved_username';

interface ElectronCredentialsBridge {
  edition?: 'server' | 'client';
  getSavedCredentials?: () => Promise<{ supported?: boolean; saved?: boolean; username?: string; password?: string }>;
  saveCredentials?: (payload: { username: string; password: string }) => Promise<{ success?: boolean }>;
  clearCredentials?: () => Promise<{ success?: boolean }>;
  openServerSettings?: () => Promise<void> | void;
}

export const LoginView: React.FC = () => {
  const { login, companyName, language, setLanguage, serverUrl, liteMode, setLiteMode } = useApp();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberCredentials, setRememberCredentials] = useState(false);
  const [hasStoredDesktopCreds, setHasStoredDesktopCreds] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [lockoutTimer, setLockoutTimer] = useState<number>(0);
  const [showNetworkModal, setShowNetworkModal] = useState(false);

  const isFa = language === 'fa';
  const isDesktop = isDesktopAppRuntime();
  const isElectron = isElectronRuntime();
  const elBridge: ElectronCredentialsBridge | null =
    typeof window !== 'undefined' ? (window as any).__ANBARMEH_ELECTRON__ || null : null;
  const canEncryptPassword = Boolean(isElectron && typeof elBridge?.getSavedCredentials === 'function');

  // Load saved credentials securely (DPAPI encrypted in Electron, username-only in browsers)
  useEffect(() => {
    let active = true;
    const loadSaved = async () => {
      if (canEncryptPassword && elBridge?.getSavedCredentials) {
        try {
          const res = await elBridge.getSavedCredentials();
          if (!active) return;
          if (res?.saved && res.username) {
            setUsername(res.username);
            setPassword(res.password || '');
            setRememberCredentials(true);
            setHasStoredDesktopCreds(true);
            return;
          }
        } catch {}
      }
      try {
        const storedUser = localStorage.getItem(SAVED_USERNAME_STORAGE_KEY);
        if (storedUser && active) {
          setUsername(storedUser);
          setRememberCredentials(true);
        }
      } catch {}
    };
    void loadSaved();
    return () => {
      active = false;
    };
  }, [canEncryptPassword]);

  // Check lockout status on username change
  useEffect(() => {
    if (!username.trim()) {
      setLockoutTimer(0);
      return;
    }
    const status = getAccountLockoutStatus(normalizeUsername(username));
    setLockoutTimer(status.isLocked ? status.remainingSeconds : 0);
  }, [username]);

  // Countdown timer for lockout
  useEffect(() => {
    if (lockoutTimer <= 0) return;
    const interval = setInterval(() => {
      setLockoutTimer((prev) => {
        if (prev <= 1) {
          setErrorMessage('');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [lockoutTimer]);

  const handleClearSavedCredentials = async () => {
    setUsername('');
    setPassword('');
    setRememberCredentials(false);
    setHasStoredDesktopCreds(false);
    try {
      localStorage.removeItem(SAVED_USERNAME_STORAGE_KEY);
    } catch {}
    if (canEncryptPassword && elBridge?.clearCredentials) {
      await elBridge.clearCredentials().catch(() => {});
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = username.trim();
    if (!cleanUser) {
      setErrorMessage(isFa ? 'لطفاً نام کاربری خود را وارد کنید.' : 'Please enter your username.');
      return;
    }
    if (!password) {
      setErrorMessage(isFa ? 'لطفاً رمز عبور را وارد کنید.' : 'Please enter your password.');
      return;
    }

    if (lockoutTimer > 0) {
      setErrorMessage(
        isFa
          ? `حساب کاربری به دلیل تلاش‌های ناموفق متوالی موقتاً قفل است. لطفاً ${lockoutTimer} ثانیه صبر کنید.`
          : `Account temporarily locked. Please wait ${lockoutTimer} seconds.`
      );
      return;
    }

    setLoading(true);
    setErrorMessage('');

    const res = await login(cleanUser, password);
    setLoading(false);

    if (res.success) {
      if (canEncryptPassword && elBridge?.saveCredentials && elBridge?.clearCredentials) {
        if (rememberCredentials) {
          const savedRes = await elBridge.saveCredentials({ username: cleanUser, password }).catch(() => null);
          setHasStoredDesktopCreds(Boolean(savedRes?.success));
        } else {
          await elBridge.clearCredentials().catch(() => {});
          setHasStoredDesktopCreds(false);
        }
      }
      // Never store plaintext password in localStorage; keep username only when remembered
      try {
        if (rememberCredentials) {
          localStorage.setItem(SAVED_USERNAME_STORAGE_KEY, cleanUser);
        } else {
          localStorage.removeItem(SAVED_USERNAME_STORAGE_KEY);
        }
      } catch {}
      return;
    }

    setErrorMessage(res.message);
    const status = getAccountLockoutStatus(normalizeUsername(cleanUser));
    if (status.isLocked) {
      setLockoutTimer(status.remainingSeconds);
    }
  };

  const handleOpenNetworkSettings = () => {
    if (elBridge?.edition === 'client' && typeof elBridge.openServerSettings === 'function') {
      void elBridge.openServerSettings();
      return;
    }
    setShowNetworkModal(true);
  };

  return (
    <div
      className="min-h-screen w-full flex flex-col font-vazir transition-colors duration-200"
      style={{
        backgroundColor: 'var(--erp-canvas)',
        color: 'var(--erp-ink)',
      }}
      dir={isFa ? 'rtl' : 'ltr'}
    >
      {/* Top Utility Bar */}
      <header
        className="w-full border-b px-4 sm:px-6 lg:px-8 py-3"
        style={{
          backgroundColor: 'var(--erp-surface)',
          borderColor: 'var(--erp-border)',
        }}
      >
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-lg border p-1 flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--erp-canvas)',
                borderColor: 'var(--erp-border)',
              }}
            >
              <img src="/app-logo.png" alt="AnbarMeh" className="w-full h-full object-contain" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-sm sm:text-base tracking-tight truncate" style={{ color: 'var(--erp-ink)' }}>
                  {isFa ? 'سامانه انبار‌مه' : 'AnbarMeh ERP'}
                </h1>
                <span className="text-[11px] font-mono hidden sm:inline shrink-0" style={{ color: 'var(--erp-ink-muted)' }}>
                  v2.5
                </span>
              </div>
              {companyName && (
                <p className="text-[11px] truncate hidden sm:block" style={{ color: 'var(--erp-ink-muted)' }}>
                  {companyName}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLiteMode(!liteMode)}
              className="min-h-[38px] px-2.5 sm:px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--erp-surface-subtle)',
                borderColor: 'var(--erp-border)',
                color: 'var(--erp-ink-soft)',
              }}
              title={isFa ? 'تغییر ظاهر بین تم استاندارد و تم ساده' : 'Switch theme'}
            >
              <Palette className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--erp-accent)' }} />
              <span className="hidden sm:inline">{liteMode ? (isFa ? 'تم ساده' : 'Simple') : (isFa ? 'تم استاندارد' : 'Standard')}</span>
            </button>

            <button
              type="button"
              onClick={handleOpenNetworkSettings}
              className="min-h-[38px] px-2.5 sm:px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--erp-surface-subtle)',
                borderColor: 'var(--erp-border)',
                color: 'var(--erp-ink-soft)',
              }}
            >
              <Network className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--erp-accent)' }} />
              <span className="hidden md:inline">
                {elBridge?.edition === 'client'
                  ? isFa
                    ? 'تنظیم سرور'
                    : 'Server URL'
                  : isFa
                  ? 'شبکه و لایسنس'
                  : 'Network'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setLanguage(language === 'fa' ? 'en' : 'fa')}
              className="min-h-[38px] px-2.5 sm:px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--erp-surface-subtle)',
                borderColor: 'var(--erp-border)',
                color: 'var(--erp-ink-soft)',
              }}
            >
              <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--erp-accent)' }} />
              <span>{isFa ? 'EN' : 'فا'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Split Card Content */}
      <main className="flex-1 flex items-center justify-center p-4 sm:p-6 lg:p-8">
        <div
          className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 items-stretch rounded-2xl border overflow-hidden"
          style={{
            backgroundColor: 'var(--erp-surface)',
            borderColor: 'var(--erp-border)',
            boxShadow: liteMode ? 'none' : '0 14px 36px -18px rgba(15, 34, 46, 0.22)',
          }}
        >
          {/* Brand & Capabilities Panel (Desktop) */}
          <section
            className="hidden lg:flex lg:col-span-5 flex-col justify-between p-8 border-l"
            style={
              liteMode
                ? {
                    backgroundColor: 'var(--erp-surface-subtle)',
                    borderColor: 'var(--erp-border)',
                    color: 'var(--erp-ink)',
                  }
                : {
                    backgroundColor: 'var(--erp-sidebar-bg)',
                    borderColor: 'var(--erp-sidebar-border)',
                    color: 'var(--erp-sidebar-ink)',
                  }
            }
          >
            <div>
              <div className="flex items-center gap-3 mb-7">
                <div
                  className="w-11 h-11 rounded-xl p-1.5 flex items-center justify-center shrink-0 border"
                  style={
                    liteMode
                      ? { backgroundColor: '#ffffff', borderColor: 'var(--erp-border)' }
                      : { backgroundColor: 'rgba(255,255,255,0.08)', borderColor: 'rgba(255,255,255,0.14)' }
                  }
                >
                  <img src="/app-logo.png" alt="AnbarMeh" className="w-full h-full object-contain" />
                </div>
                <div>
                  <h2 className="text-lg font-bold tracking-tight" style={{ color: liteMode ? 'var(--erp-ink)' : '#ffffff' }}>
                    {companyName || (isFa ? 'سامانه جامع انبار‌مه' : 'AnbarMeh ERP')}
                  </h2>
                  <p className="text-xs mt-0.5" style={{ color: liteMode ? 'var(--erp-ink-muted)' : 'var(--erp-sidebar-muted)' }}>
                    {isFa ? 'مدیریت انبار، بارکد، پروژه‌ها و تولید' : 'Inventory, Barcode & Production Suite'}
                  </p>
                </div>
              </div>

              <div className="space-y-5 mt-6">
                <div className="flex items-start gap-3">
                  <ScanBarcode className="w-5 h-5 shrink-0 mt-0.5" style={{ color: liteMode ? 'var(--erp-accent)' : '#5eead4' }} />
                  <div>
                    <div className="text-sm font-semibold" style={{ color: liteMode ? 'var(--erp-ink)' : '#f1f5f9' }}>
                      {isFa ? 'کنترل دقیق موجودی و بارکد' : 'Barcode & Stock Accuracy'}
                    </div>
                    <p className="text-xs mt-0.5 leading-relaxed" style={{ color: liteMode ? 'var(--erp-ink-muted)' : 'var(--erp-sidebar-muted)' }}>
                      {isFa
                        ? 'ثبت رسید، حواله، انتقال دو مرحله‌ای، کاردکس و چاپ برچسب با سرعت بالا بدون نیاز به اینترنت.'
                        : 'Fast receipts, transfers, cycle counts and label printing on your local network.'}
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Layers className="w-5 h-5 shrink-0 mt-0.5" style={{ color: liteMode ? 'var(--erp-accent)' : '#5eead4' }} />
                  <div>
                    <div className="text-sm font-semibold" style={{ color: liteMode ? 'var(--erp-ink)' : '#f1f5f9' }}>
                      {isFa ? 'پایش مراحل و زیرمراحل پروژه‌ها' : 'Stage & Sub-stage Tracking'}
                    </div>
                    <p className="text-xs mt-0.5 leading-relaxed" style={{ color: liteMode ? 'var(--erp-ink-muted)' : 'var(--erp-sidebar-muted)' }}>
                      {isFa
                        ? 'به‌روزرسانی خودکار پیشرفت تولید، تحویل مواد و تکمیل مراحل با ارتباط مستقیم به انبار.'
                        : 'Automatic progress rollups tied to material handovers and production outputs.'}
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <FileCheck2 className="w-5 h-5 shrink-0 mt-0.5" style={{ color: liteMode ? 'var(--erp-accent)' : '#5eead4' }} />
                  <div>
                    <div className="text-sm font-semibold" style={{ color: liteMode ? 'var(--erp-ink)' : '#f1f5f9' }}>
                      {isFa ? 'کاملاً آفلاین در شبکه داخلی' : '100% Local LAN Ready'}
                    </div>
                    <p className="text-xs mt-0.5 leading-relaxed" style={{ color: liteMode ? 'var(--erp-ink-muted)' : 'var(--erp-sidebar-muted)' }}>
                      {isFa
                        ? 'تمامی فونت‌ها، منابع، دیتابیس و پشتیبان‌گیری بدون وابستگی به اینترنت بین‌الملل اجرا می‌شوند.'
                        : 'All fonts, database operations and backups work fully offline without external dependencies.'}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div
              className="pt-5 mt-8 border-t flex items-center justify-between text-xs"
              style={{
                borderColor: liteMode ? 'var(--erp-border)' : 'rgba(255,255,255,0.1)',
                color: liteMode ? 'var(--erp-ink-muted)' : 'var(--erp-sidebar-muted)',
              }}
            >
              <span className="flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate max-w-[180px]" dir="ltr">
                  {serverUrl || (isFa ? 'Local Central DB' : 'Local Central DB')}
                </span>
              </span>
              <span className="font-mono text-[11px]">© 2026</span>
            </div>
          </section>

          {/* Sign-In Form Panel */}
          <section className="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-center">
            <div className="max-w-md w-full mx-auto">
              <div className="mb-6">
                <h2 className="text-xl sm:text-2xl font-bold tracking-tight" style={{ color: 'var(--erp-ink)' }}>
                  {isFa ? 'ورود به حساب کاربری' : 'Sign in to your account'}
                </h2>
                <p className="text-xs sm:text-sm mt-1.5" style={{ color: 'var(--erp-ink-muted)' }}>
                  {isFa ? 'نام کاربری و رمز عبور سازمانی خود را وارد کنید.' : 'Enter your organizational username and password.'}
                </p>
              </div>

              {/* Lockout Notice */}
              {lockoutTimer > 0 && (
                <div className="mb-4 p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-amber-900 text-xs flex items-center gap-2.5">
                  <Lock className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    {isFa
                      ? `حساب موقتاً قفل شده است. لطفاً ${lockoutTimer} ثانیه دیگر تلاش کنید.`
                      : `Account temporarily locked. Retry in ${lockoutTimer}s.`}
                  </span>
                </div>
              )}

              {/* Error Banner */}
              {errorMessage && lockoutTimer === 0 && (
                <div className="mb-4 p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{errorMessage}</span>
                </div>
              )}

              <form onSubmit={handleLoginSubmit} className="space-y-4">
                <div>
                  <label htmlFor="login-username" className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--erp-ink-soft)' }}>
                    {isFa ? 'نام کاربری' : 'Username'}
                  </label>
                  <div className="relative">
                    <UserIcon
                      className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      style={{ color: 'var(--erp-ink-muted)' }}
                    />
                    <input
                      id="login-username"
                      name="username"
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={isFa ? 'admin' : 'admin'}
                      className="w-full min-h-[44px] pr-10 pl-3 py-2.5 rounded-xl border text-sm font-mono focus:outline-none focus:ring-2 transition-shadow"
                      style={{
                        backgroundColor: 'var(--erp-surface-subtle)',
                        borderColor: 'var(--erp-border-strong)',
                        color: 'var(--erp-ink)',
                      }}
                      dir="ltr"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--erp-ink-soft)' }}>
                    {isFa ? 'رمز عبور' : 'Password'}
                  </label>
                  <div className="relative">
                    <Key
                      className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      style={{ color: 'var(--erp-ink-muted)' }}
                    />
                    <input
                      id="login-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full min-h-[44px] pr-10 pl-11 py-2.5 rounded-xl border text-sm font-mono focus:outline-none focus:ring-2 transition-shadow"
                      style={{
                        backgroundColor: 'var(--erp-surface-subtle)',
                        borderColor: 'var(--erp-border-strong)',
                        color: 'var(--erp-ink)',
                      }}
                      dir="ltr"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute left-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg cursor-pointer hover:bg-slate-200/60 transition-colors"
                      style={{ color: 'var(--erp-ink-muted)' }}
                      aria-label={showPassword ? (isFa ? 'مخفی کردن رمز' : 'Hide password') : isFa ? 'نمایش رمز' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Remember Credentials Option */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer select-none min-h-[32px]" style={{ color: 'var(--erp-ink-soft)' }}>
                    <input
                      type="checkbox"
                      checked={rememberCredentials}
                      onChange={(e) => setRememberCredentials(e.target.checked)}
                      className="w-4 h-4 rounded accent-[var(--erp-accent)] cursor-pointer"
                    />
                    <span>
                      {canEncryptPassword
                        ? isFa
                          ? 'ذخیره امن نام کاربری و رمز عبور در این سیستم'
                          : 'Save username & password securely'
                        : isFa
                        ? 'مرا به خاطر بسپار (ذخیره نام کاربری)'
                        : 'Remember username'}
                    </span>
                  </label>

                  {(hasStoredDesktopCreds || (!canEncryptPassword && rememberCredentials && username)) && (
                    <button
                      type="button"
                      onClick={() => void handleClearSavedCredentials()}
                      className="text-[11px] font-medium flex items-center gap-1 text-rose-700 hover:text-rose-800 cursor-pointer whitespace-nowrap"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>{isFa ? 'پاک کردن' : 'Clear'}</span>
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loading || lockoutTimer > 0}
                  className="w-full min-h-[46px] mt-1 font-semibold rounded-xl text-sm flex items-center justify-center gap-2 text-white cursor-pointer disabled:opacity-50 transition-opacity hover:opacity-95"
                  style={{ backgroundColor: 'var(--erp-accent)' }}
                >
                  {loading ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>
                      <LogIn className="w-4 h-4" />
                      <span>{isFa ? 'ورود به سامانه' : 'Sign In'}</span>
                    </>
                  )}
                </button>
              </form>

              <div className="mt-5 pt-4 border-t flex items-center justify-between gap-2 text-[11px]" style={{ borderColor: 'var(--erp-border)', color: 'var(--erp-ink-muted)' }}>
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--erp-accent)' }} />
                  <span>
                    {canEncryptPassword
                      ? isFa
                        ? 'رمزنگاری DPAPI ویندوز فعال است'
                        : 'Windows DPAPI vault active'
                      : isFa
                      ? 'نشست امضاشده و رمزنگاری Scrypt'
                      : 'Signed session & Scrypt auth'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleOpenNetworkSettings}
                  className="font-medium hover:underline cursor-pointer whitespace-nowrap"
                  style={{ color: 'var(--erp-accent-text)' }}
                >
                  {isFa ? 'تنظیمات اتصال' : 'Connection'}
                </button>
              </div>

              {/* PWA Mobile App Prompt — strictly hidden in Electron & Tauri desktop apps */}
              {!isDesktop && (
                <div className="mt-4 pt-4 border-t" style={{ borderColor: 'var(--erp-border)' }}>
                  <PWAInstallPrompt variant="login-widget" />
                </div>
              )}
            </div>
          </section>
        </div>
      </main>

      <ServerClientSetupModal
        isOpen={showNetworkModal}
        onClose={() => setShowNetworkModal(false)}
      />
    </div>
  );
};
