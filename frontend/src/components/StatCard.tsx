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

const colorMap: Record<string, { iconBg: string; iconColor: string; glow?: string }> = {
    blue:   { iconBg: 'rgba(6, 182, 212, 0.12)', iconColor: 'text-n-accent', glow: 'rgba(6, 182, 212, 0.16)' },
    green:  { iconBg: 'rgba(47,125,109,0.10)', iconColor: 'text-n-ok' },
    amber:  { iconBg: 'rgba(195,138,44,0.10)', iconColor: 'text-n-warn' },
    red:    { iconBg: 'rgba(158,61,61,0.10)',  iconColor: 'text-n-crit' },
    purple: { iconBg: 'rgba(6, 182, 212, 0.12)', iconColor: 'text-n-accent', glow: 'rgba(6, 182, 212, 0.16)' },
    cyan:   { iconBg: 'rgba(47,125,109,0.12)', iconColor: 'text-n-ok', glow: 'rgba(47,125,109,0.14)' },
};

export default function StatCard({ title, value, icon: Icon, color, trend, subtitle, onClick, delay = 0 }: StatCardProps) {
    const colors = colorMap[color] || colorMap.blue;

    return (
        <div
            onClick={onClick}
            className={`
                relative bg-n-panel rounded-xl overflow-hidden
                p-5 lg:p-6
                transition-all duration-220 ease-cinematic
                ${onClick ? 'cursor-pointer' : ''}
            `}
            style={{
                border: '1px solid var(--n-stroke-soft)',
                boxShadow: 'var(--n-shadow-panel)',
                animationDelay: delay ? `${delay}s` : undefined,
            }}
            onMouseEnter={onClick ? (e) => {
                const el = e.currentTarget as HTMLDivElement;
                el.style.transform = 'translateY(-2px)';
                el.style.boxShadow = colors.glow
                    ? `0 8px 32px ${colors.glow}, 0 4px 12px rgba(0,0,0,0.5)`
                    : 'var(--n-shadow-panel-hover)';
            } : undefined}
            onMouseLeave={onClick ? (e) => {
                const el = e.currentTarget as HTMLDivElement;
                el.style.transform = 'translateY(0)';
                el.style.boxShadow = 'var(--n-shadow-panel)';
            } : undefined}
        >
            <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0">
                    <p className="text-[12px] font-medium text-n-muted truncate uppercase tracking-wide">{title}</p>
                    <p className="mt-2 text-3xl lg:text-4xl font-bold tracking-tight text-n-text tabular-nums">
                        {typeof value === 'number' ? value.toLocaleString('en-US') : value}
                    </p>
                    {trend && (
                        <div className="mt-2.5 flex items-center gap-1.5">
                            {trend.value > 0 ? (
                                <TrendingUp size={14} className="text-n-ok" />
                            ) : trend.value < 0 ? (
                                <TrendingDown size={14} className="text-n-crit" />
                            ) : (
                                <Minus size={14} className="text-n-muted" />
                            )}
                            <span className={`text-xs font-semibold ${
                                trend.value > 0 ? 'text-n-ok' : trend.value < 0 ? 'text-n-crit' : 'text-n-muted'
                            }`}>
                                {trend.value > 0 ? '+' : ''}{trend.value}%
                            </span>
                            {trend.label && (
                                <span className="text-xs text-n-muted ml-0.5">{trend.label}</span>
                            )}
                        </div>
                    )}
                    {subtitle && !trend && (
                        <p className="mt-2 text-xs text-n-muted">{subtitle}</p>
                    )}
                </div>
                <div
                    className={`flex-shrink-0 p-2.5 rounded-xl transition-all duration-220 ${colors.iconColor}`}
                    style={{ background: colors.iconBg, opacity: 0.85 }}
                >
                    <Icon size={16} weight="duotone" />
                </div>
            </div>
        </div>
    );
}
