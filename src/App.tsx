import React, { useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Sidebar } from './components/Sidebar';
import { Navbar } from './components/Navbar';
import { BottomNavigation } from './components/BottomNavigation';
import { BarcodeModal } from './components/BarcodeModal';
import { GlobalBarcodeScanner } from './components/GlobalBarcodeScanner';
import { LoginView } from './components/LoginView';
import { SetupView } from './components/SetupView';
import { DashboardView } from './components/DashboardView';
import { ItemsView } from './components/ItemsView';
import { WarehousesView } from './components/WarehousesView';
import { StockMovementView } from './components/StockMovementView';
import { TransfersView } from './components/TransfersView';
import { PurchaseRequestsView } from './components/PurchaseRequestsView';
import { ProjectsView } from './components/ProjectsView';
import { BOMView } from './components/BOMView';
import { OperatorLoggerView } from './components/OperatorLoggerView';
import { OperatorPerformanceView } from './components/OperatorPerformanceView';
import { TraceabilityView } from './components/TraceabilityView';
import { ReportsView } from './components/ReportsView';
import { AuditLogsView } from './components/AuditLogsView';
import { BackupView } from './components/BackupView';
import { StockCountingView } from './components/StockCountingView';
import { ContractorsView } from './components/ContractorsView';
import { KardexView } from './components/KardexView';
import { ChatView } from './components/ChatView';
import { IncomingMessageBanner } from './components/IncomingMessageBanner';
import { ServerClientSetupModal } from './components/ServerClientSetupModal';
import { ContextualOnboardingHint } from './components/ContextualOnboardingHint';
import { ShieldAlert, Lock, RefreshCw, X, Sparkles, Download } from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { isElectronRuntime, isTauriRuntime } from './utils/hardwareLicense';

const MainContent: React.FC = () => {
  const { 
    activeTab, setActiveTab, isScannerOpen, setIsScannerOpen, 
    language, isAuthenticated, hasTabPermission, currentUser,
    isInstalled, isNodeAuthorized, isCheckingLicense, liteMode, getApiUrl
  } = useApp();

  const [isOpenMobile, setIsOpenMobile] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const initialClientAppVersionRef = React.useRef<string | null>(null);
  const [clientUpdateNotice, setClientUpdateNotice] = useState<{
    kind: 'server_reloaded' | 'update_available' | 'client_installer_available';
    versionLabel: string;
    downloadUrl?: string;
    sizeLabel?: string;
    fileName?: string;
  } | null>(null);
  const [clientInstallerBusy, setClientInstallerBusy] = useState(false);
  const [clientInstallerError, setClientInstallerError] = useState<string | null>(null);
  const [dismissedNoticeVersion, setDismissedNoticeVersion] = useState<string | null>(null);

  React.useEffect(() => {
    const isClientDevice = (() => {
      try {
        const winAny = window as any;
        if (winAny.__ANBARMEH_ELECTRON__?.edition === 'client') return true;
        if (winAny.__ANBARMEH_ELECTRON__?.edition === 'server') return false;
        if (localStorage.getItem('electro_stock_db_v1_node_mode') === 'client') return true;
        const h = window.location.hostname;
        return h !== '127.0.0.1' && h !== 'localhost' && h !== '::1' && h !== 'tauri.localhost';
      } catch {
        return false;
      }
    })();

    if (!isClientDevice) return;

    let cancelled = false;
    const checkServerVersionForClient = async () => {
      try {
        const res = await fetch(getApiUrl('/api/health'));
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => null);
        if (!data || cancelled) return;

        const liveVer = String(data.appVersion || '').trim();
        if (liveVer) {
          if (!initialClientAppVersionRef.current) {
            initialClientAppVersionRef.current = liveVer;
          } else if (initialClientAppVersionRef.current !== liveVer) {
            setClientUpdateNotice({
              kind: 'server_reloaded',
              versionLabel: liveVer,
            });
            return;
          }
        }

        if (data.latestAvailableUpdate?.hasUpdate && data.latestAvailableUpdate?.tagName) {
          const tag = String(data.latestAvailableUpdate.tagName);
          if (dismissedNoticeVersion !== tag) {
            setClientUpdateNotice({
              kind: 'update_available',
              versionLabel: tag,
            });
          }
        }
      } catch {}
    };

    const checkDesktopClientInstallerUpdate = async () => {
      try {
        const winAny = window as any;
        const isElectronClient = isElectronRuntime() && winAny.__ANBARMEH_ELECTRON__?.edition === 'client';
        const isTauriApp = isTauriRuntime();
        if (!isElectronClient && !isTauriApp) return;

        let installedVersion = '';
        if (isElectronClient && typeof winAny.__ANBARMEH_ELECTRON__?.getAppVersion === 'function') {
          installedVersion = String(await winAny.__ANBARMEH_ELECTRON__.getAppVersion().catch(() => ''));
        } else if (isTauriApp && typeof winAny.__TAURI__?.invoke === 'function') {
          installedVersion = String(await winAny.__TAURI__.invoke('get_app_version').catch(() => ''));
        }
        if (!installedVersion) return;

        const runtimeParam = isTauriApp ? 'tauri' : 'electron';
        const res = await fetch(
          getApiUrl(`/api/client-releases/latest?runtime=${encodeURIComponent(runtimeParam)}&currentVersion=${encodeURIComponent(installedVersion)}`)
        );
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => null);
        if (!data?.success || !data.updateAvailable || !data.latest || cancelled) return;

        const nextVer = String(data.latest.version || '').trim();
        if (!nextVer || dismissedNoticeVersion === `client:${nextVer}`) return;
        setClientUpdateNotice({
          kind: 'client_installer_available',
          versionLabel: nextVer,
          downloadUrl: String(data.latest.downloadUrl || ''),
          sizeLabel: String(data.latest.sizeLabel || ''),
          fileName: String(data.latest.fileName || ''),
        });
      } catch {}
    };

    void checkServerVersionForClient();
    void checkDesktopClientInstallerUpdate();
    const timer = setInterval(() => {
      void checkServerVersionForClient();
      void checkDesktopClientInstallerUpdate();
    }, 90000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [getApiUrl, dismissedNoticeVersion]);

  const handleInstallClientUpdate = async () => {
    if (!clientUpdateNotice || clientUpdateNotice.kind !== 'client_installer_available' || !clientUpdateNotice.downloadUrl) {
      return;
    }
    setClientInstallerError(null);
    setClientInstallerBusy(true);
    try {
      const winAny = window as any;
      if (isElectronRuntime() && typeof winAny.__ANBARMEH_ELECTRON__?.installClientUpdate === 'function') {
        const res = await winAny.__ANBARMEH_ELECTRON__.installClientUpdate(clientUpdateNotice.downloadUrl);
        if (!res?.success) {
          setClientInstallerError(res?.message || 'خطا در دانلود یا اجرای فایل آپدیت.');
          setClientInstallerBusy(false);
        }
        return;
      }

      // Tauri / fallback: download installer from the trusted server origin
      const fullUrl = getApiUrl(clientUpdateNotice.downloadUrl);
      const a = document.createElement('a');
      a.href = fullUrl;
      a.download = clientUpdateNotice.fileName || 'AnbarMeh-Client-Update.exe';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setClientInstallerBusy(false);
    } catch {
      setClientInstallerError('عدم موفقیت در شروع دانلود نسخه جدید.');
      setClientInstallerBusy(false);
    }
  };

  React.useEffect(() => {
    if (liteMode) {
      document.body.classList.add('lite-mode-active');
    } else {
      document.body.classList.remove('lite-mode-active');
    }
  }, [liteMode]);

  // Global print event listeners to ensure clean printouts when user presses Ctrl+P or browser Print
  React.useEffect(() => {
    const handleBeforePrint = () => {
      const hasModal = document.querySelector(
        '.print-portal-modal, #printable-official-doc, #printable-contractor-statement, #printable-batch-barcodes, .batch-barcode-modal-wrapper'
      );
      if (hasModal) {
        document.body.classList.add('printing-modal');
      }
    };

    const handleAfterPrint = () => {
      // Don't remove if modal is still open, will be handled by modal cleanup
      const hasModal = document.querySelector(
        '.print-portal-modal, #printable-official-doc, #printable-contractor-statement, #printable-batch-barcodes, .batch-barcode-modal-wrapper'
      );
      if (!hasModal) {
        document.body.classList.remove('printing-modal', 'printing-batch-barcodes');
      }
    };

    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);

    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, []);

  // 1. Hardware License & Network Role Gate (100% Unbypassable)
  if (isCheckingLicense) {
    return (
      <div className="min-h-screen w-full bg-slate-900 text-slate-100 flex flex-col items-center justify-center p-6 font-vazir" dir="rtl">
        <div className="w-12 h-12 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center text-sky-300 mb-4">
          <Lock className="w-6 h-6" />
        </div>
        <div className="text-sm font-bold text-white">در حال بررسی قفل سخت‌افزاری و لایسنس سرور...</div>
      </div>
    );
  }

  if (!isNodeAuthorized) {
    return <ServerClientSetupModal isOpen={true} mandatory={true} />;
  }

  if (!isInstalled) {
    return <SetupView />;
  }

  if (!isAuthenticated) {
    return <LoginView />;
  }

  const renderView = () => {
    if (!hasTabPermission(activeTab)) {
      return (
        <div className="bg-white border border-rose-200 rounded-2xl p-8 text-center max-w-md mx-auto my-12 shadow-sm space-y-4">
          <div className="w-14 h-14 bg-rose-50 text-rose-700 rounded-xl mx-auto flex items-center justify-center border border-rose-100">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <div>
            <h3 className="font-bold text-slate-900 text-lg">دسترسی مسدود است</h3>
            <p className="text-sm text-slate-500 mt-2 font-medium leading-relaxed">
              حساب کاربری شما (<span className="text-slate-800 font-bold">{currentUser.fullName}</span>) مجوز لازم برای مشاهده این بخش را ندارد.
            </p>
          </div>
          <button
            onClick={() => setActiveTab('dashboard')}
            className="bg-[var(--erp-accent)] text-white px-6 py-2.5 rounded-[var(--erp-btn-radius)] font-bold w-full hover:bg-[var(--erp-accent-hover)] transition-colors cursor-pointer mt-4"
          >
            بازگشت به داشبورد
          </button>
        </div>
      );
    }

    switch (activeTab) {
      case 'dashboard': return <DashboardView />;
      case 'chat': return <ChatView />;
      case 'items': return <ItemsView />;
      case 'kardex': return <KardexView />;
      case 'warehouses': return <WarehousesView />;
      case 'stock_counting': return <StockCountingView />;
      case 'stock_movement':
      case 'movements': return <StockMovementView />;
      case 'transfers': return <TransfersView />;
      case 'requests':
      case 'purchase-requests': return <PurchaseRequestsView />;
      case 'projects': return <ProjectsView />;
      case 'contractors': return <ContractorsView />;
      case 'bom': return <BOMView />;
      case 'operator_logger':
      case 'operator-logger': return <OperatorLoggerView />;
      case 'operator_perf':
      case 'operator-performance': return <OperatorPerformanceView />;
      case 'traceability': return <TraceabilityView />;
      case 'reports': return <ReportsView />;
      case 'backup': return <BackupView />;
      case 'audit_backup':
      case 'audit-logs': return <AuditLogsView />;
      default: return <DashboardView />;
    }
  };

  const isRtl = language === 'fa';

  return (
    <div className={`flex h-screen bg-transparent text-[var(--erp-text)] overflow-hidden font-vazir ${isRtl ? 'text-right' : 'text-left'} relative`} dir={isRtl ? 'rtl' : 'ltr'}>
      
      {/* Sidebar Navigation */}
      <Sidebar 
        isOpenMobile={isOpenMobile} 
        setIsOpenMobile={setIsOpenMobile}
        isCollapsed={isCollapsed}
        setIsCollapsed={setIsCollapsed}
      />

      {/* Main Content Area (offset by Sidebar width on desktop) */}
      <div className={`flex-1 flex flex-col min-w-0 h-screen transition-all duration-300 relative z-10 ${
        isRtl 
          ? (isCollapsed ? 'lg:mr-20' : 'lg:mr-72')
          : (isCollapsed ? 'lg:ml-20' : 'lg:ml-72')
      }`}>
        
        {/* Top Header Navbar */}
        <Navbar 
          onToggleMobileSidebar={() => setIsOpenMobile(true)}
          isCollapsed={isCollapsed}
        />
        
        {/* Scrollable View Area */}
        <main className={`flex-1 overflow-y-auto custom-scrollbar ${activeTab === 'chat' ? 'p-0 sm:p-4 md:p-6 lg:p-8 flex flex-col' : 'p-2 sm:p-4 md:p-6 lg:p-8'}`}>
          {clientUpdateNotice && (
            <div className="mx-auto w-full max-w-[1500px] mb-3 px-2 sm:px-0">
              <div className={`px-4 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs ${
                clientUpdateNotice.kind === 'server_reloaded'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-slate-50 border-slate-300 text-slate-900'
              }`}>
                <div className="flex items-center gap-2 font-bold">
                  <Sparkles className={`w-4 h-4 shrink-0 ${clientUpdateNotice.kind === 'server_reloaded' ? 'text-emerald-700' : 'text-[var(--erp-accent-text)]'}`} />
                  <span>
                    {clientUpdateNotice.kind === 'server_reloaded'
                      ? `سرور مرکزی به نسخه جدید (v${clientUpdateNotice.versionLabel}) بروزرسانی شد! برای هماهنگی کلاینت، صفحه را بارگذاری مجدد کنید.`
                      : clientUpdateNotice.kind === 'client_installer_available'
                      ? `نسخه جدید برنامه کلاینت (v${clientUpdateNotice.versionLabel}${clientUpdateNotice.sizeLabel ? ` — ${clientUpdateNotice.sizeLabel}` : ''}) روی سرور آماده دانلود و نصب است.`
                      : `پیام بروزرسانی: نسخه جدید ${clientUpdateNotice.versionLabel} برای سرور مرکزی در گیت‌هاب موجود است.`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {clientUpdateNotice.kind === 'server_reloaded' && (
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>بارگذاری مجدد</span>
                    </button>
                  )}
                  {clientUpdateNotice.kind === 'client_installer_available' && (
                    <button
                      type="button"
                      disabled={clientInstallerBusy}
                      onClick={handleInstallClientUpdate}
                      className="px-3 py-1.5 bg-[var(--erp-accent)] hover:opacity-90 disabled:opacity-60 text-white rounded-lg font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{clientInstallerBusy ? 'در حال دانلود و آماده‌سازی...' : 'دانلود و به‌روزرسانی'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (clientUpdateNotice.kind === 'update_available') {
                        setDismissedNoticeVersion(clientUpdateNotice.versionLabel);
                      } else if (clientUpdateNotice.kind === 'client_installer_available') {
                        setDismissedNoticeVersion(`client:${clientUpdateNotice.versionLabel}`);
                      }
                      setClientInstallerError(null);
                      setClientUpdateNotice(null);
                    }}
                    className="p-1 text-slate-500 hover:text-slate-800 rounded-lg cursor-pointer"
                    title="بستن پیام"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {clientInstallerError && (
                  <div className="w-full text-[11px] font-semibold text-rose-700 pt-1">
                    {clientInstallerError}
                  </div>
                )}
              </div>
            </div>
          )}
          <div className={`mx-auto w-full ${activeTab === 'chat' ? 'h-full flex-1 pb-18 sm:pb-0' : 'max-w-[1500px] pb-20 sm:pb-24 space-y-4 sm:space-y-6'}`}>
            {renderView()}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <BottomNavigation />

      {/* Global Hardware Barcode Scanner Listener & Real-time Action Banner */}
      <GlobalBarcodeScanner />

      {/* Prominent Real-time Incoming Message Alert Banner */}
      <IncomingMessageBanner />

      {/* Per-user Contextual Onboarding Guide (auto-hides after 2 views per section) */}
      <ContextualOnboardingHint />

      {/* Barcode Scanner Modal */}
      {isScannerOpen && (
        <BarcodeModal onClose={() => setIsScannerOpen(false)} />
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <MainContent />
      </AppProvider>
    </ErrorBoundary>
  );
}
