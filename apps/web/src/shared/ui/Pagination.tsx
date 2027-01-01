import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Select } from './Select';

export interface UsePaginationOptions {
  totalItems: number;
  initialPageSize: number;
  pageSizeOptions: readonly number[];
}

export function usePagination({
  totalItems,
  initialPageSize,
  pageSizeOptions,
}: UsePaginationOptions) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(initialPageSize);
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalItems) / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  const setPageSize = useCallback((nextSize: number) => {
    setPageSizeState(nextSize);
    setPage(1);
  }, []);

  const resetPage = useCallback(() => setPage(1), []);

  const slicePage = useCallback(
    <T,>(items: readonly T[]): T[] => {
      const start = (safePage - 1) * pageSize;
      return items.slice(start, start + pageSize);
    },
    [pageSize, safePage]
  );

  const minPageSize = Math.min(...pageSizeOptions);
  return {
    page: safePage,
    pageSize,
    pageCount: totalPages,
    minPageSize,
    setPage,
    setPageSize,
    resetPage,
    slicePage,
    start: totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1,
    end: Math.min(totalItems, safePage * pageSize),
  };
}

export interface PaginationProps {
  page: number;
  pageCount: number;
  pageSize: number;
  totalItems: number;
  pageSizeOptions: readonly number[];
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  hideWhenSinglePage?: boolean;
  ariaLabel?: string;
  className?: string;
}

export const Pagination: React.FC<PaginationProps> = ({
  page,
  pageCount,
  pageSize,
  totalItems,
  pageSizeOptions,
  onPageChange,
  onPageSizeChange,
  hideWhenSinglePage = true,
  ariaLabel = 'Pagination',
  className = '',
}) => {
  if (totalItems <= 0) return null;
  const minPageSize = Math.min(...pageSizeOptions);
  if (hideWhenSinglePage && totalItems <= minPageSize) return null;
  const safePage = Math.min(Math.max(1, page), Math.max(1, pageCount));
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);
  const showPageSize = pageSizeOptions.length > 1 && (totalItems > minPageSize || pageSize !== minPageSize);
  const showNav = pageCount > 1;
  const showIndicator = showNav || totalItems > minPageSize;

  return (
    <nav
      aria-label={ariaLabel}
      data-pagination=""
      className={`flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {showPageSize && (
          <Select
            ariaLabel="Rows per page"
            variant="pagination"
            value={String(pageSize)}
            onChange={(next) => onPageSizeChange(Number(next))}
            options={pageSizeOptions.map((option) => ({
              value: String(option),
              label: String(option),
            }))}
          />
        )}
        <span className="tabular-nums">{totalItems} total</span>
        <span aria-hidden="true" className="text-ink-subtle">
          ·
        </span>
        <span className="tabular-nums">
          Showing {start}–{end}
        </span>
      </div>

      {(showNav || showIndicator) && (
        <div className="flex items-center gap-1.5">
          {showNav && (
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => onPageChange(Math.max(1, safePage - 1))}
              aria-label="Previous"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-secondary text-ink transition-colors hover:bg-secondary-hover disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
          {showIndicator && (
            <span
              aria-current="page"
              aria-label={`Page ${safePage} of ${pageCount}`}
              className="px-2 tabular-nums"
            >
              {safePage}/{pageCount}
            </span>
          )}
          {showNav && (
            <button
              type="button"
              disabled={safePage >= pageCount}
              onClick={() => onPageChange(Math.min(pageCount, safePage + 1))}
              aria-label="Next"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-secondary text-ink transition-colors hover:bg-secondary-hover disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
    </nav>
  );
};
