import { useState, useMemo, ReactNode } from 'react';
import { ChevronUp, ChevronDown, ChevronsUpDown, ChevronLeft, ChevronRight } from 'lucide-react';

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
    columns,
    data,
    keyField = 'id',
    pageSize = 10,
    currentPage: externalPage,
    totalItems: externalTotal,
    onPageChange,
    onRowClick,
    emptyMessage = 'Veri bulunamadı',
    loading = false,
    compact = false,
    serverPagination = false,
}: DataTableProps<T>) {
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

    if (loading) {
        return (
            <div className="bg-white dark:bg-zinc-800 rounded-xl border border-stone-200 dark:border-zinc-700/60 overflow-hidden">
                <div className="animate-pulse">
                    <div className="h-12 bg-stone-50 dark:bg-zinc-700/50 border-b border-stone-100 dark:border-zinc-700" />
                    {Array.from({ length: 5 }).map((_, i) => (
                        <div key={i} className="flex gap-4 p-4 border-b border-stone-50 dark:border-zinc-700/30">
                            <div className="h-4 bg-stone-100 dark:bg-zinc-700 rounded flex-1" />
                            <div className="h-4 bg-stone-100 dark:bg-zinc-700 rounded w-24" />
                            <div className="h-4 bg-stone-100 dark:bg-zinc-700 rounded w-32" />
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    return (
        <div className="bg-white dark:bg-zinc-800 rounded-xl border border-stone-200 dark:border-zinc-700/60 overflow-hidden">
            <div className="overflow-x-auto">
                <table className="w-full">
                    <thead>
                        <tr className="bg-stone-50/80 dark:bg-zinc-700/30 border-b border-stone-200 dark:border-zinc-700/60">
                            {columns.map((col) => (
                                <th
                                    key={col.key}
                                    className={`${headerPadding} text-left text-xs font-medium text-stone-500 dark:text-stone-400 uppercase tracking-wider ${
                                        col.sortable ? 'cursor-pointer select-none hover:text-stone-700 dark:hover:text-stone-200 transition-colors' : ''
                                    } ${col.headerClassName || ''}`}
                                    onClick={col.sortable ? () => handleSort(col.key) : undefined}
                                >
                                    <div className="flex items-center gap-1.5">
                                        <span>{col.title}</span>
                                        {col.sortable && (
                                            <span className="flex-shrink-0">
                                                {sortKey === col.key ? (
                                                    sortDir === 'asc' ? (
                                                        <ChevronUp size={14} className="text-primary-600" />
                                                    ) : (
                                                        <ChevronDown size={14} className="text-primary-600" />
                                                    )
                                                ) : (
                                                    <ChevronsUpDown size={14} className="text-stone-300 dark:text-zinc-600" />
                                                )}
                                            </span>
                                        )}
                                    </div>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-50 dark:divide-zinc-700/40">
                        {paginatedData.length === 0 ? (
                            <tr>
                                <td colSpan={columns.length} className="px-5 py-16 text-center">
                                    <p className="text-sm text-stone-400 dark:text-stone-500">{emptyMessage}</p>
                                </td>
                            </tr>
                        ) : (
                            paginatedData.map((item, index) => (
                                <tr
                                    key={item[keyField] || index}
                                    onClick={onRowClick ? () => onRowClick(item) : undefined}
                                    className={`
                                        transition-colors duration-100
                                        ${onRowClick ? 'cursor-pointer' : ''}
                                        hover:bg-stone-50/60 dark:hover:bg-zinc-700/20
                                    `}
                                >
                                    {columns.map((col) => (
                                        <td key={col.key} className={`${cellPadding} text-sm text-stone-700 dark:text-stone-300 ${col.className || ''}`}>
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
                <div className="flex items-center justify-between px-5 py-3 border-t border-stone-100 dark:border-zinc-700/60 bg-stone-50/50 dark:bg-zinc-800/50">
                    <p className="text-xs text-stone-500 dark:text-stone-400">
                        Toplam <span className="font-semibold text-stone-700 dark:text-stone-200">{totalItems}</span> kayıt
                        {' · '}Sayfa <span className="font-semibold text-stone-700 dark:text-stone-200">{page}</span> / {totalPages}
                    </p>
                    <div className="flex items-center gap-1">
                        <button
                            onClick={() => goToPage(page - 1)}
                            disabled={page === 1}
                            className="p-1.5 rounded-md hover:bg-stone-200 dark:hover:bg-zinc-600 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                            <ChevronLeft size={16} />
                        </button>
                        {generatePageNumbers(page, totalPages).map((p, i) => (
                            p === '...' ? (
                                <span key={`dot-${i}`} className="px-1 text-stone-400">…</span>
                            ) : (
                                <button
                                    key={p}
                                    onClick={() => goToPage(p as number)}
                                    className={`min-w-[32px] h-8 rounded-md text-xs font-medium transition-colors ${
                                        page === p
                                            ? 'bg-primary-700 text-white'
                                            : 'text-stone-600 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-zinc-600'
                                    }`}
                                >
                                    {p}
                                </button>
                            )
                        ))}
                        <button
                            onClick={() => goToPage(page + 1)}
                            disabled={page === totalPages}
                            className="p-1.5 rounded-md hover:bg-stone-200 dark:hover:bg-zinc-600 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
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
