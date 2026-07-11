import { X } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";

/**
 * FilterChips — Active filter display + remove + clear-all (Audit S2-T22).
 * Show above filtered list. User sees what is filtered + can remove individually or all at once.
 */
export interface FilterChipItem {
    key: string;        // unique identifier (used for remove)
    label: string;      // display text e.g. "Status: Open"
    onRemove: () => void;
}

interface FilterChipsProps {
    chips: FilterChipItem[];
    onClearAll?: () => void;
    clearAllLabel?: string; // i18n
}

export default function FilterChips({ chips, onClearAll, clearAllLabel }: FilterChipsProps) {
    const { t } = useTranslation();
    if (chips.length === 0) return null;

    const resolvedClearAllLabel = clearAllLabel ?? t('common.clearAll');

    return (
        <div className="flex flex-wrap items-center gap-2 py-2">
            {chips.map((chip) => (
                <span
                    key={chip.key}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-n-panel-alt border border-n-border text-xs font-medium text-n-text"
                >
                    {chip.label}
                    <button
                        type="button"
                        onClick={chip.onRemove}
                        aria-label={t('filterChips.removeAria', { label: chip.label })}
                        className="text-n-muted hover:text-n-crit transition-colors min-w-[16px] min-h-[16px] flex items-center justify-center"
                    >
                        <X className="w-3 h-3" />
                    </button>
                </span>
            ))}
            {chips.length > 1 && onClearAll && (
                <button
                    type="button"
                    onClick={onClearAll}
                    className="text-xs text-n-accent hover:text-n-accent-light underline-offset-2 hover:underline transition-colors"
                >
                    {resolvedClearAllLabel}
                </button>
            )}
        </div>
    );
}
