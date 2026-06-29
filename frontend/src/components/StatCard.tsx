import { ReactNode } from 'react';
import type { Icon as IconType } from '@phosphor-icons/react';
import { TrendUp as TrendingUp, TrendDown as TrendingDown, Minus } from '@phosphor-icons/react';

interface StatCardProps {
    title: string;
    value: number | string;
    icon: IconType;
    color: 'blue' | 'green' | 'amber' | 'red' | 'purple' | 'cyan';
    trend?: { value: number; label?: string };
    subtitle?: string;
    onClick?: () => void;
    delay?: number;
    children?: ReactNode;
}

/* v7.5 Nordic A-language: flat KPI, token-tinted icon chip (no glow).
   blue/purple/cyan all resolve to the teal accent; semantics keep their hue. */
const colorMap: Record<string, { bg: string; text: string }> = {
    blue:   { bg: 'rgb(var(--n-accent) / 0.12)', text: 'text-n-accent' },
    purple: { bg: 'rgb(var(--n-accent) / 0.12)', text: 'text-n-accent' },
    cyan:   { bg: 'rgb(var(--n-accent) / 0.12)', text: 'text-n-accent' },
    green:  { bg: 'rgb(var(--n-ok) / 0.12)',     text: 'text-n-ok' },
    amber:  { bg: 'rgb(var(--n-warn) / 0.12)',   text: 'text-n-warn' },
    red:    { bg: 'rgb(var(--n-crit) / 0.12)',   text: 'text-n-crit' },
};

export default function StatCard({ title, value, icon: Icon, color, trend, subtitle, onClick }: StatCardProps) {
    const colors = colorMap[color] || colorMap.blue;

    return (
        <div
            onClick={onClick}
            className={`card !p-4 ${onClick ? 'cursor-pointer transition-colors duration-120 hover:border-n-accent/40' : ''}`}
        >
            <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                    <p className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.1em] text-n-muted truncate">
                        {title}
                    </p>
                    <p className="mt-2 text-[26px] leading-none font-bold tracking-tight text-n-text tabular-nums">
                        {typeof value === 'number' ? value.toLocaleString('en-US') : value}
                    </p>
                    {trend && (
                        <div className="mt-2 flex items-center gap-1.5">
                            {trend.value > 0 ? (
                                <TrendingUp size={13} className="text-n-ok" />
                            ) : trend.value < 0 ? (
                                <TrendingDown size={13} className="text-n-crit" />
                            ) : (
                                <Minus size={13} className="text-n-muted" />
                            )}
                            <span className={`font-mono text-[10px] font-semibold ${
                                trend.value > 0 ? 'text-n-ok' : trend.value < 0 ? 'text-n-crit' : 'text-n-muted'
                            }`}>
                                {trend.value > 0 ? '+' : ''}{trend.value}%
                            </span>
                            {trend.label && (
                                <span className="font-mono text-[10px] text-n-muted ml-0.5">{trend.label}</span>
                            )}
                        </div>
                    )}
                    {subtitle && !trend && (
                        <p className="mt-2 font-mono text-[10px] text-n-muted">{subtitle}</p>
                    )}
                </div>
                <div
                    className={`flex-shrink-0 p-2 rounded-md ${colors.text}`}
                    style={{ background: colors.bg }}
                >
                    <Icon size={16} weight="duotone" />
                </div>
            </div>
        </div>
    );
}
