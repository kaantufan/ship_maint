import { useState, useMemo, ReactNode } from 'react';
import { CaretUp as ChevronUp, CaretDown as ChevronDown, CaretUpDown as ChevronsUpDown, CaretLeft as ChevronLeft, CaretRight as ChevronRight } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface Column<T> {
    key: string;
    title: string;
    sortable?: boolean;
    className?: string;
    headerClassName?: string;
    render?: (item: T, index: number) => ReactNode;
}

interface DataTableProps<T> {
    columns: Column<T>[];
    data: T[];
    keyField?: string;
    pageSize?: number;
    currentPage?: number;
    totalItems?: number;
    onPageChange?: (page: number) => void;
    onRowClick?: (item: T) => void;
    emptyMessage?: string;
    loading?: boolean;
    compact?: boolean;
    serverPagination?: boolean;
    /** Server-side sort: the table shows `sort` and reports header clicks instead of sorting rows. */
    sort?: { key: string; dir: 'asc' | 'desc' } | null;
    onSortChange?: (sort: { key: string; dir: 'asc' | 'desc' } | null) => void;
}

type SortDir = 'asc' | 'desc' | null;

export default function DataTable<T extends Record<string, any>>({
    columns, data, keyField = 'id', pageSize = 10,
    currentPage: externalPage, totalItems: externalTotal,
    onPageChange, onRowClick, emptyMessage,
    loading = false, compact = false, serverPagination = false,
    sort, onSortChange,
}: DataTableProps<T>) {
    const { t } = useTranslation();
    const resolvedEmptyMessage = emptyMessage ?? t('common.noData');
    const [localSortKey, setSortKey] = useState<string | null>(null);
    const [localSortDir, setSortDir] = useState<SortDir>(null);
    const sortKey = onSortChange ? sort?.key ?? null : localSortKey;
    const sortDir = onSortChange ? sort?.dir ?? null : localSortDir;
    const [internalPage, setInternalPage] = useState(1);

    const page = serverPagination ? (externalPage || 1) : internalPage;

    const sortedData = useMemo(() => {
        if (!sortKey || !sortDir || serverPagination) return data;
        return [...data].sort((a, b) => {
            const aVal = a[sortKey];
            const bVal = b[sortKey];
            if (aVal == null && bVal == null) return 0;
            if (aVal == null) return sortDir === 'asc' ? -1 : 1;
            if (bVal == null) return sortDir === 'asc' ? 1 : -1;
            if (typeof aVal === 'string') {
                return sortDir === 'asc' ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
            }
            return sortDir === 'asc' ? aVal - bVal : bVal - aVal;
        });
    }, [data, sortKey, sortDir, serverPagination]);

    const totalItems = serverPagination ? (externalTotal || data.length) : sortedData.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const paginatedData = serverPagination ? sortedData : sortedData.slice((page - 1) * pageSize, page * pageSize);

    const handleSort = (key: string) => {
        if (onSortChange) {
            // asc -> desc -> off, as below.
            onSortChange(sortKey !== key ? { key, dir: 'asc' } : sortDir === 'asc' ? { key, dir: 'desc' } : null);
            return;
        }
        if (sortKey === key) {
            if (sortDir === 'asc') setSortDir('desc');
            else if (sortDir === 'desc') { setSortKey(null); setSortDir(null); }
            else setSortDir('asc');
        } else {
            setSortKey(key);
            setSortDir('asc');
        }
    };

    const goToPage = (p: number) => {
        const clamped = Math.max(1, Math.min(p, totalPages));
        if (serverPagination && onPageChange) {
            onPageChange(clamped);
        } else {
            setInternalPage(clamped);
        }
    };

    // Header/cell metrics come from .table-card in index.css; compact only trims the row height.
    const cellDensity = compact ? 'h-10 py-1.5' : '';

    if (loading) {
        return (
            <div className="table-card" aria-busy="true">
                <div className="animate-pulse">
                    <div className="h-8 rounded-control bg-n-control" />
                    {Array.from({ length: 5 }).map((_, i) => (
                        <div key={i} className="flex gap-4 border-b border-n-hairline-row px-3 py-4">
                            <div className="h-4 flex-1 rounded-control bg-n-border/40" />
                            <div className="h-4 w-24 rounded-control bg-n-border/40" />
                            <div className="h-4 w-32 rounded-control bg-n-border/40" />
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    return (
        <div>
            <div className="table-card">
                <table className="w-full">
                    <thead>
                        <tr>
                            {columns.map((col) => (
                                <th scope="col"
                                    key={col.key}
                                    className={`text-start ${
                                        col.sortable ? 'cursor-pointer select-none hover:text-n-text transition-colors duration-180' : ''
                                    } ${col.headerClassName || ''}`}
                                    onClick={col.sortable ? () => handleSort(col.key) : undefined}
                                    onKeyDown={col.sortable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSort(col.key); } } : undefined}
                                    tabIndex={col.sortable ? 0 : undefined}
                                    role={col.sortable ? 'columnheader' : undefined}
                                    aria-sort={col.sortable && sortKey === col.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : col.sortable ? 'none' : undefined}
                                >
                                    <div className="flex items-center gap-1.5">
                                        <span>{col.title}</span>
                                        {col.sortable && (
                                            <span className="flex-shrink-0">
                                                {sortKey === col.key ? (
                                                    sortDir === 'asc' ? (
                                                        <ChevronUp size={14} className="text-n-accent" />
                                                    ) : (
                                                        <ChevronDown size={14} className="text-n-accent" />
                                                    )
                                                ) : (
                                                    <ChevronsUpDown size={14} className="text-n-muted opacity-40" />
                                                )}
                                            </span>
                                        )}
                                    </div>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {paginatedData.length === 0 ? (
                            <tr>
                                <td colSpan={columns.length} className="px-5 py-16 text-center">
                                    <p className="text-sm text-n-muted">{resolvedEmptyMessage}</p>
                                </td>
                            </tr>
                        ) : (
                            paginatedData.map((item, index) => (
                                <tr
                                    key={item[keyField] || index}
                                    onClick={onRowClick ? () => onRowClick(item) : undefined}
                                    className={onRowClick ? 'cursor-pointer' : ''}
                                >
                                    {columns.map((col) => (
                                        <td key={col.key} className={`${cellDensity} text-sm text-n-text-sub ${col.className || ''}`}>
                                            {col.render ? col.render(item, index) : item[col.key]}
                                        </td>
                                    ))}
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
                <div className="pagination mt-3 px-1">
                    <p className="text-xs text-n-muted">
                        {t('table.pagination', {
                            from: Math.min((page - 1) * pageSize + 1, totalItems),
                            to: Math.min(page * pageSize, totalItems),
                            total: totalItems,
                            page,
                            pages: totalPages,
                        })}
                    </p>
                    <div className="flex items-center gap-1">
                        <button
                            onClick={() => goToPage(page - 1)}
                            disabled={page === 1}
                            aria-label={t('common.previous')}
                            className="icon-button"
                        >
                            <ChevronLeft size={16} className="rtl:rotate-180" />
                        </button>
                        {generatePageNumbers(page, totalPages).map((p, i) => (
                            p === '...' ? (
                                <span key={`dot-${i}`} className="px-1 text-n-muted opacity-40">&hellip;</span>
                            ) : (
                                <button
                                    key={p}
                                    onClick={() => goToPage(p as number)}
                                    aria-current={page === p ? 'page' : undefined}
                                    className="icon-button text-xs font-medium"
                                >
                                    {p}
                                </button>
                            )
                        ))}
                        <button
                            onClick={() => goToPage(page + 1)}
                            disabled={page === totalPages}
                            aria-label={t('common.next')}
                            className="icon-button"
                        >
                            <ChevronRight size={16} className="rtl:rotate-180" />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

function generatePageNumbers(current: number, total: number): (number | '...')[] {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const pages: (number | '...')[] = [];
    if (current <= 3) {
        pages.push(1, 2, 3, 4, '...', total);
    } else if (current >= total - 2) {
        pages.push(1, '...', total - 3, total - 2, total - 1, total);
    } else {
        pages.push(1, '...', current - 1, current, current + 1, '...', total);
    }
    return pages;
}
