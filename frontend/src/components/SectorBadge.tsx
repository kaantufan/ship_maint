import { useTranslation } from "react-i18next";

/**
 * SectorBadge — Show facility sector visually (Audit S4-T37).
 * Used on facility cards/headers to identify multi-sector tenants.
 */
const SECTOR_COLORS: Record<string, string> = {
    DEFAULT: "bg-n-panel-alt text-n-muted border-n-border",
    GENERAL: "bg-n-panel-alt text-n-muted border-n-border",
    MARITIME: "bg-blue-500/15 text-blue-400 border-blue-500/30",
    AVIATION: "bg-sky-500/15 text-sky-400 border-sky-500/30",
    HEALTHCARE: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    MANUFACTURING: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    FACILITY_MANAGEMENT: "bg-violet-500/15 text-violet-400 border-violet-500/30",
    TRANSPORTATION: "bg-cyan-500/15 text-cyan-400 border-cyan-500/30",
    ENERGY: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30",
    TELECOMMUNICATIONS: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30",
    AGRICULTURE: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    HOSPITALITY: "bg-pink-500/15 text-pink-400 border-pink-500/30",
    EDUCATION: "bg-teal-500/15 text-teal-400 border-teal-500/30",
    RETAIL: "bg-orange-500/15 text-orange-400 border-orange-500/30",
    CONSTRUCTION: "bg-stone-500/15 text-stone-400 border-stone-500/30",
    WATER_WASTEWATER: "bg-blue-400/15 text-blue-300 border-blue-400/30",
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
        <span className={`inline-flex items-center font-medium uppercase tracking-wide rounded border ${sizeClass} ${colorClass}`}>
            {t(`sectors.${sector}`, sector)}
        </span>
    );
}
