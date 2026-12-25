import React from 'react';
import { ChevronRight, ChevronLeft, ChevronsRight, ChevronsLeft } from 'lucide-react';
import { useApp } from '../context/AppContext';

interface PaginationBarProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  startIndex: number;
  endIndex: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
  compact?: boolean;
  className?: string;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  currentPage,
  totalPages,
  totalItems,
  pageSize,
  startIndex,
  endIndex,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [25, 50],
  compact = false,
  className = '',
}) => {
  const { language } = useApp();
  const isRtl = language === 'fa';

  if (totalItems === 0) return null;

  const fromDisplay = startIndex + 1;
  const toDisplay = endIndex;

  return (
    <div
      className={`print:hidden flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-t border-[var(--erp-border)] bg-[var(--erp-surface-muted)]/60 text-xs text-[var(--erp-text-muted)] ${className}`}
    >
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-medium text-[var(--erp-text)] tabular-nums">
          {isRtl
            ? `نمایش ${fromDisplay.toLocaleString('fa-IR')} تا ${toDisplay.toLocaleString('fa-IR')} از ${totalItems.toLocaleString('fa-IR')} رکورد`
            : `Showing ${fromDisplay.toLocaleString()}–${toDisplay.toLocaleString()} of ${totalItems.toLocaleString()}`}
        </span>
        {onPageSizeChange && !compact && (
          <label className="inline-flex items-center gap-1.5">
            <span className="hidden sm:inline">{isRtl ? 'تعداد در صفحه:' : 'Per page:'}</span>
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              aria-label={isRtl ? 'تعداد رکورد در هر صفحه' : 'Rows per page'}
              className="min-h-[34px] px-2 py-1 rounded-lg border border-[var(--erp-border)] bg-[var(--erp-surface)] text-[var(--erp-text)] text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[var(--erp-primary)]/30"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {isRtl ? opt.toLocaleString('fa-IR') : opt}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => onPageChange(1)}
            title={isRtl ? 'صفحه اول' : 'First page'}
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-[var(--erp-border)] bg-[var(--erp-surface)] text-[var(--erp-text)] hover:bg-[var(--erp-surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {isRtl ? <ChevronsRight className="w-4 h-4" /> : <ChevronsLeft className="w-4 h-4" />}
          </button>
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => onPageChange(currentPage - 1)}
            title={isRtl ? 'صفحه قبل' : 'Previous page'}
            className="min-h-[36px] min-w-[36px] px-2 inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--erp-border)] bg-[var(--erp-surface)] text-[var(--erp-text)] hover:bg-[var(--erp-surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {isRtl ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            {!compact && <span className="hidden sm:inline">{isRtl ? 'قبلی' : 'Prev'}</span>}
          </button>

          <span className="px-2.5 py-1.5 rounded-lg bg-[var(--erp-surface)] border border-[var(--erp-border)] text-[var(--erp-text)] font-semibold tabular-nums">
            {isRtl
              ? `${currentPage.toLocaleString('fa-IR')} / ${totalPages.toLocaleString('fa-IR')}`
              : `${currentPage} / ${totalPages}`}
          </span>

          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(currentPage + 1)}
            title={isRtl ? 'صفحه بعد' : 'Next page'}
            className="min-h-[36px] min-w-[36px] px-2 inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--erp-border)] bg-[var(--erp-surface)] text-[var(--erp-text)] hover:bg-[var(--erp-surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {!compact && <span className="hidden sm:inline">{isRtl ? 'بعدی' : 'Next'}</span>}
            {isRtl ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </button>
          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(totalPages)}
            title={isRtl ? 'صفحه آخر' : 'Last page'}
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-[var(--erp-border)] bg-[var(--erp-surface)] text-[var(--erp-text)] hover:bg-[var(--erp-surface-muted)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {isRtl ? <ChevronsLeft className="w-4 h-4" /> : <ChevronsRight className="w-4 h-4" />}
          </button>
        </div>
      )}
    </div>
  );
};
