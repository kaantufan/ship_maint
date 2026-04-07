import React from 'react';
import clsx from 'clsx';
import { ArrowUp, ArrowDown, type LucideIcon } from 'lucide-react';

type AccentColor = 'red' | 'orange' | 'gold' | 'cyan' | 'green';

interface KPICardProps {
  title: string;
  value: string | number;
  icon: LucideIcon;
  trend: { value: number; isPositive: boolean } | null;
  accentColor: AccentColor;
  sparklineData?: number[];
}

const accentMap: Record<AccentColor, { bar: string; iconBg: string; icon: string }> = {
  red:    { bar: '#ba1a1a',   iconBg: 'bg-red-50 dark:bg-red-950/40',   icon: 'text-red-600 dark:text-red-400' },
  orange: { bar: '#ff8800',   iconBg: 'bg-orange-50 dark:bg-orange-950/40',   icon: 'text-orange-600 dark:text-orange-400' },
  gold:   { bar: '#755b00',   iconBg: 'bg-yellow-50 dark:bg-yellow-950/40',   icon: 'text-yellow-700 dark:text-yellow-400' },
  cyan:   { bar: '#006a61',   iconBg: 'bg-teal-50 dark:bg-teal-950/40', icon: 'text-teal-600 dark:text-teal-400' },
  green:  { bar: '#004326',   iconBg: 'bg-green-50 dark:bg-green-950/40',     icon: 'text-green-700 dark:text-green-400' },
};

const buildSparklinePath = (data: number[]): string => {
  if (data.length < 2) return '';
  const max = Math.max(...data);
  const min = Math.min(...data);
  const range = max - min || 1;
  const width = 100;
  const height = 24;
  const step = width / (data.length - 1);

  return data
    .map((v, i) => {
      const x = i * step;
      const y = height - ((v - min) / range) * height;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
};

export const KPICard: React.FC<KPICardProps> = ({
  title,
  value,
  icon: Icon,
  trend,
  accentColor,
  sparklineData,
}) => {
  const accent = accentMap[accentColor];

  return (
    <div className={clsx(
      'relative overflow-hidden rounded-xl p-5',
      'bg-white/80 dark:bg-slate-900/80 backdrop-blur-xl',
      'border border-solid border-slate-200/15 dark:border-slate-700/15',
      'transition-all duration-300 ease-cinematic',
      'hover:shadow-lg hover:shadow-slate-900/10 dark:hover:shadow-white/5 hover:-translate-y-1',
      'cursor-pointer group'
    )}>
      {/* Left accent bar */}
      <div
        className="absolute left-0 top-0 bottom-0 w-1 rounded-l-lg"
        style={{ backgroundColor: accent.bar }}
      />

      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <p className="text-sm font-semibold text-slate-600 dark:text-slate-400 truncate">
          {title}
        </p>
        <div className={clsx('flex-shrink-0 p-2.5 rounded-lg', accent.iconBg)}>
          <Icon className={clsx('w-5 h-5', accent.icon)} />
        </div>
      </div>

      {/* Value */}
      <p className="text-3xl font-extrabold tracking-tighter tabular-nums text-slate-900 dark:text-white font-headline">
        {value}
      </p>

      {/* Trend */}
      {trend && (
        <div
          className={clsx(
            'mt-3 flex items-center gap-1.5 text-xs font-semibold',
            trend.isPositive ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400',
          )}
        >
          {trend.isPositive ? (
            <ArrowUp className="w-3.5 h-3.5" />
          ) : (
            <ArrowDown className="w-3.5 h-3.5" />
          )}
          {trend.value}%
        </div>
      )}

      {/* Sparkline */}
      {sparklineData && sparklineData.length >= 2 && (
        <svg
          viewBox="0 0 100 24"
          preserveAspectRatio="none"
          className="mt-4 w-full h-6 opacity-75"
        >
          <path
            d={buildSparklinePath(sparklineData)}
            fill="none"
            stroke={accent.bar}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </div>
  );
};
