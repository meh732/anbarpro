import React, { useState, useRef, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { 
  Bell, ChevronDown, LogOut, QrCode, AlertTriangle, Clock, CheckCircle, 
  Menu, Search, Server, Wifi, RefreshCw, Database, HardDrive, Cpu, CheckCircle2, ShieldCheck, X, Zap,
  KeyRound, Eye, EyeOff, Shield, Smartphone, LockKeyhole, Lock, Volume2, VolumeX, MessageSquare, Send, HelpCircle, Sun, Layers
} from 'lucide-react';
import { evaluatePasswordStrength } from '../utils/security';
import { PWAInstallPrompt, SecureLanGuideModal } from './PWAInstallPrompt';
import { ServerClientSetupModal } from './ServerClientSetupModal';
import { triggerSectionGuideToggle } from './ContextualOnboardingHint';
import { isDesktopAppRuntime, isInternalHttpContext } from '../utils/hardwareLicense';

interface NavbarProps {
  onToggleMobileSidebar: () => void;
  isCollapsed: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({ onToggleMobileSidebar }) => {
  const {
    users, 
    activeTab, setActiveTab,
    notifications, markNotificationAsRead, markAllNotificationsAsRead, clearNotification, clearAllUserNotifications, unreadCount,
    currentUser, setCurrentUser, logout, changePassword,
    setIsScannerOpen,
    companyName,
    serverSyncStatus, isRealtimeLive, lastSyncTime, serverVersion, serverInfo, forceSyncWithServer,
    liteMode, setLiteMode,
    soundEnabled, setSoundEnabled,
    browserNotificationPermission, requestNotificationPermission, testBrowserNotification,
    unreadMessagesCount,
    setActiveChatRecipientId
  } = useApp();

  const [showNotifs, setShowNotifs] = useState(false);
  const [showSecureLanGuide, setShowSecureLanGuide] = useState(false);
  const isDesktopApp = isDesktopAppRuntime();
  const isInsecureLan = isInternalHttpContext();
  const [showUserDropdown, setShowUserDropdown] = useState(false);
  const [showServerModal, setShowServerModal] = useState(false);
  const [showRoleSetupModal, setShowRoleSetupModal] = useState(false);
  const [isSyncingManually, setIsSyncingManually] = useState(false);
  const [syncSuccessMessage, setSyncSuccessMessage] = useState<string | null>(null);

  // Dropdown click-outside refs
  const notifsRef = useRef<HTMLDivElement>(null);
  const userDropdownRef = useRef<HTMLDivElement>(null);

  // Automatically close any open dropdown whenever activeTab changes
  useEffect(() => {
    setShowNotifs(false);
    setShowUserDropdown(false);
  }, [activeTab]);

  // Click outside to close and Escape key handlers
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (showNotifs && notifsRef.current && !notifsRef.current.contains(target)) {
        setShowNotifs(false);
      }
      if (showUserDropdown && userDropdownRef.current && !userDropdownRef.current.contains(target)) {
        setShowUserDropdown(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowNotifs(false);
        setShowUserDropdown(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showNotifs, showUserDropdown]);

  // Change Password State
  const [showChangePassModal, setShowChangePassModal] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOldPass, setShowOldPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [changePassStatus, setChangePassStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const handleManualSync = async () => {
    setIsSyncingManually(true);
    setSyncSuccessMessage(null);
    const success = await forceSyncWithServer();
    setIsSyncingManually(false);
    if (success) {
      setSyncSuccessMessage('همگام‌سازی با سرور مرکزی با موفقیت انجام شد!');
      setTimeout(() => setSyncSuccessMessage(null), 3000);
    } else {
      setSyncSuccessMessage('خطا در اتصال به سرور مرکزی شبکه.');
      setTimeout(() => setSyncSuccessMessage(null), 3000);
    }
  };

  const roleLabels: Record<string, string> = { 
    superadmin: 'مدیر کل سیستم', 
    admin: 'مدیر تولید و انبار', 
    manager: 'سرپرست انبار', 
    operator: 'اپراتور خط' 
  };

  const tabTitles: Record<string, { title: string; category: string }> = {
    dashboard: { title: 'داشبورد مدیریت', category: 'میز کار' },
    items: { title: 'کالاها و قطعات', category: 'انبار و موجودی' },
    kardex: { title: 'کاردکس کالاها و قطعات', category: 'انبار و موجودی' },
    warehouses: { title: 'انبارها و فضاها', category: 'انبار و موجودی' },
    stock_movement: { title: 'ورود و خروج کالا', category: 'انبار و موجودی' },
    movements: { title: 'ورود و خروج کالا', category: 'انبار و موجودی' },
    transfers: { title: 'انتقال بین انبارها', category: 'انبار و موجودی' },
    stock_counting: { title: 'انبارگردانی و مغایرت‌گیری', category: 'انبار و موجودی' },
    projects: { title: 'پروژه‌های تولید', category: 'تولید و تأمین' },
    bom: { title: 'فرمول ساخت (BOM)', category: 'تولید و تأمین' },
    requests: { title: 'درخواست‌های خرید', category: 'تولید و تأمین' },
    'purchase-requests': { title: 'درخواست‌های خرید', category: 'تولید و تأمین' },
    contractors: { title: 'پیمانکاران و طرف‌حساب‌ها', category: 'تولید و تأمین' },
    operator_logger: { title: 'ثبت شیفت و کارکرد اپراتور', category: 'عملیات و پرسنل' },
    'operator-logger': { title: 'ثبت شیفت و کارکرد اپراتور', category: 'عملیات و پرسنل' },
    operator_perf: { title: 'راندمان و ارزیابی اپراتورها', category: 'عملیات و پرسنل' },
    'operator-performance': { title: 'راندمان و ارزیابی اپراتورها', category: 'عملیات و پرسنل' },
    traceability: { title: 'رهگیری قطعات و سریال نامبر', category: 'عملیات و پرسنل' },
    reports: { title: 'گزارشات جامع انبار', category: 'سیستم و گزارشات' },
    audit_backup: { title: 'لاگ‌های امنیتی و ممیزی', category: 'سیستم و گزارشات' },
    'audit-logs': { title: 'لاگ‌های امنیتی و ممیزی', category: 'سیستم و گزارشات' },
    backup: { title: 'تنظیمات و پشتیبان‌گیری', category: 'سیستم و گزارشات' },
  };

  const currentTabInfo = tabTitles[activeTab] || { title: 'پنل مدیریت', category: 'سیستم انبار' };

  return (
    <header className="erp-topbar sticky top-0 z-30 border-b px-2.5 sm:px-6 lg:px-8 pt-[max(0.65rem,env(safe-area-inset-top))] pb-2 sm:py-3 print:hidden">
      <div className="flex items-center justify-between gap-1.5 sm:gap-4">
        
        {/* Right Section (in RTL): Mobile Hamburger + Breadcrumb */}
        <div className="flex items-center gap-1.5 sm:gap-3 md:gap-4 min-w-0">
          <button
            onClick={onToggleMobileSidebar}
            className="lg:hidden p-2 bg-[var(--erp-surface-subtle)] hover:bg-[var(--erp-surface-muted)] text-[var(--erp-text-secondary)] rounded-[var(--erp-btn-radius)] border border-[var(--erp-border)] transition-colors cursor-pointer shrink-0"
            title="باز کردن منو"
          >
            <Menu className="w-4.5 h-4.5" />
          </button>

          <div className="min-w-0">
            <div className="hidden sm:flex items-center gap-1.5 text-[11px] font-medium text-[var(--erp-text-muted)]">
              <span className="truncate">{companyName || 'انبار هوشمند'}</span>
              <span>/</span>
              <span className="text-[var(--erp-accent-text)] font-semibold shrink-0">{currentTabInfo.category}</span>
            </div>
            <h1 className="text-xs sm:text-base md:text-lg font-bold text-[var(--erp-text)] tracking-tight truncate max-w-[130px] sm:max-w-none">
              {currentTabInfo.title}
            </h1>
          </div>
        </div>

        {/* Left Section (in RTL): Action buttons & User profile */}
        <div className="flex items-center gap-1 sm:gap-2 md:gap-2.5 shrink-0">
          
          {/* Central Server Sync Status Badge & Dialog Trigger */}
          {(() => {
            let isServerNode = true;
            try {
              isServerNode = localStorage.getItem('electro_stock_db_v1_node_mode') !== 'client';
            } catch {}

            return (
              <button
                onClick={() => setShowServerModal(true)}
                className={`min-h-[38px] flex items-center gap-1.5 px-2 sm:px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isServerNode
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                    : serverSyncStatus === 'connected'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                    : serverSyncStatus === 'syncing'
                    ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100/70'
                    : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100/70'
                }`}
                title={isServerNode ? 'این سیستم به عنوان سرور مرکزی و میزبان دیتابیس در شبکه فعال است' : 'وضعیت اتصال به سرور مرکزی شبکه'}
              >
                <Server className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline text-[11px] font-semibold">
                  {isServerNode
                    ? 'سرور مرکزی'
                    : serverSyncStatus === 'connected'
                    ? (isRealtimeLive ? 'متصل و همگام' : 'سرور متصل')
                    : serverSyncStatus === 'syncing'
                    ? 'همگام‌سازی...'
                    : 'آفلاین'}
                </span>
              </button>
            );
          })()}

          {/* Quick Chat Shortcut (if unread messages) */}
          {unreadMessagesCount > 0 && activeTab !== 'chat' && (
            <button
              onClick={() => setActiveTab('chat')}
              className="min-h-[38px] px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title="پیام جدید دارید"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span className="text-[10px] tabular-nums">{unreadMessagesCount}</span>
            </button>
          )}

          {/* Quick Scanner (Tablet / Desktop) */}
          <button
            onClick={() => setIsScannerOpen(true)}
            className="hidden md:flex min-h-[38px] bg-[var(--erp-accent)] hover:bg-[var(--erp-accent-hover)] text-white px-3 rounded-[var(--erp-btn-radius)] font-semibold text-xs items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>اسکن</span>
          </button>

          {/* Standard / Simple Theme Toggle */}
          <button
            onClick={() => setLiteMode(!liteMode)}
            className={`min-h-[38px] px-2 sm:px-2.5 rounded-[var(--erp-btn-radius)] font-semibold text-[11px] sm:text-xs transition-colors cursor-pointer border flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              liteMode 
                ? 'bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)] border-[var(--erp-accent-border)]' 
                : 'bg-[var(--erp-surface)] hover:bg-[var(--erp-accent-soft)] text-[var(--erp-text-secondary)] hover:text-[var(--erp-accent-text)] border-[var(--erp-border)]'
            }`}
            title={liteMode ? 'تغییر به پوسته استاندارد (سبزآبی و عمق ملایم)' : 'تغییر به پوسته ساده (کاغذی روشن، تخت و بدون سایه)'}
          >
            {liteMode ? (
              <Sun className="w-3.5 h-3.5 text-[var(--erp-accent-text)] shrink-0" />
            ) : (
              <Layers className="w-3.5 h-3.5 text-[var(--erp-accent-text)] shrink-0" />
            )}
            <span className="hidden sm:inline">{liteMode ? 'پوسته ساده' : 'پوسته استاندارد'}</span>
          </button>

          {/* Contextual Section Guide Toggle (?) */}
          <button
            type="button"
            onClick={() => triggerSectionGuideToggle()}
            className="min-h-[38px] min-w-[38px] px-2 bg-[var(--erp-surface)] hover:bg-[var(--erp-surface-subtle)] text-[var(--erp-text-secondary)] hover:text-[var(--erp-accent-text)] border border-[var(--erp-border)] rounded-[var(--erp-btn-radius)] transition-colors cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap shrink-0"
            title="راهنمای آموزشی این بخش"
          >
            <HelpCircle className="w-4 h-4" />
            <span className="hidden lg:inline text-[11px] font-semibold">راهنما</span>
          </button>

          {/* Notifications Dropdown */}
          <div ref={notifsRef} className="relative">
            <button
              onClick={() => {
                const next = !showNotifs;
                setShowNotifs(next);
                if (next) {
                  setShowUserDropdown(false);
                  if (unreadCount > 0) {
                    markAllNotificationsAsRead();
                  }
                }
              }}
              className="min-h-[38px] min-w-[38px] flex items-center justify-center bg-[var(--erp-surface)] hover:bg-[var(--erp-surface-subtle)] text-[var(--erp-text-secondary)] border border-[var(--erp-border)] rounded-[var(--erp-btn-radius)] relative transition-colors cursor-pointer"
              title="اعلان‌ها و کارتابل"
            >
              <Bell className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 bg-rose-600 text-white text-[9px] font-bold rounded-full border-2 border-[var(--erp-surface)] flex items-center justify-center tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>

            {showNotifs && (
              <div className="absolute left-0 mt-2.5 w-80 sm:w-96 erp-dropdown z-50 overflow-hidden flex flex-col animate-fadeIn">
                <div className="p-4 border-b border-[var(--erp-border)] flex items-center justify-between bg-[var(--erp-surface-subtle)]">
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4 text-[var(--erp-accent-text)]" />
                    <span className="font-bold text-[var(--erp-text)] text-sm">اعلان‌ها و کارتابل فوری</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setSoundEnabled(!soundEnabled)}
                      className={`p-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                        soundEnabled ? 'bg-[var(--erp-accent-soft)] border-[var(--erp-accent-border)] text-[var(--erp-accent-text)]' : 'bg-[var(--erp-surface)] border-[var(--erp-border)] text-[var(--erp-text-muted)]'
                      }`}
                      title={soundEnabled ? "صدای اعلان فعال است (کلیک برای بی‌صدا)" : "صدای اعلان غیرفعال است"}
                    >
                      {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                    </button>
                    {unreadCount > 0 && (
                      <button 
                        onClick={markAllNotificationsAsRead} 
                        className="text-xs text-[var(--erp-accent-text)] hover:opacity-85 font-semibold cursor-pointer bg-[var(--erp-accent-soft)] border border-[var(--erp-accent-border)] px-2 py-1 rounded-lg"
                      >
                        علامت‌گذاری همه
                      </button>
                    )}
                    {notifications.length > 0 && (
                      <button 
                        onClick={clearAllUserNotifications} 
                        className="text-xs text-slate-400 hover:text-rose-600 font-bold cursor-pointer hover:bg-rose-50 px-2 py-1 rounded-lg transition-colors"
                      >
                        پاک کردن همه
                      </button>
                    )}
                  </div>
                </div>

                {/* Push Notification Banner */}
                {isDesktopApp ? (
                  <div className="px-3 py-2 bg-emerald-50/90 border-b border-emerald-100 flex items-center gap-1.5 text-[11px] text-emerald-800 font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>اعلان‌های بومی دسکتاپ (ویندوز) فعال است</span>
                  </div>
                ) : isInsecureLan ? (
                  <div className="p-3 bg-amber-50/90 border-b border-amber-200 flex items-center justify-between gap-2 text-xs">
                    <span className="text-amber-900 font-medium text-[11px]">برای فعال‌سازی اعلان در HTTP داخلی:</span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowNotifs(false);
                        setShowSecureLanGuide(true);
                      }}
                      className="bg-amber-600 text-white px-2.5 py-1 rounded-lg font-bold text-[11px] hover:bg-amber-700 transition-colors shrink-0 cursor-pointer"
                    >
                      فعال‌سازی سریع
                    </button>
                  </div>
                ) : browserNotificationPermission !== 'granted' ? (
                  <div className="p-3 bg-[var(--erp-accent-soft)] border-b border-[var(--erp-accent-border)] flex items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--erp-accent-text)] font-medium">فعال‌سازی اعلان در مرورگر/موبایل:</span>
                    <button
                      type="button"
                      onClick={() => requestNotificationPermission()}
                      className="bg-[var(--erp-accent)] text-white px-2.5 py-1 rounded-lg font-bold text-[11px] hover:opacity-90 transition-opacity shrink-0 cursor-pointer"
                    >
                      اجازه دسترسی
                    </button>
                  </div>
                ) : null}

                <div className="max-h-80 overflow-y-auto custom-scrollbar divide-y divide-slate-100/60">
                  {notifications.length === 0 ? (
                    <div className="p-8 text-center text-sm text-slate-400 font-bold">هیچ اعلانی وجود ندارد</div>
                  ) : (
                    notifications.map(notif => (
                      <div 
                        key={notif.id}
                        onClick={() => {
                          markNotificationAsRead(notif.id);
                          if (notif.type === 'ChatMessage') {
                            const targetId = notif.senderId || notif.metadata?.senderId;
                            if (targetId) setActiveChatRecipientId(targetId);
                            setActiveTab('chat');
                          } else if (notif.linkTab) {
                            setActiveTab(notif.linkTab);
                          }
                          setShowNotifs(false);
                        }}
                        className={`p-3.5 cursor-pointer hover:bg-white/60 transition-colors group relative ${!notif.isRead ? 'bg-indigo-50/30' : ''}`}
                      >
                        <div className="flex justify-between items-start mb-1 gap-2">
                          <span className="font-black text-xs text-slate-800 flex items-center gap-1.5 min-w-0 truncate">
                            {notif.type === 'LowStock' && <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />}
                            {notif.type === 'RequestSubmitted' && <Clock className="w-4 h-4 text-indigo-500 shrink-0" />}
                            {notif.type === 'RequestApproved' && <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />}
                            {notif.type === 'TransferAlert' && <RefreshCw className="w-4 h-4 text-purple-500 shrink-0" />}
                            {notif.type === 'ChatMessage' && <MessageSquare className="w-4 h-4 text-emerald-600 shrink-0" />}
                            {notif.type === 'ProjectFinished' && <CheckCircle className="w-4 h-4 text-emerald-500 shrink-0" />}
                            <span className="truncate">{notif.title}</span>
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-[10px] text-slate-400 font-medium">{notif.date}</span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                clearNotification(notif.id);
                              }}
                              className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-rose-500 rounded transition-opacity"
                              title="حذف این اعلان"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed pr-5">{notif.message}</p>
                      </div>
                    ))
                  )}
                </div>

                {/* Footer Quick Actions */}
                <div className="p-2.5 bg-slate-50/80 border-t border-slate-200/50 flex items-center justify-between text-xs">
                  <button
                    onClick={() => {
                      testBrowserNotification();
                    }}
                    className="text-slate-600 hover:text-indigo-600 font-bold px-2 py-1 rounded hover:bg-white transition-colors cursor-pointer text-[11px]"
                  >
                    تست اعلان صوتی/تصویری
                  </button>
                  <button
                    onClick={() => {
                      setActiveTab('chat');
                      setShowNotifs(false);
                    }}
                    className="text-emerald-700 hover:text-emerald-900 font-black px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 transition-colors cursor-pointer text-[11px] flex items-center gap-1"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>ورود به چت</span>
                    {unreadMessagesCount > 0 && (
                      <span className="bg-emerald-600 text-white text-[9px] px-1 rounded-full font-mono">{unreadMessagesCount}</span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* User Profile dropdown */}
          <div ref={userDropdownRef} className="relative">
            <button
              onClick={() => {
                const next = !showUserDropdown;
                setShowUserDropdown(next);
                if (next) {
                  setShowNotifs(false);
                }
              }}
              className="flex items-center gap-2 p-1 pl-2.5 bg-[var(--erp-surface)] hover:bg-[var(--erp-surface-subtle)] border border-[var(--erp-border)] rounded-[var(--erp-btn-radius)] transition-colors cursor-pointer"
            >
              <div className="w-7 h-7 rounded-md bg-[var(--erp-accent)] text-white flex items-center justify-center text-xs font-bold">
                {currentUser.fullName ? currentUser.fullName.charAt(0) : 'U'}
              </div>
              <div className="text-right hidden md:block">
                <div className="text-xs font-bold text-[var(--erp-text)] leading-tight">{currentUser.fullName}</div>
                <div className="text-[10px] text-[var(--erp-text-muted)] font-medium">{roleLabels[currentUser.role] || currentUser.role}</div>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--erp-text-muted)]" />
            </button>

            {showUserDropdown && (
              <div className="absolute left-0 mt-2 w-80 erp-dropdown z-50 overflow-hidden flex flex-col p-3">
                <div className="p-3 bg-[var(--erp-surface-subtle)] border border-[var(--erp-border)] rounded-lg mb-2.5 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-[var(--erp-accent)] text-white flex items-center justify-center text-sm font-bold shrink-0">
                    {currentUser.fullName ? currentUser.fullName.charAt(0) : 'U'}
                  </div>
                  <div className="overflow-hidden flex-1">
                    <div className="font-bold text-xs text-[var(--erp-text)] truncate">{currentUser.fullName}</div>
                    <div className="text-[11px] text-[var(--erp-text-muted)] font-mono truncate">@{currentUser.username}</div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <span className="text-[9px] bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)] px-2 py-0.5 rounded font-semibold border border-[var(--erp-accent-border)]">
                        {roleLabels[currentUser.role] || currentUser.role}
                      </span>
                      {currentUser.department && (
                        <span className="text-[9px] bg-[var(--erp-surface)] text-[var(--erp-text-secondary)] px-2 py-0.5 rounded font-medium border border-[var(--erp-border)]">
                          {currentUser.department}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Security status */}
                <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-lg mb-2 flex items-center justify-between text-[11px]">
                  <span className="flex items-center gap-1.5 text-emerald-800 font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                    <span>امنیت حساب کاربری</span>
                  </span>
                  <span className="text-[10px] text-emerald-800 font-mono font-bold bg-white px-1.5 py-0.5 rounded border border-emerald-200">
                    Scrypt
                  </span>
                </div>

                <div className="space-y-1">
                  <button
                    onClick={() => {
                      setShowUserDropdown(false);
                      setShowChangePassModal(true);
                      setOldPassword('');
                      setNewPassword('');
                      setConfirmPassword('');
                      setChangePassStatus(null);
                    }}
                    className="w-full text-right px-3 py-2.5 rounded-xl text-xs font-bold text-slate-700 hover:bg-white hover:text-indigo-600 flex items-center justify-between transition-colors border border-transparent hover:border-slate-200/60"
                  >
                    <span className="flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-indigo-500" />
                      <span>تغییر کلمه عبور من</span>
                    </span>
                    <span className="text-[10px] text-slate-400 font-normal">ایمن‌سازی</span>
                  </button>

                  {!isDesktopApp && (
                    <div className="pt-1 border-t border-slate-200/50">
                      <PWAInstallPrompt variant="button" />
                    </div>
                  )}
                </div>

                <div className="border-t border-slate-200/50 mt-2 pt-2">
                  <button
                    onClick={() => { setShowUserDropdown(false); logout(); }}
                    className="w-full text-right px-3 py-2.5 text-xs text-rose-600 hover:bg-rose-50/80 rounded-xl font-black flex items-center justify-between cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <LogOut className="w-4 h-4" />
                      <span>خروج امن از سیستم</span>
                    </span>
                    <span className="text-[10px] text-rose-400 font-normal">Logout</span>
                  </button>
                </div>
              </div>
            )}
          </div>

        </div>
      </div>

      {showSecureLanGuide && (
        <SecureLanGuideModal onClose={() => setShowSecureLanGuide(false)} />
      )}

      {/* Central Linux Server Sync & Diagnostics Modal */}
      {showServerModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--erp-surface)] rounded-[var(--erp-card-radius)] max-w-lg w-full shadow-[var(--erp-dropdown-shadow)] border border-[var(--erp-border)] overflow-hidden animate-fadeIn">
            {/* Header */}
            <div className="p-5 bg-[var(--erp-accent)] text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/20 flex items-center justify-center text-white">
                  <Server className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-white">سرور مرکزی و پایگاه داده</h3>
                  <p className="text-xs text-white/85">همگام‌سازی لحظه‌ای بین تمام کامپیوترها و کلاینت‌ها</p>
                </div>
              </div>
              <button 
                onClick={() => setShowServerModal(false)}
                className="w-8 h-8 rounded-lg bg-white/15 hover:bg-white/25 flex items-center justify-center text-white transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-4 text-sm">
              {/* Connection Status Card */}
              <div className={`p-4 rounded-2xl border flex items-center justify-between ${
                serverSyncStatus === 'connected'
                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                  : serverSyncStatus === 'syncing'
                  ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                  : 'bg-rose-50/70 border-rose-200 text-rose-900'
              }`}>
                <div className="flex items-center gap-3">
                  <div className={`w-2.5 h-2.5 rounded-full ${
                    serverSyncStatus === 'connected' ? 'bg-emerald-600' : serverSyncStatus === 'syncing' ? 'bg-amber-500 animate-spin' : 'bg-rose-600'
                  }`} />
                  <div>
                    <div className="font-black text-sm">
                      {serverSyncStatus === 'connected' ? 'اتصال آنلاین برقرار است (پایگاه داده مرکزی متصل)' : serverSyncStatus === 'syncing' ? 'در حال برقراری ارتباط...' : 'عدم اتصال به سرور مرکزی'}
                    </div>
                    <div className="text-xs opacity-80 mt-0.5">
                      آخرین زمان همگام‌سازی: {lastSyncTime || 'لحظاتی پیش'}
                    </div>
                  </div>
                </div>
                <span className="text-xs font-black px-2.5 py-1 rounded-lg bg-white/80 shadow-xs">
                  ورژن: {serverVersion || 1}
                </span>
              </div>

              {/* Notification Message if any */}
              {syncSuccessMessage && (
                <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-xs font-black text-indigo-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span>{syncSuccessMessage}</span>
                </div>
              )}

              {/* Server Info Details Grid */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-slate-50 border border-slate-200/70 rounded-2xl">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 font-bold mb-1">
                    <HardDrive className="w-3.5 h-3.5 text-indigo-500" />
                    <span>محل ذخیره روی سرور:</span>
                  </div>
                  <div className="font-mono text-xs font-bold text-slate-800 dir-ltr text-right truncate" title={serverInfo?.dataFile || '/data/server_database.json'}>
                    {serverInfo?.dataFile || '/data/server_database.json'}
                  </div>
                </div>

                <div className="p-3 bg-slate-50 border border-slate-200/70 rounded-2xl">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 font-bold mb-1">
                    <Database className="w-3.5 h-3.5 text-indigo-500" />
                    <span>حجم دیتابیس سرور:</span>
                  </div>
                  <div className="font-bold text-xs text-slate-800">
                    {serverInfo?.dataSizeKb ? `${serverInfo.dataSizeKb} کیلوبایت` : 'ذخیره‌شده در حافظه سرور'}
                  </div>
                </div>

                <div className="p-3 bg-slate-50 border border-slate-200/70 rounded-2xl">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 font-bold mb-1">
                    <Cpu className="w-3.5 h-3.5 text-indigo-500" />
                    <span>محیط اجرای سرور:</span>
                  </div>
                  <div className="font-bold text-xs text-slate-800">
                    {serverInfo?.platform ? `${serverInfo.platform} (${serverInfo.arch})` : 'Linux Server'}
                  </div>
                </div>

                <div className="p-3 bg-slate-50 border border-slate-200/70 rounded-2xl">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 font-bold mb-1">
                    <Wifi className="w-3.5 h-3.5 text-indigo-500" />
                    <span>آدرس اتصال شبکه و پورت:</span>
                  </div>
                  <div className="font-mono font-bold text-xs text-indigo-700 truncate" dir="ltr">
                    {serverInfo?.shareUrls?.[0] || `Port: ${serverInfo?.port || 3000}`}
                  </div>
                </div>
              </div>

              {/* Multi-PC Sync Explanation */}
              <div className="p-4 bg-indigo-50/50 border border-indigo-100 rounded-2xl text-xs text-slate-700 leading-relaxed space-y-2">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                  <p>
                    <strong>عملکرد شبکه چندکاربره (سرور و کلاینت):</strong> تمام تراکنش‌ها، کالاها، انبارها، ورود/خروج و فرمول‌های ساخت بلافاصله روی دیتابیس مرکزی ذخیره شده و به طور خودکار در تمامی سیستم‌ها و رایانه‌های متصل به‌روزرسانی می‌شوند.
                  </p>
                </div>
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowServerModal(false);
                      setShowRoleSetupModal(true);
                    }}
                    className="w-full py-2.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 cursor-pointer shadow-sm transition-all"
                  >
                    <Server className="w-4 h-4" />
                    <span>پیکربندی حالت سرور/کلاینت، پورت شبکه، قفل سخت‌افزاری و پنل فروشنده</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Footer Buttons */}
            <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-3">
              <button
                onClick={handleManualSync}
                disabled={isSyncingManually}
                className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs cursor-pointer shadow-sm transition-all active:scale-95 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingManually ? 'animate-spin' : ''}`} />
                <span>{isSyncingManually ? 'در حال همگام‌سازی...' : 'همگام‌سازی دستی فوری'}</span>
              </button>

              <button
                onClick={() => setShowServerModal(false)}
                className="px-4 py-2.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-xl font-bold text-xs cursor-pointer transition-all"
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Server / Client Role, Hardware Lock & Seller Keygen Modal */}
      <ServerClientSetupModal
        isOpen={showRoleSetupModal}
        onClose={() => setShowRoleSetupModal(false)}
      />

      {/* SECURE USER CHANGE PASSWORD MODAL */}
      {showChangePassModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--erp-surface)] rounded-[var(--erp-card-radius)] max-w-md w-full p-6 shadow-[var(--erp-dropdown-shadow)] border border-[var(--erp-border)] animate-fadeIn">
            <div className="flex items-center justify-between pb-4 border-b border-[var(--erp-border)] mb-5">
              <div className="flex items-center gap-2.5 text-[var(--erp-accent-text)]">
                <div className="w-10 h-10 rounded-xl bg-[var(--erp-accent-soft)] border border-[var(--erp-accent-border)] flex items-center justify-center text-[var(--erp-accent-text)]">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-800">تغییر رمز عبور حساب کاربری</h3>
                  <p className="text-[11px] text-slate-500 font-mono">@{currentUser.username} ({currentUser.fullName})</p>
                </div>
              </div>
              <button
                onClick={() => {
                  setShowChangePassModal(false);
                  setChangePassStatus(null);
                }}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {changePassStatus && (
              <div className={`p-3 rounded-2xl text-xs mb-4 flex items-center gap-2 ${
                changePassStatus.type === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-800 border border-rose-200'
              }`}>
                {changePassStatus.type === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" /> : <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />}
                <span>{changePassStatus.message}</span>
              </div>
            )}

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!oldPassword) {
                  setChangePassStatus({ type: 'error', message: 'لطفاً رمز عبور فعلی خود را وارد کنید.' });
                  return;
                }
                if (newPassword !== confirmPassword) {
                  setChangePassStatus({ type: 'error', message: 'رمز عبور جدید با تکرار آن مطابقت ندارد.' });
                  return;
                }
                if (newPassword.length < 4) {
                  setChangePassStatus({ type: 'error', message: 'رمز عبور جدید باید حداقل ۴ کاراکتر باشد.' });
                  return;
                }

                const res = await changePassword(currentUser.id, oldPassword, newPassword);
                if (res.success) {
                  setChangePassStatus({ type: 'success', message: res.message });
                  setTimeout(() => {
                    setShowChangePassModal(false);
                    setChangePassStatus(null);
                  }, 1200);
                } else {
                  setChangePassStatus({ type: 'error', message: res.message });
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">رمز عبور فعلی:</label>
                <div className="relative">
                  <input
                    type={showOldPass ? 'text' : 'password'}
                    required
                    value={oldPassword}
                    onChange={(e) => setOldPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 pr-3 pl-9 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:border-indigo-500 focus:outline-none font-mono"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOldPass(!showOldPass)}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                  >
                    {showOldPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">رمز عبور جدید:</label>
                <div className="relative">
                  <input
                    type={showNewPass ? 'text' : 'password'}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 pr-3 pl-9 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:border-indigo-500 focus:outline-none font-mono"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPass(!showNewPass)}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                  >
                    {showNewPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                {newPassword.length > 0 && (
                  <div className="mt-1.5 flex items-center justify-between text-[10px]">
                    <span className="text-slate-500">
                      قدرت رمز:{' '}
                      <strong className={
                        evaluatePasswordStrength(newPassword).score >= 3 ? 'text-emerald-600' :
                        evaluatePasswordStrength(newPassword).score === 2 ? 'text-amber-600' : 'text-rose-500'
                      }>
                        {evaluatePasswordStrength(newPassword).label}
                      </strong>
                    </span>
                    <div className="flex gap-1 w-16 h-1 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          evaluatePasswordStrength(newPassword).score >= 3 ? 'bg-emerald-500 w-full' :
                          evaluatePasswordStrength(newPassword).score === 2 ? 'bg-amber-500 w-2/3' : 'bg-rose-500 w-1/3'
                        }`}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">تکرار رمز عبور جدید:</label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:border-indigo-500 focus:outline-none font-mono"
                  dir="ltr"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setShowChangePassModal(false);
                    setChangePassStatus(null);
                  }}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-indigo-600/20 flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>ذخیره و رمزنگاری رمز جدید</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </header>
  );
};
