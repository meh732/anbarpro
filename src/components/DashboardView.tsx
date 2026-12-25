import React, { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  Boxes, Warehouse, ArrowDownUp, FileCheck, ArrowLeftRight,
  Factory, Building2, Cpu, ClipboardList, Users, SearchCheck,
  Settings, ShieldCheck, ClipboardCheck, LayoutGrid, Package, 
  AlertTriangle, Activity, TrendingUp, Clock, CheckCircle2,
  ChevronLeft, Sparkles, Send, Bell, Truck, FileText, Check, 
  Eye, ArrowUpRight, UserCheck, Inbox, ShieldAlert, ShoppingBag, 
  Layers, ArrowRight
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

export const DashboardView: React.FC = () => {
  const { 
    setActiveTab, hasTabPermission, items, purchaseRequests, 
    inventory, stockInDocs, stockOutDocs, transfers, 
    stockCountings, projects, currentUser, updatePurchaseRequestStatus,
    hasActionPermission, boms, liteMode
  } = useApp();

  const chartPrimaryColor = liteMode ? '#1d4ed8' : '#0f766e';
  const chartOutColor = '#c2410c';

  const [selectedWorkflowFilter, setSelectedWorkflowFilter] = useState<'all' | 'purchase' | 'transfer' | 'docs' | 'production'>('all');
  const [chartRange, setChartRange] = useState<'7d' | '30d'>('7d');
  const [quickActionMsg, setQuickActionMsg] = useState<string | null>(null);

  const canEdit = hasActionPermission('edit');

  // ==========================================
  // Calculated Workflow Queues & Pending Metrics
  // ==========================================

  // 1. Purchase Requests
  const pendingPurchaseReqs = useMemo(() => {
    return purchaseRequests.filter(r => r.status === 'Pending');
  }, [purchaseRequests]);

  const urgentPurchaseReqsCount = useMemo(() => {
    return purchaseRequests.filter(r => r.status === 'Pending' && (r.urgency === 'Immediate' || r.urgency === 'High')).length;
  }, [purchaseRequests]);

  const procuringReqsCount = useMemo(() => {
    return purchaseRequests.filter(r => r.status === 'Purchase_Needed').length;
  }, [purchaseRequests]);

  const mySubmittedRequests = useMemo(() => {
    return purchaseRequests.filter(r => 
      r.requesterName === currentUser.fullName || 
      (currentUser.department && r.requestingUnit.includes(currentUser.department))
    );
  }, [purchaseRequests, currentUser]);

  // 2. Transfers
  const pendingTransfers = useMemo(() => {
    return transfers.filter(t => t.status === 'Pending');
  }, [transfers]);

  const inTransitTransfers = useMemo(() => {
    return transfers.filter(t => t.status === 'InTransit');
  }, [transfers]);

  // 3. Draft Stock In & Stock Out Docs
  const draftStockInDocs = useMemo(() => {
    return stockInDocs.filter(d => d.status === 'Draft');
  }, [stockInDocs]);

  const draftStockOutDocs = useMemo(() => {
    return stockOutDocs.filter(d => d.status === 'Draft');
  }, [stockOutDocs]);

  const totalDraftDocsCount = draftStockInDocs.length + draftStockOutDocs.length;

  // 4. Stock Countings
  const activeStockCountings = useMemo(() => {
    return stockCountings.filter(s => s.status === 'InCounting' || s.status === 'PendingReview');
  }, [stockCountings]);

  // 5. Projects & Production Steps
  const pendingProductionSteps = useMemo(() => {
    const list: { project: typeof projects[0]; step: typeof projects[0]['steps'][0] }[] = [];
    projects.forEach(proj => {
      if (proj.status === 'Active' || proj.status === 'Planning') {
        proj.steps?.forEach(st => {
          if (st.status === 'Pending') {
            list.push({ project: proj, step: st });
          }
        });
      }
    });
    return list;
  }, [projects]);

  // 6. Low stock items
  const lowStockItems = useMemo(() => {
    return items.filter(it => {
      const totalQty = inventory.filter(i => i.itemId === it.id || i.itemId === it.code).reduce((s, c) => s + c.quantity, 0);
      return totalQty <= it.minStock;
    });
  }, [items, inventory]);

  // 7. BOMs with critical component shortages
  const bomsWithShortage = useMemo(() => {
    return boms.filter(bom => {
      return bom.items.some(bi => {
        const itemObj = items.find(i => i.id === bi.itemId || i.code === bi.itemId);
        const itemBalances = inventory.filter(inv => inv.itemId === bi.itemId || (itemObj && inv.itemId === itemObj.code));
        const totalStock = itemBalances.reduce((acc, curr) => acc + (curr.quantity || 0), 0);
        const reservedQty = itemBalances.reduce((acc, curr) => acc + (curr.reservedQuantity || 0), 0);
        const freeStock = Math.max(0, totalStock - reservedQty);
        const scrapAllowance = (bi as any).scrapAllowanceQty || (bi.scrapAllowancePercent ? (bi.quantityNeeded * bi.scrapAllowancePercent / 100) : 0);
        return freeStock < (bi.quantityNeeded + scrapAllowance);
      });
    });
  }, [boms, items, inventory]);

  // Total items requiring immediate action across the entire workflow
  const totalPendingActionCount = 
    pendingPurchaseReqs.length + 
    pendingTransfers.length + 
    inTransitTransfers.length + 
    totalDraftDocsCount + 
    activeStockCountings.length +
    pendingProductionSteps.length +
    bomsWithShortage.length;


  // ==========================================
  // Quick 1-Click Action Handler on Dashboard
  // ==========================================
  const handleQuickApprovePurchase = (e: React.MouseEvent, reqId: string, reqNum: string) => {
    e.stopPropagation();
    updatePurchaseRequestStatus(reqId, 'Approved_InStock');
    setQuickActionMsg(`درخواست ${reqNum} با موفقیت تایید شد و به انبار جهت تحویل ارجاع گردید.`);
    setTimeout(() => setQuickActionMsg(null), 4000);
  };

  const handleQuickMarkPurchasing = (e: React.MouseEvent, reqId: string, reqNum: string) => {
    e.stopPropagation();
    updatePurchaseRequestStatus(reqId, 'Purchase_Needed');
    setQuickActionMsg(`درخواست ${reqNum} جهت خرید به کارتابل واحد بازرگانی و تامین ارسال شد.`);
    setTimeout(() => setQuickActionMsg(null), 4000);
  };

  // ==========================================
  // Dynamic Active Workflow Tiles (فقط کارتابل‌های دارای آیتم معلق)
  // ==========================================
  const activeWorkflowTiles = useMemo(() => {
    const tiles: Array<{
      id: 'purchase' | 'transfer' | 'docs' | 'counting' | 'production' | 'my_requests' | 'bom';
      tab: string;
      title: string;
      subtitle: string;
      count: number;
      badgeText: string;
      actionText: string;
      icon: any;
      iconBg: string;
      cardBg: string;
      textColor: string;
      isUrgent?: boolean;
    }> = [];

    // 1. Purchase Requests
    if (pendingPurchaseReqs.length > 0) {
      tiles.push({
        id: 'purchase',
        tab: 'requests',
        title: 'درخواست‌های خرید و تامین',
        subtitle: urgentPurchaseReqsCount > 0 ? `${urgentPurchaseReqsCount} مورد فوری / خیلی مهم` : 'منتظر تایید مدیر و اقدام تدارکات',
        count: pendingPurchaseReqs.length,
        badgeText: `${pendingPurchaseReqs.length} تایید نشده`,
        actionText: 'ورود به کارتابل خرید',
        icon: FileCheck,
        iconBg: 'bg-rose-50 text-rose-700 border border-rose-200',
        cardBg: 'erp-card hover:border-rose-300',
        textColor: 'text-rose-700',
        isUrgent: urgentPurchaseReqsCount > 0,
      });
    }

    // 2. Transfers
    const transfersCount = pendingTransfers.length + inTransitTransfers.length;
    if (transfersCount > 0) {
      tiles.push({
        id: 'transfer',
        tab: 'transfers',
        title: 'حواله‌های انتقال بین انبار',
        subtitle: pendingTransfers.length > 0 ? `${pendingTransfers.length} منتظر ارسال مبدا` : `${inTransitTransfers.length} در حال حمل و تحویل`,
        count: transfersCount,
        badgeText: `${transfersCount} در انتظار`,
        actionText: 'ورود به کارتابل انتقالات',
        icon: ArrowLeftRight,
        iconBg: 'bg-amber-50 text-amber-800 border border-amber-200',
        cardBg: 'erp-card hover:border-amber-300',
        textColor: 'text-amber-800',
      });
    }

    // 3. Draft Stock In & Stock Out
    if (totalDraftDocsCount > 0) {
      tiles.push({
        id: 'docs',
        tab: 'stock_movement',
        title: 'رسید و حواله ورود/خروج',
        subtitle: `${draftStockInDocs.length} رسید ورود • ${draftStockOutDocs.length} حواله خروج`,
        count: totalDraftDocsCount,
        badgeText: `${totalDraftDocsCount} پیش‌نویس`,
        actionText: 'ورود به اسناد انبارداری',
        icon: ArrowDownUp,
        iconBg: 'bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)] border border-[var(--erp-accent-border)]',
        cardBg: 'erp-card hover:border-[var(--erp-accent-border)]',
        textColor: 'text-[var(--erp-accent-text)]',
      });
    }

    // 4. Stock Counting
    if (activeStockCountings.length > 0) {
      tiles.push({
        id: 'counting',
        tab: 'stock_counting',
        title: 'انبارگردانی و مغایرت‌ها',
        subtitle: 'دوره‌های در حال شمارش و بررسی مغایرت',
        count: activeStockCountings.length,
        badgeText: `${activeStockCountings.length} دوره باز`,
        actionText: 'ورود به انبارگردانی',
        icon: ClipboardCheck,
        iconBg: 'bg-teal-50 text-teal-800 border border-teal-200',
        cardBg: 'erp-card hover:border-teal-300',
        textColor: 'text-teal-800',
      });
    }

    // 5. Production Steps
    if (pendingProductionSteps.length > 0) {
      tiles.push({
        id: 'production',
        tab: 'projects',
        title: 'تحویل قطعات و مراحل تولید',
        subtitle: `${pendingProductionSteps.length} مرحله منتظر تحویل قطعه به اپراتور`,
        count: pendingProductionSteps.length,
        badgeText: `${pendingProductionSteps.length} مرحله باز`,
        actionText: 'ورود به مدیریت پروژه‌ها',
        icon: Factory,
        iconBg: 'bg-sky-50 text-sky-800 border border-sky-200',
        cardBg: 'erp-card hover:border-sky-300',
        textColor: 'text-sky-800',
      });
    }

    // 6. BOMs with component shortage
    if (bomsWithShortage.length > 0) {
      tiles.push({
        id: 'bom',
        tab: 'bom',
        title: 'کسری قطعات فرمول ساخت (BOM)',
        subtitle: `${bomsWithShortage.length} محصول دارای کسری موجودی قطعات خط تولید`,
        count: bomsWithShortage.length,
        badgeText: `${bomsWithShortage.length} کسری فرمول`,
        actionText: 'مشاهده فرمول‌ها و رفع کسری',
        icon: Cpu,
        iconBg: 'bg-rose-50 text-rose-700 border border-rose-200',
        cardBg: 'erp-card hover:border-rose-300',
        textColor: 'text-rose-700',
        isUrgent: true,
      });
    }

    // 7. My Active Requests
    const myPendingReqs = mySubmittedRequests.filter(r => r.status === 'Pending' || r.status === 'Purchase_Needed');
    if (myPendingReqs.length > 0) {
      tiles.push({
        id: 'my_requests',
        tab: 'requests',
        title: 'درخواست‌های ارسالی من',
        subtitle: 'پیگیری لحظه‌ای وضعیت تایید و تامین اقلام شما',
        count: myPendingReqs.length,
        badgeText: `${myPendingReqs.length} در جریان`,
        actionText: 'مشاهده و پیگیری',
        icon: Send,
        iconBg: 'bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)] border border-[var(--erp-accent-border)]',
        cardBg: 'erp-card hover:border-[var(--erp-accent-border)]',
        textColor: 'text-[var(--erp-accent-text)]',
      });
    }

    return tiles;
  }, [
    pendingPurchaseReqs, urgentPurchaseReqsCount, pendingTransfers, 
    inTransitTransfers, totalDraftDocsCount, draftStockInDocs, 
    draftStockOutDocs, activeStockCountings, pendingProductionSteps, 
    bomsWithShortage, mySubmittedRequests
  ]);


  // Standard module tiles (warm, crisp, human-friendly color variety)
  const standardTiles = [
    { id: 'items', label: 'کالاها و قطعات', icon: Boxes, color: 'bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)]', count: items.length, badgeColor: 'bg-[var(--erp-surface-subtle)] text-[var(--erp-text-secondary)] border border-[var(--erp-border)]' },
    { id: 'kardex', label: 'کاردکس کالا و انبار', icon: ClipboardList, color: 'bg-sky-50 text-sky-700', count: null, badgeColor: '' },
    { id: 'warehouses', label: 'انبارها و قفسه‌ها', icon: Warehouse, color: 'bg-emerald-50 text-emerald-700', count: null, badgeColor: '' },
    { id: 'stock_movement', label: 'ورود و خروج', icon: ArrowDownUp, color: 'bg-teal-50 text-teal-700', count: totalDraftDocsCount > 0 ? `${totalDraftDocsCount} پیش‌نویس` : null, badgeColor: 'bg-teal-50 text-teal-800 border border-teal-200' },
    { id: 'transfers', label: 'انتقال بین انبار', icon: ArrowLeftRight, color: 'bg-amber-50 text-amber-700', count: (pendingTransfers.length + inTransitTransfers.length) > 0 ? `${pendingTransfers.length + inTransitTransfers.length} در انتظار` : null, badgeColor: 'bg-amber-50 text-amber-800 border border-amber-200' },
    { id: 'requests', label: 'درخواست‌های خرید', icon: FileCheck, color: 'bg-rose-50 text-rose-700', count: pendingPurchaseReqs.length > 0 ? `${pendingPurchaseReqs.length} تایید نشده` : null, badgeColor: 'bg-rose-50 text-rose-700 border border-rose-200' },
    { id: 'projects', label: 'پروژه‌های تولید', icon: Factory, color: 'bg-sky-50 text-sky-800', count: `${projects.length} پروژه`, badgeColor: 'bg-[var(--erp-surface-subtle)] text-[var(--erp-text-secondary)] border border-[var(--erp-border)]' },
    { id: 'contractors', label: 'پیمانکاران', icon: Building2, color: 'bg-stone-100 text-stone-700', count: null, badgeColor: '' },
    { id: 'bom', label: 'فرمول ساخت (BOM)', icon: Cpu, color: 'bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)]', count: null, badgeColor: '' },
    { id: 'operator_logger', label: 'ثبت شیفت اپراتور', icon: ClipboardList, color: 'bg-emerald-50 text-emerald-700', count: null, badgeColor: '' },
    { id: 'operator_perf', label: 'راندمان اپراتور', icon: Users, color: 'bg-amber-50 text-amber-800', count: null, badgeColor: '' },
    { id: 'traceability', label: 'رهگیری قطعات', icon: SearchCheck, color: 'bg-sky-50 text-sky-700', count: null, badgeColor: '' },
    { id: 'stock_counting', label: 'انبارگردانی', icon: ClipboardCheck, color: 'bg-teal-50 text-teal-700', count: activeStockCountings.length > 0 ? `${activeStockCountings.length} فعال` : null, badgeColor: 'bg-teal-50 text-teal-800 border border-teal-200' },
    { id: 'backup', label: 'پشتیبان و دیتابیس', icon: Settings, color: 'bg-stone-100 text-stone-700', count: null, badgeColor: '' },
  ];

  // Real aggregated inbound / outbound chart data from confirmed documents
  const chartData = useMemo(() => {
    const byDate = new Map<string, { name: string; ورود: number; خروج: number }>();
    const addEntry = (dateRaw: string | undefined, qty: number, kind: 'in' | 'out') => {
      const key = (dateRaw || '').trim().split(' ')[0] || 'نامشخص';
      const existing = byDate.get(key) || { name: key, ورود: 0, خروج: 0 };
      if (kind === 'in') existing.ورود += qty;
      else existing.خروج += qty;
      byDate.set(key, existing);
    };

    stockInDocs
      .filter(d => d.status !== 'Draft')
      .forEach(d => {
        const sum = (d.items || []).reduce((acc, it) => acc + (Number(it.quantity) || 0), 0);
        addEntry(d.date, sum, 'in');
      });

    stockOutDocs
      .filter(d => d.status !== 'Draft')
      .forEach(d => {
        const sum = (d.items || []).reduce((acc, it) => acc + (Number(it.quantity) || 0), 0);
        addEntry(d.date, sum, 'out');
      });

    const sorted = Array.from(byDate.values()).sort((a, b) => a.name.localeCompare(b.name));
    const limit = chartRange === '7d' ? 7 : 30;
    return sorted.slice(-limit);
  }, [stockInDocs, stockOutDocs, chartRange]);

  return (
    <div className="space-y-6 pb-12">
      
      {/* ======================================================== */}
      {/* 1. Theme-Aware Executive Header Banner                   */}
      {/* ======================================================== */}
      <div className="erp-hero p-5 md:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="px-2.5 py-0.5 rounded-md text-[11px] font-semibold border"
                style={{
                  background: 'var(--erp-hero-chip-bg)',
                  borderColor: 'var(--erp-hero-chip-border)',
                  color: 'var(--erp-hero-text)',
                }}
              >
                {currentUser.department || 'واحد عملیات و تولید'}
              </span>
              <span
                className="px-2.5 py-0.5 rounded-md text-[11px] font-medium border"
                style={{
                  background: 'var(--erp-hero-chip-bg)',
                  borderColor: 'var(--erp-hero-chip-border)',
                  color: 'var(--erp-hero-muted)',
                }}
              >
                {liteMode ? 'حالت ساده و روشن' : 'حالت استاندارد'}
              </span>
            </div>

            <h1
              className="text-xl md:text-2xl font-bold tracking-tight"
              style={{ color: 'var(--erp-hero-text)' }}
            >
              کارتابل و میز کار مدیریت — {currentUser.fullName}
            </h1>

            <p
              className="text-xs sm:text-sm max-w-2xl leading-relaxed"
              style={{ color: 'var(--erp-hero-muted)' }}
            >
              خلاصه اسناد تاییدنشده انبار، حواله‌های انتقال، درخواست‌های خرید و وضعیت موجودی در یک نگاه.
            </p>
          </div>

          {/* Quick Stats Box */}
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {totalPendingActionCount > 0 ? (
              <div
                className="px-4 py-3 rounded-xl border flex items-center gap-3"
                style={{
                  background: 'var(--erp-hero-stat-bg)',
                  borderColor: 'var(--erp-hero-stat-border)',
                }}
              >
                <div className="w-10 h-10 rounded-lg bg-rose-600/15 text-rose-500 flex items-center justify-center shrink-0">
                  <Inbox className="w-5 h-5" style={liteMode ? undefined : { color: '#fecdd3' }} />
                </div>
                <div>
                  <span className="text-[11px] font-medium block" style={{ color: 'var(--erp-hero-muted)' }}>
                    تاییدات معلق
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xl font-bold tabular-nums" style={{ color: 'var(--erp-hero-text)' }}>
                      {totalPendingActionCount}
                    </span>
                    <span className="text-xs" style={{ color: 'var(--erp-hero-muted)' }}>
                      مورد نیازمند بررسی
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="px-4 py-3 rounded-xl border flex items-center gap-3"
                style={{
                  background: 'var(--erp-hero-stat-bg)',
                  borderColor: 'var(--erp-hero-stat-border)',
                }}
              >
                <div className="w-10 h-10 rounded-lg bg-emerald-500/20 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-5 h-5" style={{ color: liteMode ? '#047857' : '#a7f3d0' }} />
                </div>
                <div>
                  <span className="text-[11px] font-medium block" style={{ color: 'var(--erp-hero-muted)' }}>
                    وضعیت کارتابل
                  </span>
                  <span className="text-xs font-bold" style={{ color: 'var(--erp-hero-text)' }}>
                    مورد معلقی در کارتابل وجود ندارد
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Quick Action Flash Alert */}
      {quickActionMsg && (
        <div className="p-4 bg-emerald-50 border-2 border-emerald-200 text-emerald-900 rounded-2xl flex items-center justify-between gap-3 animate-fadeIn shadow-sm">
          <div className="flex items-center gap-2.5 text-xs font-black">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{quickActionMsg}</span>
          </div>
          <button onClick={() => setQuickActionMsg(null)} className="text-xs text-slate-400 hover:text-slate-600 font-bold px-2 py-1 cursor-pointer">
            بستن
          </button>
        </div>
      )}

      {/* ======================================================== */}
      {/* 2. Interactive Workflow Tiles (فقط کارتابل‌های دارای مورد معلق) */}
      {/* ======================================================== */}
      {activeWorkflowTiles.length > 0 && (
        <div className="space-y-4 animate-fadeIn">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--erp-accent)] text-white flex items-center justify-center">
                <Inbox className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[var(--erp-text)]">کارتابل درخواست‌ها و تاییدات معلق</h2>
                <p className="text-xs text-[var(--erp-text-muted)]">برای ورود به کارتابل و بررسی، روی کارت مربوطه کلیک کنید</p>
              </div>
            </div>

            <span className="text-xs font-semibold text-[var(--erp-accent-text)] bg-[var(--erp-accent-soft)] px-3 py-1 rounded-lg border border-[var(--erp-accent-border)] self-start sm:self-auto tabular-nums">
              {totalPendingActionCount} فرآیند در انتظار اقدام
            </span>
          </div>

          {/* Dynamic Active Workflow Tiles Grid */}
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${
            activeWorkflowTiles.length === 1 
              ? 'lg:grid-cols-1 max-w-xl' 
              : activeWorkflowTiles.length === 2 
              ? 'lg:grid-cols-2' 
              : activeWorkflowTiles.length === 3 
              ? 'lg:grid-cols-3' 
              : activeWorkflowTiles.length === 4 
              ? 'lg:grid-cols-2 xl:grid-cols-4' 
              : 'lg:grid-cols-3 xl:grid-cols-6'
          } gap-3.5`}>
            {activeWorkflowTiles.map(tile => {
              const IconComp = tile.icon;
              return (
                <button
                  key={tile.id}
                  type="button"
                  onClick={() => setActiveTab(tile.tab as any)}
                  className={`group text-right p-4 border cursor-pointer flex flex-col justify-between min-h-[168px] ${tile.cardBg}`}
                >
                  <div className="flex items-start justify-between w-full">
                    <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${tile.iconBg}`}>
                      <IconComp className="w-5 h-5" />
                    </div>

                    <span className={`px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 tabular-nums ${
                      tile.isUrgent ? 'bg-rose-600 text-white' : 'bg-[var(--erp-surface-subtle)] text-[var(--erp-text-secondary)] border border-[var(--erp-border)]'
                    }`}>
                      <span>{tile.count}</span>
                      <span className="text-[10px]">معلق</span>
                    </span>
                  </div>

                  <div className="space-y-1 my-3">
                    <h3 className="text-sm font-bold text-[var(--erp-text)] group-hover:text-[var(--erp-accent-text)] transition-colors">
                      {tile.title}
                    </h3>
                    <p className="text-xs text-[var(--erp-text-muted)]">
                      {tile.subtitle}
                    </p>
                  </div>

                  <div className={`pt-2 border-t border-[var(--erp-border)] flex items-center justify-between text-xs font-semibold w-full ${tile.textColor}`}>
                    <span>{tile.actionText}</span>
                    <ChevronLeft className="w-4 h-4" />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* 3. Live Pending Requests Stream with 1-Click Action      */}
      {/* ======================================================== */}
      {totalPendingActionCount > 0 && (
        <div className="erp-surface p-5 space-y-5 animate-fadeIn">
          
          {/* Header & Filter Tabs */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--erp-border)] pb-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-[var(--erp-accent-soft)] border border-[var(--erp-accent-border)] text-[var(--erp-accent-text)] flex items-center justify-center">
                <Clock className="w-4.5 h-4.5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[var(--erp-text)]">لیست زنده فرآیندها و درخواست‌های منتظر تایید</h3>
                <p className="text-xs text-[var(--erp-text-muted)]">مشاهده و بررسی فوری اسناد بدون نیاز به جستجوی دستی</p>
              </div>
            </div>

            {/* Workflow Filter Chips - Only display filters for categories that exist */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => setSelectedWorkflowFilter('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  selectedWorkflowFilter === 'all'
                    ? 'bg-[var(--erp-accent)] text-white'
                    : 'bg-[var(--erp-surface-subtle)] text-[var(--erp-text-secondary)] border border-[var(--erp-border)] hover:bg-[var(--erp-surface-muted)]'
                }`}
              >
                همه ({totalPendingActionCount})
              </button>

              {pendingPurchaseReqs.length > 0 && (
                <button
                  onClick={() => setSelectedWorkflowFilter('purchase')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    selectedWorkflowFilter === 'purchase'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  خرید ({pendingPurchaseReqs.length})
                </button>
              )}

              {(pendingTransfers.length + inTransitTransfers.length) > 0 && (
                <button
                  onClick={() => setSelectedWorkflowFilter('transfer')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    selectedWorkflowFilter === 'transfer'
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  انتقال بین‌انبار ({pendingTransfers.length + inTransitTransfers.length})
                </button>
              )}

              {totalDraftDocsCount > 0 && (
                <button
                  onClick={() => setSelectedWorkflowFilter('docs')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    selectedWorkflowFilter === 'docs'
                      ? 'bg-purple-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  پیش‌نویس انبار ({totalDraftDocsCount})
                </button>
              )}

              {pendingProductionSteps.length > 0 && (
                <button
                  onClick={() => setSelectedWorkflowFilter('production')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    selectedWorkflowFilter === 'production'
                      ? 'bg-cyan-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  خط تولید ({pendingProductionSteps.length})
                </button>
              )}
            </div>
          </div>

          {/* Requests List */}
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3">
                
                {/* 1. Purchase Requests Section */}
                {(selectedWorkflowFilter === 'all' || selectedWorkflowFilter === 'purchase') && (
                  pendingPurchaseReqs.map(req => (
                    <div
                      key={req.id}
                      onClick={() => setActiveTab('requests')}
                      className="p-4 rounded-[var(--erp-card-sm-radius)] border border-[var(--erp-border)] hover:border-rose-300 bg-[var(--erp-surface)] hover:bg-[var(--erp-surface-subtle)] transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4 cursor-pointer group"
                    >
                      <div className="flex items-start gap-3.5">
                        <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center font-bold shrink-0 mt-0.5">
                          <FileCheck className="w-5 h-5" />
                        </div>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-black text-xs text-rose-700 bg-rose-100/80 px-2 py-0.5 rounded-md">
                              {req.requestNumber}
                            </span>
                            <span className="text-xs font-black text-slate-900">
                              درخواست خرید کالا / قطعات
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              req.urgency === 'Immediate' 
                                ? 'bg-rose-600 text-white' 
                                : req.urgency === 'High' 
                                ? 'bg-rose-100 text-rose-800' 
                                : 'bg-slate-100 text-slate-700'
                            }`}>
                              {req.urgency === 'Immediate' ? 'خیلی فوری' : req.urgency === 'High' ? 'فوری' : 'عادی'}
                            </span>
                          </div>

                          <div className="text-xs text-slate-500 font-medium flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>واحد: <strong className="text-slate-700">{req.requestingUnit}</strong></span>
                            <span>•</span>
                            <span>ثبت‌کننده: <strong className="text-slate-700">{req.requesterName}</strong></span>
                            <span>•</span>
                            <span>تاریخ: <strong className="text-slate-700 font-mono">{req.date}</strong></span>
                            <span>•</span>
                            <span>تعداد اقلام: <strong className="text-slate-700">{req.items.length} قلم کالا</strong></span>
                          </div>
                        </div>
                      </div>

                      {/* Action Buttons */}
                      <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                        {canEdit && (
                          <>
                            <button
                              type="button"
                              onClick={(e) => handleQuickApprovePurchase(e, req.id, req.requestNumber)}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1 shadow-xs transition-all active:scale-95 cursor-pointer"
                              title="تایید فوری درخواست و ارجاع به انبار"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>تایید مستقیم</span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => handleQuickMarkPurchasing(e, req.id, req.requestNumber)}
                              className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-bold flex items-center gap-1 shadow-xs transition-all active:scale-95 cursor-pointer"
                              title="ارجاع به کارتابل واحد تدارکات و خرید"
                            >
                              <ShoppingBag className="w-3.5 h-3.5" />
                              <span>ارجاع به خرید</span>
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() => setActiveTab('requests')}
                          className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1 transition-all cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>مشاهده در کارتابل</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}

                {/* 2. Warehouse Transfers Section */}
                {(selectedWorkflowFilter === 'all' || selectedWorkflowFilter === 'transfer') && (
                  transfers.filter(t => t.status === 'Pending' || t.status === 'InTransit').map(tr => (
                    <div
                      key={tr.id}
                      onClick={() => setActiveTab('transfers')}
                      className="p-4 rounded-[var(--erp-card-sm-radius)] border border-[var(--erp-border)] hover:border-amber-300 bg-[var(--erp-surface)] hover:bg-[var(--erp-surface-subtle)] transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4 cursor-pointer group"
                    >
                      <div className="flex items-start gap-3.5">
                        <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center font-bold shrink-0 mt-0.5">
                          <ArrowLeftRight className="w-5 h-5" />
                        </div>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-black text-xs text-amber-700 bg-amber-100/80 px-2 py-0.5 rounded-md">
                              {tr.docNumber}
                            </span>
                            <span className="text-xs font-black text-slate-900">
                              حواله انتقال بین‌انبار {tr.projectName ? `(پروژه: ${tr.projectName})` : ''}
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                              tr.status === 'Pending' ? 'bg-amber-100 text-amber-800' : 'bg-blue-100 text-blue-800'
                            }`}>
                              {tr.status === 'Pending' ? 'منتظر تایید و ارسال مبدا' : 'در حال حمل / منتظر تایید تحویل مقصد'}
                            </span>
                          </div>

                          <div className="text-xs text-slate-500 font-medium flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>ثبت‌کننده: <strong className="text-slate-700">{tr.requestedBy}</strong></span>
                            <span>•</span>
                            <span>مسئول حمل: <strong className="text-slate-700">{tr.handlerName}</strong></span>
                            <span>•</span>
                            <span>تاریخ: <strong className="text-slate-700 font-mono">{tr.date}</strong></span>
                            <span>•</span>
                            <span>تعداد قطعات: <strong className="text-slate-700">{tr.items.length} قلم</strong></span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                        <button
                          type="button"
                          onClick={() => setActiveTab('transfers')}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                        >
                          <Truck className="w-3.5 h-3.5" />
                          <span>بررسی و تایید حواله</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}

                {/* 3. Draft Stock In & Out Docs */}
                {(selectedWorkflowFilter === 'all' || selectedWorkflowFilter === 'docs') && (
                  [...draftStockInDocs.map(d => ({ ...d, docType: 'in' })), ...draftStockOutDocs.map(d => ({ ...d, docType: 'out' }))].map(doc => (
                    <div
                      key={doc.id}
                      onClick={() => setActiveTab('stock_movement')}
                      className="p-4 rounded-[var(--erp-card-sm-radius)] border border-[var(--erp-border)] hover:border-[var(--erp-accent-border)] bg-[var(--erp-surface)] hover:bg-[var(--erp-surface-subtle)] transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4 cursor-pointer group"
                    >
                      <div className="flex items-start gap-3.5">
                        <div className="w-10 h-10 rounded-xl bg-[var(--erp-accent-soft)] border border-[var(--erp-accent-border)] text-[var(--erp-accent-text)] flex items-center justify-center font-bold shrink-0 mt-0.5">
                          <FileText className="w-5 h-5" />
                        </div>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-xs text-[var(--erp-accent-text)] bg-[var(--erp-accent-soft)] border border-[var(--erp-accent-border)] px-2 py-0.5 rounded-md">
                              {doc.docNumber}
                            </span>
                            <span className="text-xs font-bold text-[var(--erp-text)]">
                              {doc.docType === 'in' ? 'سند رسید ورود به انبار (پیش‌نویس)' : 'سند حواله خروج از انبار (پیش‌نویس)'}
                            </span>
                            <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[var(--erp-accent-soft)] text-[var(--erp-accent-text)] border border-[var(--erp-accent-border)]">
                              منتظر تایید نهایی
                            </span>
                          </div>

                          <div className="text-xs text-[var(--erp-text-muted)] font-medium flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>ثبت‌کننده: <strong className="text-[var(--erp-text-secondary)]">{doc.registeredBy}</strong></span>
                            <span>•</span>
                            <span>تاریخ: <strong className="text-[var(--erp-text-secondary)] font-mono">{doc.date}</strong></span>
                            <span>•</span>
                            <span>تعداد اقلام: <strong className="text-[var(--erp-text-secondary)] tabular-nums">{doc.items.length} ردیف</strong></span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                        <button
                          type="button"
                          onClick={() => setActiveTab('stock_movement')}
                          className="px-3 py-1.5 bg-[var(--erp-accent)] hover:bg-[var(--erp-accent-hover)] text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>تایید سند ورود/خروج</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}

                {/* 4. Production Steps Pending Handover */}
                {(selectedWorkflowFilter === 'all' || selectedWorkflowFilter === 'production') && (
                  pendingProductionSteps.map(({ project, step }) => (
                    <div
                      key={`${project.id}-${step.id}`}
                      onClick={() => setActiveTab('projects')}
                      className="p-4 rounded-[var(--erp-card-sm-radius)] border border-[var(--erp-border)] hover:border-sky-300 bg-[var(--erp-surface)] hover:bg-[var(--erp-surface-subtle)] transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4 cursor-pointer group"
                    >
                      <div className="flex items-start gap-3.5">
                        <div className="w-10 h-10 rounded-xl bg-cyan-100 text-cyan-700 flex items-center justify-center font-bold shrink-0 mt-0.5">
                          <Factory className="w-5 h-5" />
                        </div>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-black text-xs text-cyan-700 bg-cyan-100/80 px-2 py-0.5 rounded-md">
                              {project.code}
                            </span>
                            <span className="text-xs font-black text-slate-900">
                              مرحله «{step.name}» در پروژه «{project.name}»
                            </span>
                            <span className="px-2 py-0.5 rounded text-[10px] font-black bg-cyan-100 text-cyan-800">
                              منتظر تحویل قطعات و شروع
                            </span>
                          </div>

                          <div className="text-xs text-slate-500 font-medium flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>مدیر پروژه: <strong className="text-slate-700">{project.projectManager}</strong></span>
                            <span>•</span>
                            <span>مشتری: <strong className="text-slate-700">{project.client}</strong></span>
                            <span>•</span>
                            <span>تیراژ هدف مرحله: <strong className="text-slate-700 font-mono">{step.targetQuantity || project.targetQuantity} عدد</strong></span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end md:self-center shrink-0">
                        <button
                          type="button"
                          onClick={() => setActiveTab('projects')}
                          className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-xs font-bold flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                        >
                          <Package className="w-3.5 h-3.5" />
                          <span>تحویل قطعات و شروع مرحله</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}

            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* 4. Analytics Chart & Critical Low Stock Alert Card       */}
      {/* ======================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Main Chart Area - Takes up 2 columns */}
        <div className="lg:col-span-2 erp-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div>
              <h3 className="text-base font-bold text-[var(--erp-text)]">جریان واقعی ورود و خروج کالا</h3>
              <p className="text-xs text-[var(--erp-text-muted)] mt-0.5">بر اساس اسناد تاییدشده ورود و خروج انبار</p>
            </div>
            <div className="flex items-center gap-1 bg-[var(--erp-surface-subtle)] border border-[var(--erp-border)] p-1 rounded-lg text-xs font-semibold">
              <button
                type="button"
                onClick={() => setChartRange('7d')}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors ${chartRange === '7d' ? 'bg-[var(--erp-surface)] text-[var(--erp-accent-text)] border border-[var(--erp-border)]' : 'text-[var(--erp-text-muted)] hover:text-[var(--erp-text)]'}`}
              >
                ۷ روز اخیر
              </button>
              <button
                type="button"
                onClick={() => setChartRange('30d')}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors ${chartRange === '30d' ? 'bg-[var(--erp-surface)] text-[var(--erp-accent-text)] border border-[var(--erp-border)]' : 'text-[var(--erp-text-muted)] hover:text-[var(--erp-text)]'}`}
              >
                ۳۰ روز اخیر
              </button>
            </div>
          </div>
          
          {chartData.length === 0 ? (
            <div className="h-60 flex flex-col items-center justify-center text-[var(--erp-text-muted)] bg-[var(--erp-surface-subtle)] rounded-lg border border-dashed border-[var(--erp-border-strong)] text-xs font-medium gap-1">
              <span>هنوز سند تاییدشده ورود یا خروجی برای رسم نمودار ثبت نشده است.</span>
              <span className="text-[11px] opacity-80">با ثبت اولین رسید یا حواله، آمار واقعی اینجا نمایش داده می‌شود.</span>
            </div>
          ) : (
            <div className="h-60 w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorIn" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={chartPrimaryColor} stopOpacity={0.22}/>
                      <stop offset="95%" stopColor={chartPrimaryColor} stopOpacity={0}/>
                    </linearGradient>
                    <linearGradient id="colorOut" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={chartOutColor} stopOpacity={0.18}/>
                      <stop offset="95%" stopColor={chartOutColor} stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 11}} dy={8} />
                  <YAxis axisLine={false} tickLine={false} tick={{fill: '#64748b', fontSize: 11}} dx={-8} />
                  <Tooltip 
                    contentStyle={{ borderRadius: '10px', border: '1px solid var(--erp-border)', background: 'var(--erp-surface)', boxShadow: '0 8px 20px rgba(15,23,42,0.08)', fontWeight: 600, fontSize: '12px' }}
                    labelStyle={{ color: 'var(--erp-text)', marginBottom: '4px' }}
                  />
                  <Area type="monotone" dataKey="ورود" stroke={chartPrimaryColor} strokeWidth={2.3} fillOpacity={1} fill="url(#colorIn)" />
                  <Area type="monotone" dataKey="خروج" stroke={chartOutColor} strokeWidth={2.3} fillOpacity={1} fill="url(#colorOut)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Low Stock & Shortage Alert Card */}
        <div className="flex flex-col gap-4">
          <button
            type="button"
            onClick={() => setActiveTab('items')}
            className="erp-surface border-rose-200 hover:border-rose-300 p-5 text-right transition-colors cursor-pointer flex-1 flex flex-col justify-between"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[var(--erp-text-muted)] font-semibold mb-1 text-xs">هشدارهای نقطه سفارش و کسری</p>
                <h3 className="text-3xl font-bold text-rose-700 tabular-nums">{lowStockItems.length}</h3>
                <p className="text-xs mt-2.5 font-medium text-rose-700 bg-rose-50 border border-rose-200 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>نیازمند بررسی و تامین</span>
                </p>
              </div>
              <div className="w-11 h-11 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
            </div>

            <div className="mt-5 pt-3 border-t border-[var(--erp-border)] flex items-center justify-between text-xs font-semibold text-rose-700">
              <span>مشاهده کالاهای کم‌موجود</span>
              <ChevronLeft className="w-4 h-4" />
            </div>
          </button>
        </div>

      </div>

      {/* ======================================================== */}
      {/* 5. System Modules Direct Navigation Grid                */}
      {/* ======================================================== */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 px-1">
          <LayoutGrid className="w-5 h-5 text-[var(--erp-accent-text)]" />
          <h2 className="text-base font-bold text-[var(--erp-text)]">ماژول‌ها و بخش‌های عملیاتی سامانه</h2>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-3">
          {standardTiles.map((tile) => {
            if (!hasTabPermission(tile.id)) return null;
            const Icon = tile.icon;
            return (
              <button
                key={tile.id}
                type="button"
                onClick={() => setActiveTab(tile.id)}
                className="group erp-card p-4 text-right flex flex-col items-start justify-between min-h-[126px] cursor-pointer hover:border-[var(--erp-accent-border)]"
              >
                <div className="flex items-center justify-between w-full gap-1">
                  <div className={`${tile.color} p-2.5 rounded-lg border border-black/5`}>
                    <Icon className="w-4.5 h-4.5" />
                  </div>
                  {tile.count !== null && tile.count !== undefined && (
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold tabular-nums ${tile.badgeColor}`}>
                      {tile.count}
                    </span>
                  )}
                </div>
                
                <div className="mt-3">
                  <h3 className="text-[var(--erp-text)] font-bold text-xs md:text-[13px] leading-snug group-hover:text-[var(--erp-accent-text)] transition-colors">
                    {tile.label}
                  </h3>
                  <p className="text-[11px] text-[var(--erp-text-muted)] mt-1 flex items-center gap-1 group-hover:text-[var(--erp-text-secondary)]">
                    <span>ورود</span>
                    <ArrowRight className="w-3 h-3 transform rotate-180" />
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

    </div>
  );
};
