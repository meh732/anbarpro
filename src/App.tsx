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
import { ShieldAlert, Lock, RefreshCw, X, Sparkles } from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';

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
    kind: 'server_reloaded' | 'update_available';
    versionLabel: string;
  } | null>(null);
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

    void checkServerVersionForClient();
    const timer = setInterval(() => {
      void checkServerVersionForClient();
    }, 90000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [getApiUrl, dismissedNoticeVersion]);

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
      <div className="min-h-screen w-full bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-6 font-vazir" dir="rtl">
        <div className="w-14 h-14 rounded-2xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 mb-4 animate-pulse">
          <Lock className="w-7 h-7" />
        </div>
        <div className="text-sm font-black text-white">در حال بررسی قفل سخت‌افزاری و لایسنس سرور...</div>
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
        <div className="bg-white border border-rose-200 rounded-3xl p-8 text-center max-w-md mx-auto my-12 shadow-sm space-y-4">
          <div className="w-16 h-16 bg-rose-50 text-rose-600 rounded-2xl mx-auto flex items-center justify-center">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <div>
            <h3 className="font-black text-slate-800 text-xl">دسترسی مسدود است</h3>
            <p className="text-sm text-slate-500 mt-2 font-medium leading-relaxed">
              حساب کاربری شما (<span className="text-slate-800 font-bold">{currentUser.fullName}</span>) مجوز لازم برای مشاهده این بخش را ندارد.
            </p>
          </div>
          <button
            onClick={() => setActiveTab('dashboard')}
            className="bg-slate-900 text-white px-6 py-3 rounded-xl font-bold w-full hover:bg-slate-800 transition-colors shadow-lg cursor-pointer mt-4"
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
    <div className={`flex h-screen bg-transparent text-slate-900 overflow-hidden font-vazir ${isRtl ? 'text-right' : 'text-left'} relative`} dir={isRtl ? 'rtl' : 'ltr'}>
      
      {/* Background Ambient Fluid Blobs for Glass Refraction & Water Droplets */}
      {!liteMode && (
        <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
          <div className="absolute top-[5%] left-[2%] w-[480px] h-[480px] bg-gradient-to-tr from-indigo-500/45 via-purple-500/40 to-pink-500/40 blur-[35px] liquid-blob-1"></div>
          <div className="absolute bottom-[8%] right-[2%] w-[550px] h-[550px] bg-gradient-to-br from-pink-500/40 via-rose-500/35 to-indigo-500/40 blur-[40px] liquid-blob-2"></div>
          <div className="absolute top-[35%] right-[20%] w-[440px] h-[440px] bg-gradient-to-r from-teal-400/40 via-cyan-400/35 to-blue-500/40 blur-[30px] liquid-blob-3"></div>
          
          {/* Glass Water Droplets */}
          <div className="glass-droplet droplet-anim-1 top-[15%] left-[25%] w-16 h-16 rounded-[45%_55%_50%_50%_/_50%_50%_50%_50%]"></div>
          <div className="glass-droplet droplet-anim-2 bottom-[20%] left-[10%] w-20 h-20 rounded-[50%_50%_40%_60%_/_45%_55%_45%_55%]"></div>
          <div className="glass-droplet droplet-anim-3 top-[45%] right-[8%] w-12 h-12 rounded-[55%_45%_55%_45%_/_50%_50%_50%_50%]"></div>
          <div className="glass-droplet droplet-anim-1 bottom-[40%] right-[30%] w-24 h-24 rounded-[40%_60%_50%_50%_/_50%_40%_60%_50%]"></div>
          <div className="glass-droplet droplet-anim-2 top-[8%] right-[40%] w-14 h-14 rounded-[50%_50%_50%_50%]"></div>
        </div>
      )}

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
              <div className={`px-4 py-2.5 rounded-2xl border shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs ${
                clientUpdateNotice.kind === 'server_reloaded'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-indigo-50 border-indigo-200 text-indigo-950'
              }`}>
                <div className="flex items-center gap-2 font-bold">
                  <Sparkles className={`w-4 h-4 shrink-0 ${clientUpdateNotice.kind === 'server_reloaded' ? 'text-emerald-600' : 'text-indigo-600'}`} />
                  <span>
                    {clientUpdateNotice.kind === 'server_reloaded'
                      ? `سرور مرکزی به نسخه جدید (v${clientUpdateNotice.versionLabel}) بروزرسانی شد! برای هماهنگی کلاینت، صفحه را بارگذاری مجدد کنید.`
                      : `پیام بروزرسانی: نسخه جدید ${clientUpdateNotice.versionLabel} برای سرور مرکزی در گیت‌هاب موجود است.`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {clientUpdateNotice.kind === 'server_reloaded' && (
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>بارگذاری مجدد</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (clientUpdateNotice.kind === 'update_available') {
                        setDismissedNoticeVersion(clientUpdateNotice.versionLabel);
                      }
                      setClientUpdateNotice(null);
                    }}
                    className="p-1 text-slate-500 hover:text-slate-800 rounded-lg cursor-pointer"
                    title="بستن پیام"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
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
