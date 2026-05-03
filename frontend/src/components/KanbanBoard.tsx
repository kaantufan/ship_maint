import { useMemo } from "react";
import { useTranslation } from "react-i18next";

/**
 * KanbanBoard — Generic 4-column board (Audit S4-T34).
 * Used for WO list (Open / In Progress / Done / Overdue), or any status-grouped list.
 * Each column shows count + scrollable items. Pure presentational; caller provides data.
 */
export interface KanbanColumn<T> {
    key: string;
    title: string;
    items: T[];
    color?: string; // tailwind: "border-blue-500/30 bg-blue-500/5"
}

interface KanbanBoardProps<T> {
    columns: KanbanColumn<T>[];
    renderCard: (item: T) => React.ReactNode;
    onCardClick?: (item: T) => void;
    emptyText?: string;
}

export default function KanbanBoard<T extends { id: string }>({ columns, renderCard, onCardClick, emptyText }: KanbanBoardProps<T>) {
    const { t } = useTranslation();
    const empty = emptyText ?? t("common.noData", "Veri bulunamadı");

    const total = useMemo(() => columns.reduce((s, c) => s + c.items.length, 0), [columns]);

    return (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 min-h-[400px]">
            {columns.map((col) => (
                <div
                    key={col.key}
                    className={`rounded-lg border ${col.color || "border-n-border bg-n-panel-alt/50"} flex flex-col`}
                >
                    <div className="px-3 py-2.5 border-b border-n-border flex items-center justify-between flex-shrink-0">
                        <span className="text-xs font-semibold uppercase tracking-wide text-n-text">{col.title}</span>
                        <span className="text-xs text-n-muted bg-n-panel px-1.5 py-0.5 rounded">{col.items.length}</span>
                    </div>
                    <div className="flex-1 overflow-y-auto p-2 space-y-2 max-h-[600px]">
                        {col.items.length === 0 ? (
                            <p className="text-xs text-n-muted/40 text-center py-8">{empty}</p>
                        ) : (
                            col.items.map((item) => (
                                <div
                                    key={item.id}
                                    onClick={() => onCardClick?.(item)}
                                    className={`bg-n-panel rounded p-2.5 border border-n-border ${onCardClick ? "cursor-pointer hover:border-n-accent transition-colors" : ""}`}
                                >
                                    {renderCard(item)}
                                </div>
                            ))
                        )}
                    </div>
                </div>
            ))}
            {total === 0 && (
                <p className="col-span-full text-center text-sm text-n-muted/60 py-4">{empty}</p>
            )}
        </div>
    );
}
