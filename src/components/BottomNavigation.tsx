import React from 'react';
import { useApp } from '../context/AppContext';
import { LayoutGrid, Boxes, QrCode, ArrowDownUp, MessageSquare } from 'lucide-react';

export const BottomNavigation: React.FC = () => {
  const { activeTab, setActiveTab, setIsScannerOpen, unreadMessagesCount } = useApp();

  const navItems = [
    { id: 'dashboard', label: 'داشبورد', icon: LayoutGrid },
    { id: 'items', label: 'کالاها', icon: Boxes },
    { id: 'scan', label: 'اسکن', icon: QrCode, isFab: true },
    { 
      id: 'chat', 
      label: 'گفتگو', 
      icon: MessageSquare,
      badge: unreadMessagesCount > 0 ? unreadMessagesCount : undefined 
    },
    { id: 'stock_movement', label: 'ورود/خروج', icon: ArrowDownUp },
  ];

  const handleTabClick = (id: string) => {
    if (id === 'scan') {
      setIsScannerOpen(true);
    } else {
      setActiveTab(id);
    }
  };

  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 lg:hidden px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5 pointer-events-none print:hidden">
      <div className="max-w-md mx-auto h-14 bg-[var(--erp-surface)] border border-[var(--erp-border)] rounded-[var(--erp-card-sm-radius)] shadow-[var(--erp-dropdown-shadow)] flex items-center justify-around px-1 pointer-events-auto relative">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;

          if (item.isFab) {
            return (
              <button
                key={item.id}
                onClick={() => handleTabClick(item.id)}
                className="relative -top-3 w-12 h-12 bg-[var(--erp-accent)] hover:bg-[var(--erp-accent-hover)] rounded-xl flex items-center justify-center text-white shadow-md active:scale-95 transition-colors cursor-pointer border-2 border-[var(--erp-surface)] z-10 shrink-0"
                title={item.label}
                aria-label={item.label}
              >
                <Icon className="w-5 h-5" />
              </button>
            );
          }

          return (
            <button
              key={item.id}
              onClick={() => handleTabClick(item.id)}
              className={`flex flex-col items-center justify-center flex-1 min-h-[44px] py-1 text-[10px] font-semibold transition-colors cursor-pointer relative ${
                isActive 
                  ? 'text-[var(--erp-accent-text)]' 
                  : 'text-[var(--erp-text-muted)] hover:text-[var(--erp-text)]'
              }`}
            >
              <div className="relative">
                <Icon className={`w-5 h-5 ${isActive ? 'text-[var(--erp-accent-text)]' : 'text-[var(--erp-text-muted)]'}`} />
                {item.badge && item.badge > 0 && (
                  <span className="absolute -top-1 -right-2 bg-emerald-600 text-white text-[9px] font-bold px-1 rounded-full border border-white min-w-[15px] h-[15px] flex items-center justify-center tabular-nums">
                    {item.badge}
                  </span>
                )}
              </div>
              <span className="mt-0.5 whitespace-nowrap">{item.label}</span>
              {isActive && (
                <span className="absolute bottom-0.5 w-5 h-0.5 rounded-full bg-[var(--erp-accent)]" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

