/**
 * StockLevelBar — Inventory stock visualization (Audit S4-T38).
 * Color-coded bar: green > min*2, amber > min*1.5, red <= min.
 */
interface StockLevelBarProps {
    current: number;
    min: number;
    max?: number;
}

export default function StockLevelBar({ current, min, max }: StockLevelBarProps) {
    const ceiling = max ?? Math.max(min * 4, current * 1.5, 10);
    const pct = Math.min(100, Math.round((current / ceiling) * 100));
    const color = current <= min
        ? "bg-n-crit"
        : current <= min * 1.5
        ? "bg-n-warn"
        : "bg-n-ok";
    const labelColor = current <= min
        ? "text-n-crit"
        : current <= min * 1.5
        ? "text-n-warn"
        : "text-n-ok";

    return (
        <div className="flex items-center gap-2 min-w-[80px]">
            <div className="flex-1 h-1.5 bg-n-panel-alt rounded-full overflow-hidden">
                <div
                    className={`h-full ${color} transition-all duration-300`}
                    style={{ width: `${pct}%` }}
                    role="progressbar"
                    aria-valuenow={current}
                    aria-valuemin={0}
                    aria-valuemax={ceiling}
                />
            </div>
            <span className={`text-xs font-medium tabular-nums ${labelColor}`}>{current}</span>
        </div>
    );
}
