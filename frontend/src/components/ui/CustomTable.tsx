import { ReactNode } from 'react';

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
        <div className="w-full overflow-x-auto pb-4 rounded-card">
            <table className="w-full text-left border-collapse">
                <thead>
                    <tr>
                        {columns.map((col, idx) => (
                            <th scope="col"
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
                        data.map((row) => (
                            <tr
                                key={keyExtractor(row)}
                                onClick={() => onRowClick?.(row)}
                                className={`
                                    transition-colors duration-200
                                    hover:bg-[rgb(var(--n-accent)/0.09)]
                                    ${onRowClick ? 'cursor-pointer' : ''}
                                `}
                            >
                                {columns.map((col, colIndex) => {
                                    const cellData = typeof col.accessor === 'function' ? col.accessor(row) : row[col.accessor] as ReactNode;
                                    return (
                                        <td
                                            key={colIndex}
                                            className={`
                                                py-4 px-4 text-sm text-n-text
                                                border-b border-n-border/10
                                                transition-colors duration-200
                                                ${col.className || ''}
                                            `}
                                        >
                                            {cellData}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))
                    )}
                </tbody>
            </table>
        </div>
    );
}

export default CustomTable;
