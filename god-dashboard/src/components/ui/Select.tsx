import React from 'react';
import clsx from 'clsx';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps
  extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'children'> {
  label?: string;
  options: SelectOption[];
  error?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ label, options, error, className, id, ...props }, ref) => {
    const selectId = id || label?.toLowerCase().replace(/\s+/g, '-');

    return (
      <div className="flex flex-col">
        {label && (
          <label
            htmlFor={selectId}
            className="text-xs font-medium tracking-wide text-n-text-sub mb-1.5 block"
          >
            {label}
          </label>
        )}
        <div className="relative">
          <select
            ref={ref}
            id={selectId}
            className={clsx(
              'flex h-10 w-full rounded-lg bg-surface-container-high appearance-none pl-3 pr-10 py-2 text-sm',
              'border border-surface-outline/30 text-primary',
              'focus:border-primary/50 focus:ring-1 focus:ring-primary/20 focus:outline-none',
              'transition-all duration-200',
              'disabled:cursor-not-allowed disabled:opacity-50',
              error && 'border-error/50',
              className,
            )}
            {...props}
          >
            {options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <svg
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[color:var(--cm-on-surface-variant)]"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="m6 9 6 6 6-6" />
          </svg>
        </div>
        {error && (
          <p className="text-xs text-n-crit mt-1.5">{error}</p>
        )}
      </div>
    );
  },
);

Select.displayName = 'Select';
