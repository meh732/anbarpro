import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { 
  Cpu, Lock, User as UserIcon, LogIn, Key, Eye, EyeOff, 
  ShieldCheck, AlertCircle, Globe, CheckCircle2, Shield,
  Smartphone, Database, LockKeyhole, Network, Server
} from 'lucide-react';
import { getAccountLockoutStatus, normalizeUsername } from '../utils/security';
import { PWAInstallPrompt } from './PWAInstallPrompt';
import { ServerClientSetupModal } from './ServerClientSetupModal';

export const LoginView: React.FC = () => {
  const { login, companyName, language, setLanguage, serverUrl } = useApp();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [lockoutTimer, setLockoutTimer] = useState<number>(0);
  const [showNetworkModal, setShowNetworkModal] = useState(false);

  const isFa = language === 'fa';

  // Check lockout status on username change or interval
  useEffect(() => {
    if (!username.trim()) {
      setLockoutTimer(0);
      return;
    }
    const status = getAccountLockoutStatus(normalizeUsername(username));
    if (status.isLocked) {
      setLockoutTimer(status.remainingSeconds);
    } else {
      setLockoutTimer(0);
    }
  }, [username]);

  // Countdown timer effect for lockout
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

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) {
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
          ? `حساب کاربری به دلیل ۵ بار تلاش ناموفق موقتاً قفل است. لطفاً ${lockoutTimer} ثانیه صبر نمایید.`
          : `Account locked due to consecutive failed attempts. Wait ${lockoutTimer} seconds.`
      );
      return;
    }

    setLoading(true);
    setErrorMessage('');

    await new Promise((r) => setTimeout(r, 150));
    const res = await login(username, password);
    setLoading(false);
    if (!res.success) {
      setErrorMessage(res.message);
      const status = getAccountLockoutStatus(normalizeUsername(username));
      if (status.isLocked) {
        setLockoutTimer(status.remainingSeconds);
      }
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#0f172a] text-slate-100 flex flex-col justify-between p-4 sm:p-6 md:p-8 font-vazir relative overflow-hidden select-none" dir={isFa ? 'rtl' : 'ltr'}>
      {/* Subtle Architectural Grid */}
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#1e293b33_1px,transparent_1px),linear-gradient(to_bottom,#1e293b33_1px,transparent_1px)] bg-[size:3.5rem_3.5rem] pointer-events-none" />

      {/* Top Header Bar with System Identity */}
      <header className="relative z-10 flex items-center justify-between max-w-5xl mx-auto w-full">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-slate-800 border border-slate-700 p-1.5 flex items-center justify-center shrink-0">
            <img src="/app-logo.png" alt="AnbarMeh" className="w-full h-full object-contain" />
          </div>
          <div>
            <h1 className="font-bold text-base sm:text-lg text-white tracking-tight flex items-center gap-2">
              سامانه انبار‌مه <span className="text-slate-400 text-xs font-mono font-normal">ERP v2.5</span>
            </h1>
            <p className="text-[11px] text-slate-400">
              {companyName ? `${companyName} | ` : ''}{isFa ? 'سامانه اختصاصی مدیریت انبارها، کالاها، تولید و سطوح دسترسی' : 'Industrial Warehouse & Production ERP System'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const elBridge = (window as any).__ANBARMEH_ELECTRON__;
              if (elBridge?.edition === 'client' && typeof elBridge.openServerSettings === 'function') {
                void elBridge.openServerSettings();
                return;
              }
              setShowNetworkModal(true);
            }}
            className="glass-btn-dark !rounded-xl text-[11px] px-3 py-1.5 flex items-center gap-1.5 border border-indigo-500/40 text-indigo-300 hover:bg-indigo-600/20 cursor-pointer"
          >
            <Network className="w-3.5 h-3.5 text-indigo-400" />
            <span>
              {(window as any).__ANBARMEH_ELECTRON__?.edition === 'client'
                ? (isFa ? 'تغییر آدرس سرور مرکزی' : 'Change Server URL')
                : (isFa ? 'تنظیمات سرور / کلاینت' : 'Server / Client Setup')}
            </span>
          </button>
          <PWAInstallPrompt variant="button" className="hidden sm:flex" />
          <button
            onClick={() => setLanguage(language === 'fa' ? 'en' : 'fa')}
            className="glass-btn-dark !rounded-xl text-[11px] px-3 py-1.5 flex items-center gap-1.5"
          >
            <Globe className="w-3.5 h-3.5 text-indigo-400" />
            <span>{isFa ? 'English' : 'فارسی'}</span>
          </button>
        </div>
      </header>

      {/* Center Authentication Container */}
      <main className="relative z-10 max-w-md w-full mx-auto my-auto py-8">
        <div className="bg-slate-900 border border-slate-700/80 rounded-2xl p-6 sm:p-8 shadow-xl relative overflow-hidden">
          {/* Clean Solid Top Accent Line */}
          <div className="absolute top-0 inset-x-0 h-1 bg-[#2b5486]" />

          <div className="text-center mb-6">
            <div className="w-12 h-12 bg-slate-800 border border-slate-700 rounded-xl mx-auto mb-3 flex items-center justify-center text-sky-300">
              <LockKeyhole className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold text-white tracking-tight">
              {isFa ? 'ورود امن به سامانه انبار‌مه' : 'Secure System Sign In'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {isFa ? 'نام کاربری و رمز عبور سازمانی خود را وارد کنید' : 'Enter your organizational credentials'}
            </p>
          </div>

          {/* Security & Database Status Badges */}
          <div className="mb-4 p-2.5 bg-slate-950 border border-slate-800 rounded-xl flex items-center justify-around text-[10px] text-slate-300 font-mono">
            <div className="flex items-center gap-1.5 text-emerald-400 font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{isFa ? 'رمزنگاری Scrypt + نشست امن' : 'Scrypt + Signed Session'}</span>
            </div>
            <div className="text-slate-700">|</div>
            <div className="flex items-center gap-1.5 text-slate-300 font-semibold">
              <Server className="w-3.5 h-3.5 text-slate-400" />
              <span>{serverUrl ? `کلاینت (${serverUrl})` : 'سرور مرکزی دیتابیس'}</span>
            </div>
          </div>

          {/* Lockout Banner */}
          {lockoutTimer > 0 && (
            <div className="mb-5 p-3.5 bg-amber-950/80 border border-amber-500/50 rounded-xl text-amber-200 text-xs flex items-center gap-3">
              <Lock className="w-5 h-5 text-amber-400 shrink-0" />
              <div>
                <div className="font-bold">حساب کاربری موقتاً قفل شد</div>
                <div className="text-[11px] mt-0.5">لطفاً {lockoutTimer} ثانیه دیگر مجدداً تلاش کنید.</div>
              </div>
            </div>
          )}

          {/* Error Message Display */}
          {errorMessage && lockoutTimer === 0 && (
            <div className="mb-5 p-3.5 bg-rose-950/70 border border-rose-500/40 rounded-2xl text-rose-200 text-xs flex items-start gap-2.5 animate-fadeIn">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="leading-relaxed">{errorMessage}</div>
            </div>
          )}

          {/* Login Credentials Form */}
          <form onSubmit={handleLoginSubmit} className="space-y-4" autoComplete="off">
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1.5 text-right">
                {isFa ? 'نام کاربری:' : 'Username:'}
              </label>
              <div className="relative">
                <UserIcon className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  required
                  autoComplete="off"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={isFa ? 'مثال: admin' : 'e.g. admin'}
                  className="w-full pr-10 pl-3 py-2.5 bg-slate-950 border border-slate-700/80 rounded-xl text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all font-mono"
                  dir="ltr"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1.5 text-right">
                {isFa ? 'رمز عبور:' : 'Password:'}
              </label>
              <div className="relative">
                <Key className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pr-10 pl-10 py-2.5 bg-slate-950 border border-slate-700/80 rounded-xl text-sm text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-all font-mono"
                  dir="ltr"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors cursor-pointer p-1"
                  title={showPassword ? 'مخفی کردن رمز' : 'نمایش رمز'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || lockoutTimer > 0}
              className="w-full py-2.5 bg-[#1e3a5f] hover:bg-[#254977] disabled:bg-slate-800 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 mt-2"
            >
              {loading ? (
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                <>
                  <LogIn className="w-4 h-4" />
                  <span>{isFa ? 'ورود امن به سامانه' : 'Sign In Securely'}</span>
                </>
              )}
            </button>
          </form>

          {/* Server / Client Network Role Configuration Button */}
          <div className="mt-4 pt-4 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setShowNetworkModal(true)}
              className="w-full py-2 px-3 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 rounded-xl text-xs font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Network className="w-4 h-4 text-slate-400" />
              <span>تنظیمات اتصال شبکه (سرور مرکزی / کلاینت و قفل سخت‌افزاری)</span>
            </button>
          </div>

          {/* PWA Mobile App Callout Widget */}
          <div className="mt-4 pt-4 border-t border-slate-800/80">
            <PWAInstallPrompt variant="login-widget" />
          </div>
        </div>
      </main>

      {/* Server / Client Setup Modal */}
      <ServerClientSetupModal
        isOpen={showNetworkModal}
        onClose={() => setShowNetworkModal(false)}
      />

      {/* Footer Info */}
      <footer className="relative z-10 text-center text-[11px] text-slate-500 max-w-md mx-auto space-y-1">
        <p className="flex items-center justify-center gap-1.5 font-medium text-slate-400">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          {isFa ? 'احراز هویت رمزنگاری‌شده و حفاظت شده در برابر دسترسی غیرمجاز' : 'Encrypted Authentication & Zero-Plaintext Security'}
        </p>
        <p className="text-[10px] text-slate-600">
          سامانه اختصاصی مدیریت انبار، تولید و رهگیری قطعات الکترونیک انبار‌مه © ۲۰۲۶
        </p>
      </footer>
    </div>
  );
};
