import { X } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";

/**
 * BulkActionBar — Sticky bottom action bar when items are selected (Audit S4-T35).
 * Use with table/list checkboxes to expose batch operations.
 */
export interface BulkAction {
    key: string;
    label: string;
    icon?: React.ComponentType<{ className?: string }>;
    onClick: () => void;
    variant?: "default" | "danger";
}

interface BulkActionBarProps {
    selectedCount: number;
    actions: BulkAction[];
    onClear: () => void;
}

export default function BulkActionBar({ selectedCount, actions, onClear }: BulkActionBarProps) {
    const { t } = useTranslation();
    if (selectedCount === 0) return null;

    return (
        <div
            role="region"
            aria-label="Bulk actions"
            className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 bg-n-panel border border-n-border rounded-full shadow-elevated px-4 py-2 flex items-center gap-3 min-h-[48px]"
        >
            <button
                onClick={onClear}
                aria-label="Clear selection"
                className="text-n-muted hover:text-n-text p-1 rounded min-w-[32px] min-h-[32px] flex items-center justify-center"
            >
                <X className="w-4 h-4" />
            </button>
            <span className="text-sm font-medium text-n-text whitespace-nowrap">
                {t("common.selectedCount", "{{count}} seçildi", { count: selectedCount })}
            </span>
            <div className="h-5 w-px bg-n-border" />
            <div className="flex items-center gap-1">
                {actions.map((a) => (
                    <button
                        key={a.key}
                        onClick={a.onClick}
                        className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors min-h-[32px] inline-flex items-center gap-1.5 ${a.variant === "danger" ? "text-n-crit hover:bg-n-crit/10" : "text-n-text hover:bg-n-panel-alt"}`}
                    >
                        {a.icon && <a.icon className="w-3.5 h-3.5" />}
                        {a.label}
                    </button>
                ))}
            </div>
        </div>
    );
}
