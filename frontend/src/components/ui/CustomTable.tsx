import { ReactNode } from 'react';
import { motion } from 'framer-motion';

export interface Column<T> {
    header: string | ReactNode;
    accessor: keyof T | ((row: T) => ReactNode);
    className?: string;
    width?: string;
}

interface CustomTableProps<T> {
    data: T[];
    columns: Column<T>[];
    keyExtractor: (item: T) => string | number;
    onRowClick?: (item: T) => void;
    emptyMessage?: string | ReactNode;
}

export function CustomTable<T>({
    data,
    columns,
    keyExtractor,
    onRowClick,
    emptyMessage = "No data available."
}: CustomTableProps<T>) {
    return (
        <div className="w-full overflow-x-auto pb-4">
            <table className="w-full text-left border-collapse">
                <thead>
                    <tr>
                        {columns.map((col, idx) => (
                            <th
                                key={idx}
                                className={`
                                    pb-3 pt-2 px-4 
                                    text-[11px] font-semibold tracking-[0.08em] uppercase 
                                    text-n-muted border-b border-n-border/20
                                    ${col.className || ''}
                                `}
                                style={{ width: col.width }}
                            >
                                {col.header}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {data.length === 0 ? (
                        <tr>
                            <td colSpan={columns.length} className="py-12 text-center text-n-muted text-sm">
                                {emptyMessage}
                            </td>
                        </tr>
                    ) : (
                        data.map((row, rowIndex) => (
                            <motion.tr
                                key={keyExtractor(row)}
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.4, delay: rowIndex * 0.05, ease: [0.25, 0.46, 0.45, 0.94] }}
                                onClick={() => onRowClick?.(row)}
                                className={`
                                    group transition-all relative
                                    ${onRowClick ? 'cursor-pointer' : ''}
                                `}
                            >
                                {/* Hover background pill effect */}
                                <td colSpan={columns.length} className="absolute inset-x-2 inset-y-[2px] z-[-1] pointer-events-none rounded-2xl bg-n-panel-alt/0 group-hover:bg-n-panel-alt/80 transition-colors duration-400" />

                                {columns.map((col, colIndex) => {
                                    const cellData = typeof col.accessor === 'function' ? col.accessor(row) : row[col.accessor] as ReactNode;
                                    return (
                                        <td
                                            key={colIndex}
                                            className={`
                                                relative z-10 py-4 px-4 text-sm text-n-text
                                                border-b border-n-border/10
                                                group-hover:border-transparent
                                                transition-colors duration-400
                                                ${col.className || ''}
                                            `}
                                        >
                                            {cellData}
                                        </td>
                                    );
                                })}
                            </motion.tr>
                        ))
                    )}
                </tbody>
            </table>
        </div>
    );
}

export default CustomTable;
