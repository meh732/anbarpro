import { useEffect, useMemo, useState } from 'react';

/**
 * Debounces rapid user input (300ms default) to prevent excessive re-filtering and DOM churn on large datasets.
 */
export function useDebouncedValue<T>(value: T, delayMs: number = 300): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

export interface PaginatedListResult<T> {
  pageItems: T[];
  currentPage: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  nextPage: () => void;
  prevPage: () => void;
}

/**
 * High-performance client pagination hook enforcing max 50 rows rendered per view by default
 * so large catalogs, kardex ledgers, and logs stay smooth on Desktop Web, Mobile Web, and Android.
 */
export function usePaginatedList<T>(items: T[], defaultPageSize: number = 50): PaginatedListResult<T> {
  const [pageSize, setPageSizeState] = useState<number>(() => Math.min(100, Math.max(10, defaultPageSize)));
  const [currentPage, setCurrentPage] = useState<number>(1);

  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const startIndex = totalItems === 0 ? 0 : (safePage - 1) * pageSize;
  const endIndex = Math.min(totalItems, startIndex + pageSize);

  const pageItems = useMemo(() => items.slice(startIndex, endIndex), [items, startIndex, endIndex]);

  const setPage = (page: number) => {
    setCurrentPage(Math.min(Math.max(1, page), totalPages));
  };

  const setPageSize = (size: number) => {
    const clamped = Math.min(100, Math.max(10, size));
    setPageSizeState(clamped);
    setCurrentPage(1);
  };

  return {
    pageItems,
    currentPage: safePage,
    pageSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
    setPage,
    setPageSize,
    nextPage: () => setPage(safePage + 1),
    prevPage: () => setPage(safePage - 1),
  };
}
