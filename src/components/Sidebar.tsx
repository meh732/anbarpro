import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import {
  LayoutGrid, Boxes, ClipboardList, Warehouse, ArrowDownUp,
  ArrowLeftRight, ClipboardCheck, Factory, Cpu, FileCheck,
  Building2, Users, SearchCheck, BarChart3, ShieldCheck,
  Settings, Terminal, ChevronDown, ChevronLeft, ChevronRight,
  LogOut, QrCode, Search, Sparkles, X, User as UserIcon,
  MessageSquare
} from 'lucide-react';

interface SidebarProps {
  isOpenMobile: boolean;
  setIsOpenMobile: (open: boolean) => void;
  isCollapsed: boolean;
  setIsCollapsed: (collapsed: boolean) => void;
}

interface NavItem {
  id: string;
  label: string;
  icon: React.ElementType;
  badge?: number | string;
  badgeColor?: string;
}

interface NavSection {
  title: string;
  items: NavItem[];
}

export const Sidebar: React.FC<SidebarProps> = ({
  isOpenMobile,
  setIsOpenMobile,
  isCollapsed,
  setIsCollapsed,
}) => {
  const {
    activeTab,
    setActiveTab,
    hasTabPermission,
    currentUser,
    users,
    setCurrentUser,
    logout,
    setIsScannerOpen,
    companyName,
    items,
    inventory,
    purchaseRequests,
    transfers,
    unreadMessagesCount,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [showUserMenu, setShowUserMenu] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  // Auto-close user menu on activeTab change
  useEffect(() => {
    setShowUserMenu(false);
  }, [activeTab]);

  // Click outside to close and Escape key
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent | TouchEvent) => {
      if (showUserMenu && userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setShowUserMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowUserMenu(false);
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showUserMenu]);

  // Calculate live badges
  const lowStockCount = useMemo(() => {
    return items.filter(it => {
      const totalQty = inventory.filter(i => i.itemId === it.id).reduce((s, c) => s + c.quantity, 0);
      return totalQty <= it.minStock;
    }).length;
  }, [items, inventory]);

  const pendingRequestsCount = useMemo(() => {
    return purchaseRequests.filter(r => r.status === 'Pending').length;
  }, [purchaseRequests]);

  const pendingTransfersCount = useMemo(() => {
    return transfers.filter(t => t.status === 'Pending' || t.status === 'InTransit').length;
  }, [transfers]);

  const navSections: NavSection[] = useMemo(() => [
    {
      title: 'میز کار و ارتباطات',
      items: [
        { id: 'dashboard', label: 'داشبورد مدیریت', icon: LayoutGrid },
        { 
          id: 'chat', 
          label: 'گفتگو و هماهنگی', 
          icon: MessageSquare,
          badge: unreadMessagesCount > 0 ? unreadMessagesCount : undefined,
          badgeColor: 'bg-emerald-600 text-white font-bold'
        },
      ],
    },
    {
      title: 'انبار و موجودی',
      items: [
        { 
          id: 'items', 
          label: 'کالاها و قطعات', 
          icon: Boxes, 
          badge: lowStockCount > 0 ? `${lowStockCount} کمبود` : undefined,
          badgeColor: 'bg-rose-50 text-rose-700 border border-rose-200'
        },
        { id: 'kardex', label: 'کاردکس کالاها', icon: ClipboardList },
        { id: 'warehouses', label: 'انبارها و فضاها', icon: Warehouse },
        { id: 'stock_movement', label: 'ورود و خروج کالا', icon: ArrowDownUp },
        { 
          id: 'transfers', 
          label: 'انتقال بین انبارها', 
          icon: ArrowLeftRight,
          badge: pendingTransfersCount > 0 ? pendingTransfersCount : undefined,
          badgeColor: 'bg-amber-50 text-amber-800 border border-amber-200'
        },
        { id: 'stock_counting', label: 'انبارگردانی', icon: ClipboardCheck },
      ],
    },
    {
      title: 'تولید و تأمین',
      items: [
        { id: 'projects', label: 'پروژه‌های تولید', icon: Factory },
        { id: 'bom', label: 'فرمول ساخت (BOM)', icon: Cpu },
        { 
          id: 'requests', 
          label: 'درخواست‌های خرید', 
          icon: FileCheck,
          badge: pendingRequestsCount > 0 ? pendingRequestsCount : undefined,
          badgeColor: 'bg-amber-50 text-amber-800 border border-amber-200'
        },
        { id: 'contractors', label: 'پیمانکاران', icon: Building2 },
      ],
    },
    {
      title: 'عملیات و ردیابی',
      items: [
        { id: 'operator_logger', label: 'ثبت شیفت اپراتور', icon: ClipboardList },
        { id: 'operator_perf', label: 'راندمان اپراتورها', icon: Users },
        { id: 'traceability', label: 'رهگیری قطعات و سریال', icon: SearchCheck },
      ],
    },
    {
      title: 'سیستم و گزارشات',
      items: [
        { id: 'reports', label: 'گزارشات جامع', icon: BarChart3 },
        { id: 'audit_backup', label: 'لاگ‌ها و امنیت', icon: ShieldCheck },
        { id: 'backup', label: 'تنظیمات و پشتیبان', icon: Settings },
      ],
    },
  ], [lowStockCount, pendingRequestsCount, pendingTransfersCount, unreadMessagesCount]);

  const roleLabels: Record<string, string> = {
    superadmin: 'مدیر کل سیستم',
    admin: 'مدیر تولید و انبار',
    manager: 'سرپرست انبار',
    operator: 'اپراتور خط',
  };

  const handleSelectTab = (id: string) => {
    setActiveTab(id);
    if (isOpenMobile) {
      setIsOpenMobile(false);
    }
  };

  // Filter sections by search query and user permissions
  const filteredSections = useMemo(() => {
    return navSections
      .map(section => ({
        ...section,
        items: section.items.filter(item => {
          const hasPerm = hasTabPermission(item.id);
          if (!hasPerm) return false;
          if (!searchQuery.trim()) return true;
          return item.label.toLowerCase().includes(searchQuery.toLowerCase().trim());
        }),
      }))
      .filter(section => section.items.length > 0);
  }, [navSections, hasTabPermission, searchQuery]);

  return (
    <>
      {/* Mobile Backdrop */}
      {isOpenMobile && (
        <div
          onClick={() => setIsOpenMobile(false)}
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs z-40 lg:hidden transition-opacity"
        />
      )}

      {/* Main Sidebar Container */}
      <aside
        className={`fixed top-0 bottom-0 right-0 z-50 flex flex-col bg-white border-l border-[#d5dbe3] shadow-sm transition-all duration-200 ease-out print:hidden
          ${isOpenMobile ? 'translate-x-0 w-72' : 'translate-x-full lg:translate-x-0'}
          ${isCollapsed ? 'lg:w-20' : 'lg:w-72'}
        `}
      >
        {/* Header / Brand */}
        <div className="h-18 flex items-center justify-between px-4 border-b border-[#e5e9ef] relative">
          <div className="flex items-center gap-3 overflow-hidden">
            <div className="w-10 h-10 rounded-lg bg-[#f4f6f9] border border-[#d5dbe3] p-1.5 shrink-0 flex items-center justify-center">
              <img src="/app-logo.png" alt="AnbarMeh" className="w-full h-full object-contain" />
            </div>
            {!isCollapsed && (
              <div className="flex flex-col truncate">
                <span className="font-bold text-slate-900 text-[15px] tracking-tight truncate">
                  {companyName || 'انبار هوشمند'}
                </span>
                <span className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                  سامانه مدیریت انبار و تولید
                </span>
              </div>
            )}
          </div>

          {/* Close button on mobile */}
          <button
            onClick={() => setIsOpenMobile(false)}
            className="lg:hidden p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          {/* Desktop Collapse Toggle */}
          <button
            onClick={() => setIsCollapsed(!isCollapsed)}
            className="hidden lg:flex items-center justify-center w-6 h-6 text-slate-500 hover:text-slate-800 bg-white border border-[#d5dbe3] rounded-md shadow-xs transition-colors cursor-pointer absolute -left-3 top-6 z-10"
            title={isCollapsed ? 'باز کردن سایدبار' : 'جمع کردن سایدبار'}
          >
            {isCollapsed ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Quick Action: Barcode Scanner & Search */}
        {!isCollapsed ? (
          <div className="p-3 space-y-2 border-b border-[#e5e9ef]">
            {/* Quick Search */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="جستجوی منوها..."
                className="w-full pl-3 pr-9 py-2 bg-[#f4f6f9] focus:bg-white text-xs font-medium rounded-lg border border-[#d5dbe3] focus:border-[#1e3a5f] focus:ring-2 focus:ring-[#1e3a5f]/10 transition-colors outline-hidden text-slate-800 placeholder:text-slate-400"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute left-2.5 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Barcode Scanner Button */}
            <button
              onClick={() => setIsScannerOpen(true)}
              className="w-full bg-[#1e3a5f] hover:bg-[#162d4b] text-white py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <QrCode className="w-4 h-4" />
              <span>اسکن سریع بارکد</span>
            </button>
          </div>
        ) : (
          <div className="p-2 border-b border-[#e5e9ef] flex justify-center">
            <button
              onClick={() => setIsScannerOpen(true)}
              className="w-10 h-10 bg-[#1e3a5f] hover:bg-[#162d4b] text-white rounded-lg flex items-center justify-center transition-colors cursor-pointer"
              title="اسکن سریع بارکد"
            >
              <QrCode className="w-5 h-5" />
            </button>
          </div>
        )}

        {/* Navigation Links (Scrollable) */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4 custom-scrollbar">
          {filteredSections.map((section, idx) => (
            <div key={idx} className="space-y-1">
              {!isCollapsed && (
                <div className="px-3 py-1 text-[11px] font-bold text-slate-400 tracking-wide">
                  {section.title}
                </div>
              )}
              {section.items.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;

                return (
                  <button
                    key={item.id}
                    onClick={() => handleSelectTab(item.id)}
                    title={isCollapsed ? item.label : undefined}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer relative group
                      ${isActive
                        ? 'bg-[#1e3a5f] text-white font-semibold'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-[#f1f4f8]'
                      }
                      ${isCollapsed ? 'justify-center px-0' : ''}
                    `}
                  >
                    <Icon className={`w-4.5 h-4.5 shrink-0 ${isActive ? 'text-white' : 'text-slate-500 group-hover:text-[#1e3a5f]'}`} />
                    
                    {!isCollapsed && (
                      <span className="truncate flex-1 text-right text-[13px]">
                        {item.label}
                      </span>
                    )}

                    {!isCollapsed && item.badge && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 tabular-nums ${
                        isActive ? 'bg-white/20 text-white' : (item.badgeColor || 'bg-slate-100 text-slate-700')
                      }`}>
                        {item.badge}
                      </span>
                    )}

                    {/* Collapsed Dot Badge */}
                    {isCollapsed && item.badge && (
                      <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-rose-600 ring-2 ring-white"></span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {/* User Card & Switcher (Bottom) */}
        <div className="p-3 border-t border-[#e5e9ef] bg-[#fafbfc] relative">
          <div ref={userMenuRef} className="relative">
            <button
              onClick={() => setShowUserMenu(!showUserMenu)}
              className={`w-full flex items-center gap-2.5 p-2 rounded-lg hover:bg-white border border-transparent hover:border-[#d5dbe3] transition-colors cursor-pointer ${isCollapsed ? 'justify-center p-1.5' : ''}`}
            >
              <div className="w-8 h-8 rounded-lg bg-[#1e3a5f] text-white flex items-center justify-center font-bold text-xs shrink-0">
                {currentUser.fullName ? currentUser.fullName.charAt(0) : 'U'}
              </div>
              
              {!isCollapsed && (
                <div className="flex-1 text-right overflow-hidden">
                  <div className="text-xs font-bold text-slate-900 truncate">
                    {currentUser.fullName}
                  </div>
                  <div className="text-[10px] font-medium text-slate-500 truncate">
                    {roleLabels[currentUser.role] || currentUser.role}
                  </div>
                </div>
              )}

              {!isCollapsed && (
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              )}
            </button>

            {/* User Dropdown / Switcher */}
            {showUserMenu && (
              <div className="absolute bottom-full right-0 mb-2 w-64 bg-white rounded-xl shadow-lg z-50 p-2 border border-[#d5dbe3]">
                <div className="p-2.5 bg-[#f4f6f9] rounded-lg mb-2 flex items-center gap-2.5 border border-[#e5e9ef]">
                  <div className="w-8 h-8 rounded-lg bg-[#1e3a5f] text-white flex items-center justify-center font-bold text-xs">
                    {currentUser.fullName.charAt(0)}
                  </div>
                  <div className="overflow-hidden">
                    <div className="text-xs font-bold text-slate-900 truncate">{currentUser.fullName}</div>
                    <div className="text-[10px] text-slate-500 font-mono">@{currentUser.username}</div>
                  </div>
                </div>

                <div className="px-2 py-1 text-[10px] font-bold text-slate-400">
                  تغییر سریع کاربر
                </div>
                <div className="max-h-36 overflow-y-auto custom-scrollbar space-y-1 my-1">
                  {users.map((u) => (
                    <button
                      key={u.id}
                      onClick={() => {
                        setCurrentUser(u);
                        setShowUserMenu(false);
                      }}
                      className={`w-full text-right p-2 rounded-lg text-xs font-medium transition-colors flex items-center justify-between cursor-pointer ${
                        currentUser.id === u.id
                          ? 'bg-[#edf2f7] text-[#1e3a5f] font-bold'
                          : 'hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <span className="truncate">{u.fullName}</span>
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                        {roleLabels[u.role] || u.role}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="border-t border-[#e5e9ef] pt-2 mt-1">
                  <button
                    onClick={() => {
                      setShowUserMenu(false);
                      logout();
                    }}
                    className="w-full flex items-center justify-center gap-2 p-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>خروج از سیستم</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>
    </>
  );
};
