import React from 'react';
import clsx from 'clsx';

interface DateRangePickerProps {
  startDate: string;
  endDate: string;
  onStartChange: (value: string) => void;
  onEndChange: (value: string) => void;
  className?: string;
}

const dateInputClass = clsx(
  'h-10 rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text',
  'border border-n-border/50',
  'focus:border-n-accent/50 focus:ring-2 focus:ring-n-accent/20',
  'outline-none transition-all duration-200',
);

export const DateRangePicker: React.FC<DateRangePickerProps> = ({
  startDate,
  endDate,
  onStartChange,
  onEndChange,
  className,
}) => {
  return (
    <div className={clsx('flex items-center gap-2', className)}>
      <input
        type="date"
        value={startDate}
        onChange={(e) => onStartChange(e.target.value)}
        className={dateInputClass}
        aria-label="Start date"
      />
      <span className="text-xs text-n-muted select-none">to</span>
      <input
        type="date"
        value={endDate}
        onChange={(e) => onEndChange(e.target.value)}
        className={dateInputClass}
        aria-label="End date"
      />
    </div>
  );
};
