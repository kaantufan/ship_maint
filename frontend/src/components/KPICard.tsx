import { LineChart, Line, ResponsiveContainer } from "recharts";
import type { Icon as IconType } from "@phosphor-icons/react";

/**
 * KPICard — KPI display with optional sparkline (Audit S2-T21).
 * Renders value, label, optional delta % indicator and optional 7-point sparkline.
 * For full Card with trend chart, use a custom component.
 */
interface KPICardProps {
    value: string | number;
    label: string;
    delta?: { value: number; suffix?: string }; // e.g. {value: 8, suffix: "%"} → green +8%
    icon?: IconType;
    accentColor?: string; // tailwind class e.g. "text-cyan-500"
    sparkline?: number[]; // last 7-30 data points
    emptyHint?: string;   // shown if value is 0 and no data
}

export default function KPICard({
    value,
    label,
    delta,
    icon: Icon,
    accentColor = "text-n-accent",
    sparkline,
    emptyHint,
}: KPICardProps) {
    const deltaColor = delta && delta.value > 0
        ? "text-n-ok"
        : delta && delta.value < 0
        ? "text-n-crit"
        : "text-n-muted";
    const deltaPrefix = delta && delta.value > 0 ? "+" : "";
    const showEmpty = (value === 0 || value === "0") && emptyHint;

    return (
        <div className="card p-4 sm:p-5 flex flex-col gap-2 min-h-[112px]">
            <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0">
                    <p className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-n-muted truncate">{label}</p>
                    <p className="text-3xl font-bold text-n-text mt-1.5 leading-tight tabular-nums">{value}</p>
                    {delta && (
                        <p className={`font-mono text-[10px] font-semibold ${deltaColor} mt-1.5`}>
                            {deltaPrefix}{delta.value}{delta.suffix || "%"}
                        </p>
                    )}
                    {showEmpty && (
                        <p className="text-xs text-n-muted/60 mt-1 italic">{emptyHint}</p>
                    )}
                </div>
                {Icon && (
                    <div className={`p-2 rounded-md bg-n-panel-alt ${accentColor}`}>
                        <Icon className="w-5 h-5" />
                    </div>
                )}
            </div>
            {sparkline && sparkline.length >= 2 && !showEmpty && (
                <div className="h-10 -mx-2 -mb-1">
                    <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={sparkline.map((v, i) => ({ x: i, y: v }))}>
                            <Line
                                type="monotone"
                                dataKey="y"
                                stroke="currentColor"
                                strokeWidth={2}
                                dot={false}
                                isAnimationActive={false}
                                className={accentColor}
                            />
                        </LineChart>
                    </ResponsiveContainer>
                </div>
            )}
        </div>
    );
}
