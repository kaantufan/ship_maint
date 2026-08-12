import { useTranslation } from "react-i18next";

/**
 * SectorBadge — Show facility sector visually (Audit S4-T37).
 * Used on facility cards/headers to identify multi-sector tenants.
 * Neryth 4.0: 11 sectors (Healthcare/Hospitality/Education/Retail removed).
 * FACILITY_MANAGEMENT: violet → cyan to align with brand (no purple).
 */
const SECTOR_COLORS: Record<string, string> = {
    DEFAULT: "bg-n-panel-alt text-n-muted border-n-border",
    GENERAL: "bg-n-panel-alt text-n-muted border-n-border",
    MARITIME: "bg-blue-500/15 text-blue-800 dark:text-blue-400 border-blue-500/30",
    AVIATION: "bg-sky-500/15 text-sky-800 dark:text-sky-400 border-sky-500/30",
    MANUFACTURING: "bg-amber-500/15 text-amber-800 dark:text-amber-400 border-amber-500/30",
    FACILITY_MANAGEMENT: "bg-cyan-500/15 text-cyan-800 dark:text-cyan-400 border-cyan-500/30",
    TRANSPORTATION: "bg-teal-500/15 text-teal-800 dark:text-teal-400 border-teal-500/30",
    ENERGY: "bg-yellow-500/15 text-yellow-800 dark:text-yellow-400 border-yellow-500/30",
    TELECOMMUNICATIONS: "bg-indigo-500/15 text-indigo-800 dark:text-indigo-400 border-indigo-500/30",
    AGRICULTURE: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400 border-emerald-500/30",
    CONSTRUCTION: "bg-stone-500/15 text-stone-800 dark:text-stone-400 border-stone-500/30",
    WATER_WASTEWATER: "bg-blue-400/15 text-blue-800 dark:text-blue-300 border-blue-400/30",
};

interface SectorBadgeProps {
    sector: string;
    size?: "sm" | "md";
}

export default function SectorBadge({ sector, size = "sm" }: SectorBadgeProps) {
    const { t } = useTranslation();
    const colorClass = SECTOR_COLORS[sector] || SECTOR_COLORS.DEFAULT;
    const sizeClass = size === "sm" ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-xs";

    return (
        <span className={`inline-flex items-center font-mono font-semibold uppercase tracking-[0.06em] rounded-[5px] border ${sizeClass} ${colorClass}`}>
            {t(`sectors.${sector}`, sector)}
        </span>
    );
}
