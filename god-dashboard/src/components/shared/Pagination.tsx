import React from 'react';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

const getVisiblePages = (current: number, total: number): (number | 'ellipsis')[] => {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);

  const pages: (number | 'ellipsis')[] = [1];

  if (current > 3) pages.push('ellipsis');

  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  for (let i = start; i <= end; i++) pages.push(i);

  if (current < total - 2) pages.push('ellipsis');

  pages.push(total);
  return pages;
};

export const Pagination: React.FC<PaginationProps> = ({
  page,
  totalPages,
  onPageChange,
}) => {
  if (totalPages <= 1) return null;

  const pages = getVisiblePages(page, totalPages);

  const btnBase = clsx(
    'w-9 h-9 rounded-lg flex items-center justify-center text-sm transition-colors duration-200',
    'disabled:opacity-30 disabled:pointer-events-none',
  );

  return (
    <nav className="flex items-center gap-1">
      <button
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        className={clsx(btnBase, 'text-[color:var(--cm-on-surface-variant)] hover:text-[color:var(--cm-on-surface)] hover:bg-[color:var(--cm-surface-container-low)]')}
        aria-label="Previous page"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>

      {pages.map((p, i) =>
        p === 'ellipsis' ? (
          <span key={`e-${i}`} className="w-9 text-center text-[color:var(--cm-on-surface-variant)] opacity-50 text-sm select-none">
            ...
          </span>
        ) : (
          <button
            key={p}
            onClick={() => onPageChange(p)}
            className={clsx(
              btnBase,
              p === page
                ? 'bg-teal-100 dark:bg-teal-900/40 text-teal-700 dark:text-teal-300 font-semibold'
                : 'text-[color:var(--cm-on-surface-variant)] hover:text-[color:var(--cm-on-surface)] hover:bg-[color:var(--cm-surface-container-low)]',
            )}
          >
            {p}
          </button>
        ),
      )}

      <button
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        className={clsx(btnBase, 'text-[color:var(--cm-on-surface-variant)] hover:text-[color:var(--cm-on-surface)] hover:bg-[color:var(--cm-surface-container-low)]')}
        aria-label="Next page"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </nav>
  );
};
