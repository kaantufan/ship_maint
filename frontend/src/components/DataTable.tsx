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
}

type SortDir = 'asc' | 'desc' | null;

export default function DataTable<T extends Record<string, any>>({
    columns, data, keyField = 'id', pageSize = 10,
    currentPage: externalPage, totalItems: externalTotal,
    onPageChange, onRowClick, emptyMessage,
    loading = false, compact = false, serverPagination = false,
}: DataTableProps<T>) {
    const { t } = useTranslation();
    const resolvedEmptyMessage = emptyMessage ?? t('common.noData');
    const [sortKey, setSortKey] = useState<string | null>(null);
    const [sortDir, setSortDir] = useState<SortDir>(null);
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

    const cellPadding = compact ? 'px-4 py-2.5' : 'px-5 py-3.5';
    const headerPadding = compact ? 'px-4 py-2.5' : 'px-5 py-3';

    const tableStyle = {
        background: 'rgb(var(--n-panel))',
        border: '1px solid rgb(var(--n-border))',
        borderRadius: 'var(--n-radius-card)',
        overflow: 'hidden' as const,
        boxShadow: 'var(--n-shadow-panel)',
    };

    if (loading) {
        return (
            <div style={tableStyle}>
                <div className="animate-pulse">
                    <div className="h-12 border-b" style={{ background: 'rgb(var(--n-panel-alt))', borderColor: 'var(--n-stroke-soft)' }} />
                    {Array.from({ length: 5 }).map((_, i) => (
                        <div key={i} className="flex gap-4 p-4 border-b" style={{ borderColor: 'var(--n-stroke-soft)' }}>
                            <div className="h-4 rounded-lg flex-1" style={{ background: 'rgb(var(--n-border) / 0.4)' }} />
                            <div className="h-4 rounded-lg w-24" style={{ background: 'rgb(var(--n-border) / 0.4)' }} />
                            <div className="h-4 rounded-lg w-32" style={{ background: 'rgb(var(--n-border) / 0.4)' }} />
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    return (
        <div style={tableStyle}>
            <div className="overflow-x-auto">
                <table className="w-full">
                    <thead>
                        <tr style={{ background: 'rgb(var(--n-bg-0))', borderBottom: '1px solid rgb(var(--n-border))' }}>
                            {columns.map((col) => (
                                <th
                                    key={col.key}
                                    className={`${headerPadding} text-left font-mono text-[10px] font-semibold text-n-muted uppercase tracking-[0.1em] ${
                                        col.sortable ? 'cursor-pointer select-none hover:text-n-text-sub transition-colors duration-180' : ''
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
                                    onKeyDown={onRowClick ? (event) => {
                                        if (event.target !== event.currentTarget) return;
                                        if (event.key === 'Enter' || event.key === ' ') {
                                            event.preventDefault();
                                            onRowClick(item);
                                        }
                                    } : undefined}
                                    role={onRowClick ? 'button' : undefined}
                                    tabIndex={onRowClick ? 0 : undefined}
                                    className={`transition-colors duration-180 ${onRowClick ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-n-accent' : ''}`}
                                    style={{ borderTop: index === 0 ? 'none' : '1px solid rgb(var(--n-border))' }}
                                    onMouseEnter={e => {
                                        (e.currentTarget as HTMLTableRowElement).style.background = 'rgb(var(--n-accent) / 0.09)';
                                    }}
                                    onMouseLeave={e => {
                                        (e.currentTarget as HTMLTableRowElement).style.background = 'transparent';
                                    }}
                                >
                                    {columns.map((col) => (
                                        <td key={col.key} className={`${cellPadding} text-sm text-n-text-sub ${col.className || ''}`}>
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
                <div className="flex items-center justify-between px-5 py-3"
                     style={{ borderTop: '1px solid rgb(var(--n-border))', background: 'rgb(var(--n-bg-0))' }}>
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
                            className="p-1.5 rounded-lg text-n-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors duration-180 hover:text-n-text"
                            style={{ background: 'transparent' }}
                            onMouseEnter={e => { if (page !== 1) (e.currentTarget as HTMLButtonElement).style.background = 'var(--n-stroke-soft)'; }}
                            onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.background = 'transparent'}
                        >
                            <ChevronLeft size={16} />
                        </button>
                        {generatePageNumbers(page, totalPages).map((p, i) => (
                            p === '...' ? (
                                <span key={`dot-${i}`} className="px-1 text-n-muted opacity-40">&hellip;</span>
                            ) : (
                                <button
                                    key={p}
                                    onClick={() => goToPage(p as number)}
                                    className={`min-w-[32px] h-8 rounded-lg text-xs font-medium transition-all duration-180 ${
                                        page === p
                                            ? 'text-white'
                                            : 'text-n-muted hover:text-n-text'
                                    }`}
                                    style={page === p ? {
                                        background: 'rgb(var(--n-accent))',
                                    } : {}}
                                    onMouseEnter={e => { if (page !== p) (e.currentTarget as HTMLButtonElement).style.background = 'var(--n-stroke-soft)'; }}
                                    onMouseLeave={e => { if (page !== p) (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; }}
                                >
                                    {p}
                                </button>
                            )
                        ))}
                        <button
                            onClick={() => goToPage(page + 1)}
                            disabled={page === totalPages}
                            aria-label={t('common.next')}
                            className="p-1.5 rounded-lg text-n-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors duration-180 hover:text-n-text"
                            style={{ background: 'transparent' }}
                            onMouseEnter={e => { if (page !== totalPages) (e.currentTarget as HTMLButtonElement).style.background = 'var(--n-stroke-soft)'; }}
                            onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.background = 'transparent'}
                        >
                            <ChevronRight size={16} />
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
