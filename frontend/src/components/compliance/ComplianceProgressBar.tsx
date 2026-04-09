import { cn } from '../../lib/utils';

interface ComplianceProgressBarProps {
  percentage: number;
  size?: 'sm' | 'md' | 'lg';
  showLabel?: boolean;
  labelPosition?: 'left' | 'right' | 'inside';
  className?: string;
}

const sizeClasses = {
  sm: 'h-1.5',
  md: 'h-2.5',
  lg: 'h-4'
};

export function ComplianceProgressBar({
  percentage,
  size = 'md',
  showLabel = true,
  labelPosition = 'right',
  className
}: ComplianceProgressBarProps) {
  // Determine color based on percentage
  const getColorClass = (pct: number) => {
    if (pct >= 80) return 'bg-emerald-500';
    if (pct >= 60) return 'bg-amber-500';
    if (pct >= 40) return 'bg-orange-500';
    return 'bg-rose-500';
  };

  const getTextColorClass = (pct: number) => {
    if (pct >= 80) return 'text-emerald-500';
    if (pct >= 60) return 'text-amber-500';
    if (pct >= 40) return 'text-orange-500';
    return 'text-rose-500';
  };

  return (
    <div className={cn('flex items-center gap-3', className)}>
      {showLabel && labelPosition === 'left' && (
        <span className={cn('text-sm font-medium tabular-nums', getTextColorClass(percentage))}>
          {percentage}%
        </span>
      )}

      <div className={cn('flex-1 rounded-full bg-[rgb(var(--n-panel-alt))] overflow-hidden', sizeClasses[size])}>
        <div
          className={cn('h-full rounded-full transition-all duration-500 ease-out', getColorClass(percentage))}
          style={{ width: `${Math.max(0, Math.min(100, percentage))}%` }}
        />
      </div>

      {showLabel && labelPosition === 'right' && (
        <span className={cn('text-sm font-medium tabular-nums min-w-[3ch]', getTextColorClass(percentage))}>
          {percentage}%
        </span>
      )}

      {showLabel && labelPosition === 'inside' && (
        <div className={cn('flex-1 rounded-full bg-[rgb(var(--n-panel-alt))] overflow-hidden relative', sizeClasses[size])}>
          <div
            className={cn('h-full rounded-full transition-all duration-500 ease-out', getColorClass(percentage))}
            style={{ width: `${Math.max(0, Math.min(100, percentage))}%` }}
          />
          <span className="absolute inset-0 flex items-center justify-center text-xs font-medium text-white mix-blend-difference">
            {percentage}%
          </span>
        </div>
      )}
    </div>
  );
}

interface ComplianceBadgeProps {
  percentage: number;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function ComplianceBadge({ percentage, size = 'md', className }: ComplianceBadgeProps) {
  const getStatus = (pct: number) => {
    if (pct >= 80) return { label: 'Compliant', color: 'emerald' };
    if (pct >= 60) return { label: 'Partial', color: 'amber' };
    if (pct >= 40) return { label: 'At Risk', color: 'orange' };
    return { label: 'Critical', color: 'rose' };
  };

  const status = getStatus(percentage);

  const sizeClasses = {
    sm: 'px-2 py-0.5 text-xs',
    md: 'px-2.5 py-1 text-sm',
    lg: 'px-3 py-1.5 text-base'
  };

  const colorClasses: Record<string, string> = {
    emerald: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20',
    amber: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
    orange: 'bg-orange-500/10 text-orange-500 border-orange-500/20',
    rose: 'bg-rose-500/10 text-rose-500 border-rose-500/20'
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 font-medium rounded-full border',
        sizeClasses[size],
        colorClasses[status.color],
        className
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full', `bg-${status.color}-500`)} />
      {status.label}
      <span className="tabular-nums">({percentage}%)</span>
    </span>
  );
}
