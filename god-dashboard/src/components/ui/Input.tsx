import React from 'react';
import clsx from 'clsx';

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, className, id, ...props }, ref) => {
    const inputId = id || label?.toLowerCase().replace(/\s+/g, '-');

    return (
      <div className="flex flex-col">
        {label && (
          <label
            htmlFor={inputId}
            className="text-xs font-medium tracking-wide text-n-text-sub mb-1.5 block"
          >
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={clsx(
            'flex h-10 w-full rounded-lg bg-surface-container-high px-3 py-2 text-sm',
            'border border-surface-outline/30 text-primary placeholder:text-text-on-surface-variant/50',
            'focus:border-primary/50 focus:ring-1 focus:ring-primary/20 focus:outline-none',
            'transition-all duration-200',
            'disabled:cursor-not-allowed disabled:opacity-50',
            error && 'border-error/50',
            className,
          )}
          {...props}
        />
        {error && (
          <p className="text-xs text-n-crit mt-1.5">{error}</p>
        )}
      </div>
    );
  },
);

Input.displayName = 'Input';
