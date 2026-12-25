import React, { useState, useEffect } from 'react';
import {
  Smartphone,
  Download,
  Share2,
  PlusSquare,
  X,
  ShieldCheck,
  Copy,
  Check,
  LockOpen,
  Terminal,
  Sparkles,
} from 'lucide-react';
import { isDesktopAppRuntime, isInternalHttpContext } from '../utils/hardwareLicense';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

/**
 * Copies text safely in both HTTPS and plain HTTP LAN browser contexts.
 */
export async function copyTextSafely(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Generates a strictly validated Windows .bat helper that creates a Desktop shortcut
 * launching Chrome/Edge with --unsafely-treat-insecure-origin-as-secure for the exact internal LAN origin.
 */
function downloadWindowsSecureLanShortcutScript(origin: string): boolean {
  const safeOriginPattern = /^http:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?$/;
  if (!safeOriginPattern.test(origin)) return false;

  const hostPortLabel = origin.replace(/^http:\/\//i, '').replace(/[:.]/g, '_');
  const scriptLines = [
    '@echo off',
    'setlocal EnableExtensions',
    'title AnbarMeh - Enable Secure Internal Browser Mode',
    'echo.',
    'echo =====================================================================',
    'echo   AnbarMeh Enterprise - Secure Mode Shortcut for Internal HTTP LAN',
    `echo   Trusted Internal Origin: ${origin}`,
    'echo =====================================================================',
    'echo.',
    'set "BROWSER="',
    'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined BROWSER if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" set "BROWSER=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined BROWSER (',
    '  echo [ERROR] Google Chrome or Microsoft Edge was not found.',
    '  pause',
    '  exit /b 1',
    ')',
    'set "PROFILE_DIR=%LocalAppData%\\AnbarMeh-Web-Profile"',
    `set "TARGET_URL=${origin}"`,
    `set "ARGS=--unsafely-treat-insecure-origin-as-secure=${origin} --user-data-dir=""%PROFILE_DIR%"" --app=${origin}"`,
    'set "SHORTCUT=%USERPROFILE%\\Desktop\\AnbarMeh Web (Secure).lnk"',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut($env:SHORTCUT); $s.TargetPath = $env:BROWSER; $s.Arguments = '--unsafely-treat-insecure-origin-as-secure=${origin} --user-data-dir=\"' + $env:PROFILE_DIR + '\" --app=${origin}'; $s.WorkingDirectory = Split-Path $env:BROWSER; $s.Description = 'AnbarMeh Enterprise Web App (Secure LAN Mode)'; $s.Save()"`,
    'echo.',
    'echo [OK] Desktop shortcut created: AnbarMeh Web (Secure)',
    'echo Launching AnbarMeh in secure mode with notifications, camera & PWA...',
    `start "" "%BROWSER%" "--unsafely-treat-insecure-origin-as-secure=${origin}" "--user-data-dir=%PROFILE_DIR%" "--app=${origin}"`,
    'timeout /t 2 >nul',
    'exit /b 0',
  ];

  const blob = new Blob([scriptLines.join('\r\n') + '\r\n'], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Enable-AnbarMeh-Secure-${hostPortLabel}.bat`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/**
 * Shared 1–2 step Persian guide modal enabling secure-context features (Notifications, Camera, Clipboard, PWA)
 * on internal HTTP LAN origins in Chrome / Edge.
 */
export const SecureLanGuideModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const [copiedKey, setCopiedKey] = useState<'origin' | 'chrome' | 'edge' | null>(null);
  const [scriptDownloaded, setScriptDownloaded] = useState(false);

  const handleCopy = async (key: 'origin' | 'chrome' | 'edge', value: string) => {
    const ok = await copyTextSafely(value);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  const chromeFlag = 'chrome://flags/#unsafely-treat-insecure-origin-as-secure';
  const edgeFlag = 'edge://flags/#unsafely-treat-insecure-origin-as-secure';

  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4" dir="rtl">
      <div className="bg-slate-900 border border-slate-700/80 text-slate-100 rounded-2xl max-w-lg w-full p-5 sm:p-6 shadow-2xl relative animate-fadeIn">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 left-4 w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer"
          aria-label="بستن"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-xl bg-teal-600/20 border border-teal-400/40 flex items-center justify-center text-teal-300 shrink-0">
            <LockOpen className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-sm sm:text-base text-white">فعال‌سازی حالت امن مرورگر در شبکه داخلی (HTTP)</h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              با دو تأیید ساده، نوتیفیکیشن، دوربین بارکدخوان، کلیپ‌بورد و نصب PWA مثل HTTPS فعال می‌شوند
            </p>
          </div>
        </div>

        <div className="space-y-3 text-xs text-slate-300">
          {/* Option A: One-click Windows Shortcut */}
          <div className="p-3.5 rounded-xl bg-teal-950/50 border border-teal-500/35">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="font-bold text-teal-200 flex items-center gap-1.5">
                <Terminal className="w-4 h-4 text-teal-300" />
                روش سریع (ویندوز — یک کلیک):
              </span>
              {scriptDownloaded && <span className="text-[10px] text-emerald-300 font-bold">فایل دانلود شد</span>}
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed mb-2.5">
              فایل میان‌بر امن مخصوص آدرس داخلی زیر را دانلود و اجرا کنید تا آیکون اختصاصی روی دسکتاپ ساخته شود و مرورگر فقط همین سرور را امن بشناسد:
            </p>
            <button
              type="button"
              onClick={() => {
                const ok = downloadWindowsSecureLanShortcutScript(origin);
                if (ok) setScriptDownloaded(true);
              }}
              className="w-full py-2 px-3 bg-teal-600 hover:bg-teal-500 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>دانلود میان‌بر حالت امن برای {origin}</span>
            </button>
          </div>

          {/* Option B: Manual 2-step Chrome/Edge flag */}
          <div className="p-3.5 rounded-xl bg-slate-800/75 border border-slate-700/70 space-y-2.5">
            <div className="font-bold text-white">روش دستی (موبایل اندروید / ویندوز — ۲ مرحله):</div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-300">
                <span className="font-bold text-teal-300">۱.</span> یکی از آدرس‌های زیر را کپی و در نوار آدرس مرورگر باز کنید:
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy('chrome', chromeFlag)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-950 border border-slate-700 text-[11px] font-mono text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedKey === 'chrome' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-teal-300" />}
                  <span>کپی تنظیم Chrome</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy('edge', edgeFlag)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-950 border border-slate-700 text-[11px] font-mono text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedKey === 'edge' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-sky-300" />}
                  <span>کپی تنظیم Edge</span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-300 leading-relaxed">
                <span className="font-bold text-teal-300">۲.</span> آدرس سرور زیر را در کادر paste کرده، گزینه را روی <span className="font-mono text-emerald-300">Enabled</span> بگذارید و دکمه <span className="font-mono text-white">Relaunch</span> را بزنید:
              </div>
              <div className="flex items-center gap-2 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5">
                <code className="text-[11px] font-mono text-teal-300 truncate flex-1 text-left" dir="ltr">{origin}</code>
                <button
                  type="button"
                  onClick={() => handleCopy('origin', origin)}
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-white flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {copiedKey === 'origin' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedKey === 'origin' ? 'کپی شد' : 'کپی'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
          <span className="text-[10px] text-emerald-400 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>اعتماد فقط محدود به همین آدرس داخلی سرور خواهد بود</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-[var(--erp-accent)] hover:opacity-90 text-white font-bold rounded-xl text-xs cursor-pointer"
          >
            متوجه شدم
          </button>
        </div>
      </div>
    </div>
  );
};

export const PWAInstallPrompt: React.FC<{
  variant?: 'banner' | 'button' | 'card' | 'login-widget';
  className?: string;
}> = ({ variant = 'button', className = '' }) => {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [showSecureLanModal, setShowSecureLanModal] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const isDesktopApp = isDesktopAppRuntime();
  const isInsecureLan = isInternalHttpContext();

  useEffect(() => {
    if (isDesktopApp) {
      setIsInstalled(true);
      return;
    }

    // Check if running as standalone installed PWA
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true;

    if (isStandalone) {
      setIsInstalled(true);
      return;
    }

    const userAgent = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(userAgent));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [isDesktopApp]);

  // Never display PWA installation prompts inside native Windows Electron / Tauri apps
  if (isDesktopApp || isInstalled || dismissed) {
    return null;
  }

  const handleInstallClick = async () => {
    if (isInsecureLan && !isIOS && !deferredPrompt) {
      setShowSecureLanModal(true);
      return;
    }
    if (isIOS) {
      setShowGuideModal(true);
      return;
    }

    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setIsInstalled(true);
        setDeferredPrompt(null);
      }
    } else {
      setShowGuideModal(true);
    }
  };

  if (variant === 'banner') {
    return (
      <>
        <div className={`bg-[#102a36] text-white px-4 py-2.5 rounded-2xl shadow-lg border border-teal-500/30 flex items-center justify-between gap-3 animate-fadeIn ${className}`}>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-600/80 border border-teal-400/40 flex items-center justify-center text-white shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-bold flex items-center gap-1.5">
                <span>نصب نسخه وب‌اپ (PWA) انبار‌مه</span>
                {isInsecureLan ? (
                  <span className="text-[10px] bg-amber-500/20 text-amber-200 border border-amber-400/35 px-1.5 py-0.2 rounded">فعال‌سازی حالت امن HTTP</span>
                ) : (
                  <span className="text-[10px] bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 px-1.5 py-0.2 rounded">آفلاین و پرسرعت</span>
                )}
              </div>
              <p className="text-[11px] text-slate-300">دسترسی مستقیم با آیکون اختصاصی و اعلان کامل</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleInstallClick}
              className="px-3 py-1.5 bg-white text-[#102a36] hover:bg-slate-100 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {isInsecureLan ? <LockOpen className="w-3.5 h-3.5 text-teal-700" /> : <Download className="w-3.5 h-3.5 text-teal-700" />}
              <span>{isInsecureLan ? 'فعال‌سازی و نصب' : 'نصب برنامه'}</span>
            </button>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="p-1 text-slate-400 hover:text-white rounded-lg cursor-pointer"
              title="بستن"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {showGuideModal && <InstallGuideModal isIOS={isIOS} onClose={() => setShowGuideModal(false)} />}
        {showSecureLanModal && <SecureLanGuideModal onClose={() => setShowSecureLanModal(false)} />}
      </>
    );
  }

  if (variant === 'login-widget') {
    return (
      <>
        <div
          className={`p-3.5 rounded-xl border flex flex-col gap-2.5 ${className}`}
          style={{
            backgroundColor: 'var(--erp-surface-subtle)',
            borderColor: 'var(--erp-border)',
            color: 'var(--erp-ink)',
          }}
        >
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-right w-full sm:w-auto">
              <div
                className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: 'var(--erp-accent-soft)',
                  borderColor: 'var(--erp-accent-border)',
                  color: 'var(--erp-accent-text)',
                }}
              >
                <Smartphone className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold" style={{ color: 'var(--erp-ink)' }}>
                  نصب نسخه وب‌اپ (PWA)
                </div>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--erp-ink-muted)' }}>
                  مخصوص مرورگر موبایل و وب (اندروید، iOS و دسکتاپ)
                </p>
              </div>
            </div>

            <button
              onClick={handleInstallClick}
              type="button"
              className="w-full sm:w-auto min-h-[40px] px-3.5 py-2 text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90 cursor-pointer shrink-0 whitespace-nowrap"
              style={{ backgroundColor: 'var(--erp-accent)' }}
            >
              <Download className="w-3.5 h-3.5" />
              <span>نصب روی صفحه اصلی</span>
            </button>
          </div>

          {isInsecureLan && (
            <button
              type="button"
              onClick={() => setShowSecureLanModal(true)}
              className="w-full min-h-[38px] py-1.5 px-3 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <LockOpen className="w-3.5 h-3.5 shrink-0 text-amber-700" />
              <span>فعال‌سازی حالت امن مرورگر روی HTTP داخلی (اعلان، دوربین و PWA)</span>
            </button>
          )}
        </div>

        {showGuideModal && <InstallGuideModal isIOS={isIOS} onClose={() => setShowGuideModal(false)} />}
        {showSecureLanModal && <SecureLanGuideModal onClose={() => setShowSecureLanModal(false)} />}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handleInstallClick}
        className={`px-3 py-1.5 bg-[var(--erp-accent-soft)] hover:opacity-90 text-[var(--erp-accent-text)] border border-[var(--erp-accent-border)] rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${className}`}
        title={isInsecureLan ? 'فعال‌سازی حالت امن HTTP و نصب وب‌اپ (PWA)' : 'نصب نسخه تحت وب اپلیکیشن (PWA)'}
      >
        {isInsecureLan ? <LockOpen className="w-3.5 h-3.5" /> : <Smartphone className="w-3.5 h-3.5" />}
        <span className="hidden sm:inline">{isInsecureLan ? 'حالت امن و نصب وب‌اپ' : 'نصب اپلیکیشن وب (PWA)'}</span>
        <span className="sm:hidden">نصب PWA</span>
      </button>

      {showGuideModal && <InstallGuideModal isIOS={isIOS} onClose={() => setShowGuideModal(false)} />}
      {showSecureLanModal && <SecureLanGuideModal onClose={() => setShowSecureLanModal(false)} />}
    </>
  );
};

const InstallGuideModal: React.FC<{ isIOS: boolean; onClose: () => void }> = ({ isIOS, onClose }) => {
  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4" dir="rtl">
      <div className="bg-slate-900 border border-slate-700/80 text-slate-100 rounded-2xl max-w-md w-full p-6 shadow-2xl animate-fadeIn relative">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 left-4 w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-xl bg-teal-600/20 border border-teal-400/40 flex items-center justify-center text-teal-300">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-base text-white">راهنمای نصب نسخه وب‌اپ (PWA)</h3>
            <p className="text-xs text-slate-400">اضافه کردن سامانه انبار‌مه به صفحه اصلی گوشی یا مرورگر</p>
          </div>
        </div>

        {isIOS ? (
          <div className="space-y-3 text-xs text-slate-300">
            <p className="text-slate-400 leading-relaxed">
              برای نصب در مرورگر <span className="text-teal-300 font-bold">سافاری (Safari)</span> در آیفون یا آیپد:
            </p>
            <div className="p-3 bg-slate-800/80 rounded-xl border border-slate-700/60 flex items-center gap-3">
              <div className="w-7 h-7 rounded-lg bg-teal-500/20 text-teal-300 flex items-center justify-center font-bold shrink-0">1</div>
              <div className="flex items-center gap-2">
                <span>روی دکمه</span>
                <span className="inline-flex items-center gap-1 bg-slate-700 px-2 py-0.5 rounded text-white font-bold">
                  <Share2 className="w-3.5 h-3.5 text-sky-300" /> Share
                </span>
                <span>در پایین مرورگر بزنید.</span>
              </div>
            </div>
            <div className="p-3 bg-slate-800/80 rounded-xl border border-slate-700/60 flex items-center gap-3">
              <div className="w-7 h-7 rounded-lg bg-teal-500/20 text-teal-300 flex items-center justify-center font-bold shrink-0">2</div>
              <div className="flex items-center gap-2">
                <span>گزینه</span>
                <span className="inline-flex items-center gap-1 bg-slate-700 px-2 py-0.5 rounded text-white font-bold">
                  <PlusSquare className="w-3.5 h-3.5 text-emerald-300" /> Add to Home Screen
                </span>
                <span>را انتخاب کنید.</span>
              </div>
            </div>
            <div className="p-3 bg-slate-800/80 rounded-xl border border-slate-700/60 flex items-center gap-3">
              <div className="w-7 h-7 rounded-lg bg-teal-500/20 text-teal-300 flex items-center justify-center font-bold shrink-0">3</div>
              <div>
                <span>در بالا روی </span>
                <span className="font-bold text-teal-300">Add</span>
                <span> بزنید تا آیکون برنامه ساخته شود.</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-xs text-slate-300">
            <p className="text-slate-400 leading-relaxed">
              برای نصب در مرورگر <span className="text-teal-300 font-bold">Chrome</span> یا <span className="text-teal-300 font-bold">Edge</span>:
            </p>
            <div className="p-3 bg-slate-800/80 rounded-xl border border-slate-700/60 flex items-center gap-3">
              <div className="w-7 h-7 rounded-lg bg-teal-500/20 text-teal-300 flex items-center justify-center font-bold shrink-0">1</div>
              <div>روی منوی سه‌نقطه مرورگر بزنید.</div>
            </div>
            <div className="p-3 bg-slate-800/80 rounded-xl border border-slate-700/60 flex items-center gap-3">
              <div className="w-7 h-7 rounded-lg bg-teal-500/20 text-teal-300 flex items-center justify-center font-bold shrink-0">2</div>
              <div className="flex items-center gap-1.5">
                <span>گزینه</span>
                <span className="bg-slate-700 text-white font-bold px-2 py-0.5 rounded">Install App</span>
                <span>یا «نصب برنامه» را انتخاب کنید.</span>
              </div>
            </div>
          </div>
        )}

        <div className="mt-5 pt-3 border-t border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-400">
            <ShieldCheck className="w-4 h-4" />
            <span>پشتیبانی کامل از حالت تمام‌صفحه و آفلاین</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-[var(--erp-accent)] hover:opacity-90 text-white font-bold rounded-xl text-xs transition-colors cursor-pointer"
          >
            متوجه شدم
          </button>
        </div>
      </div>
    </div>
  );
};
