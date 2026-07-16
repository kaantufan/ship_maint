/**
 * StockLevelBar — Inventory stock visualization (Audit S4-T38).
 * Color-coded bar: green > min*2, amber > min*1.5, red <= min.
 */
interface StockLevelBarProps {
    current: DecimalString;
    min: DecimalString;
    max?: DecimalString;
}

export default function StockLevelBar({ current, min, max }: StockLevelBarProps) {
    const currentDecimal = new Decimal(current);
    const minDecimal = new Decimal(min);
    const ceiling = max ? new Decimal(max) : Decimal.max(minDecimal.mul(4), currentDecimal.mul('1.5'), 10);
    const pct = Decimal.min(100, currentDecimal.div(ceiling).mul(100).toDecimalPlaces(0).toNumber());
    const color = currentDecimal.lessThanOrEqualTo(minDecimal)
        ? "bg-n-crit"
        : currentDecimal.lessThanOrEqualTo(minDecimal.mul('1.5'))
        ? "bg-n-warn"
        : "bg-n-ok";
    const labelColor = currentDecimal.lessThanOrEqualTo(minDecimal)
        ? "text-n-crit"
        : currentDecimal.lessThanOrEqualTo(minDecimal.mul('1.5'))
        ? "text-n-warn"
        : "text-n-ok";

    return (
        <div className="flex items-center gap-2 min-w-[80px]">
            <div className="flex-1 h-1.5 bg-n-panel-alt rounded-full overflow-hidden">
                <div
                    className={`h-full ${color} transition-all duration-300`}
                    style={{ width: `${pct}%` }}
                    role="progressbar"
                    aria-valuenow={currentDecimal.toNumber()}
                    aria-valuemin={0}
                    aria-valuemax={ceiling.toNumber()}
                />
            </div>
            <span className={`text-xs font-medium tabular-nums ${labelColor}`}>{currentDecimal.toString()}</span>
        </div>
    );
}
import Decimal from 'decimal.js';
import type { DecimalString } from '../lib/decimalString';
