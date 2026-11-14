import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    useReactTable,
    getCoreRowModel,
    getSortedRowModel,
    getPaginationRowModel,
    getFilteredRowModel,
    flexRender,
    ColumnDef,
    SortingState,
    PaginationState,
} from '@tanstack/react-table';
import { motion } from 'framer-motion';
import { MagnifyingGlass as Search, CaretLeft as ChevronLeft, CaretRight as ChevronRight, CaretDoubleLeft as ChevronsLeft, CaretDoubleRight as ChevronsRight, ArrowsDownUp as ArrowUpDown, ArrowUp, ArrowDown } from '@phosphor-icons/react';

interface DataTableProProps<T> {
    data: T[];
    columns: ColumnDef<T>[];
    searchPlaceholder?: string;
    onRowClick?: (row: T) => void;
    className?: string;
    pageSize?: number;
}

const DataTablePro = <T,>({
    data,
    columns,
    searchPlaceholder = 'Search...',
    onRowClick,
    className = '',
    pageSize = 10,
}: DataTableProProps<T>) => {
    const { t } = useTranslation();
    const [sorting, setSorting] = useState<SortingState>([]);
    const [globalFilter, setGlobalFilter] = useState('');
    const [pagination, setPagination] = useState<PaginationState>({
        pageIndex: 0,
        pageSize,
    });

    const table = useReactTable({
        data,
        columns,
        state: {
            sorting,
            globalFilter,
            pagination,
        },
        onSortingChange: setSorting,
        onGlobalFilterChange: setGlobalFilter,
        onPaginationChange: setPagination,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
        getPaginationRowModel: getPaginationRowModel(),
        getFilteredRowModel: getFilteredRowModel(),
    });

    return (
        <motion.div
            className={`space-y-4 ${className}`}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
        >
            {/* Search */}
            <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                <input
                    type="text"
                    value={globalFilter}
                    onChange={(e) => setGlobalFilter(e.target.value)}
                    placeholder={searchPlaceholder}
                    className="
                        w-full max-w-sm
                        pl-10 pr-4 py-2
                        bg-white/5 border border-white/10 rounded-lg
                        text-sm text-zinc-200 placeholder:text-zinc-500
                        focus:outline-none focus:border-amber-500/50 focus:ring-1 focus:ring-amber-500/50
                        transition-all duration-200
                    "
                />
            </div>

            {/* Table */}
            <div className="overflow-hidden rounded-xl border border-white/10 bg-white/5 backdrop-blur-sm">
                <table className="w-full">
                    <thead>
                        {table.getHeaderGroups().map((headerGroup) => (
                            <tr key={headerGroup.id} className="border-b border-white/10">
                                {headerGroup.headers.map((header) => (
                                    <th scope="col"
                                        key={header.id}
                                        className="px-4 py-3 text-left text-xs font-medium text-zinc-400 uppercase tracking-wider"
                                    >
                                        {header.column.getCanSort() ? (
                                            <button
                                                onClick={header.column.getToggleSortingHandler()}
                                                className="flex items-center gap-1 hover:text-amber-400 transition-colors"
                                            >
                                                {flexRender(header.column.columnDef.header, header.getContext())}
                                                {header.column.getIsSorted() === 'asc' && <ArrowUp className="w-3 h-3" />}
                                                {header.column.getIsSorted() === 'desc' && <ArrowDown className="w-3 h-3" />}
                                                {!header.column.getIsSorted() && <ArrowUpDown className="w-3 h-3 opacity-30" />}
                                            </button>
                                        ) : (
                                            flexRender(header.column.columnDef.header, header.getContext())
                                        )}
                                    </th>
                                ))}
                            </tr>
                        ))}
                    </thead>
                    <tbody>
                        {table.getRowModel().rows.map((row, index) => (
                            <motion.tr
                                key={row.id}
                                className={`
                                    border-b border-white/5
                                    ${onRowClick ? 'cursor-pointer hover:bg-white/5' : ''}
                                    transition-colors duration-150
                                `}
                                initial={{ opacity: 0, x: -10 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: index * 0.03, duration: 0.2 }}
                                onClick={() => onRowClick?.(row.original)}
                            >
                                {row.getVisibleCells().map((cell) => (
                                    <td
                                        key={cell.id}
                                        className="px-4 py-3 text-sm text-zinc-300"
                                    >
                                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                    </td>
                                ))}
                            </motion.tr>
                        ))}
                    </tbody>
                </table>

                {/* Empty state */}
                {table.getRowModel().rows.length === 0 && (
                    <div className="py-12 text-center text-zinc-500">
                        No results found
                    </div>
                )}
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between">
                <div className="text-sm text-zinc-500">
                    Showing {table.getState().pagination.pageIndex * table.getState().pagination.pageSize + 1} to{' '}
                    {Math.min(
                        (table.getState().pagination.pageIndex + 1) * table.getState().pagination.pageSize,
                        table.getFilteredRowModel().rows.length
                    )}{' '}
                    of {table.getFilteredRowModel().rows.length} results
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => table.setPageIndex(0)}
                        disabled={!table.getCanPreviousPage()}
                        aria-label={t('common.firstPage')}
                        className="p-3 rounded-lg bg-white/5 border border-white/10 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    >
                        <ChevronsLeft className="w-4 h-4" />
                    </button>
                    <button
                        type="button"
                        onClick={() => table.previousPage()}
                        disabled={!table.getCanPreviousPage()}
                        aria-label={t('common.previous')}
                        className="p-3 rounded-lg bg-white/5 border border-white/10 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    >
                        <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-sm text-zinc-400 px-2">
                        Page {table.getState().pagination.pageIndex + 1} of {table.getPageCount()}
                    </span>
                    <button
                        type="button"
                        onClick={() => table.nextPage()}
                        disabled={!table.getCanNextPage()}
                        aria-label={t('common.next')}
                        className="p-3 rounded-lg bg-white/5 border border-white/10 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    >
                        <ChevronRight className="w-4 h-4" />
                    </button>
                    <button
                        type="button"
                        onClick={() => table.setPageIndex(table.getPageCount() - 1)}
                        disabled={!table.getCanNextPage()}
                        aria-label={t('common.lastPage')}
                        className="p-3 rounded-lg bg-white/5 border border-white/10 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                    >
                        <ChevronsRight className="w-4 h-4" />
                    </button>
                </div>
            </div>
        </motion.div>
    );
};

export default DataTablePro;
export type { DataTableProProps };
