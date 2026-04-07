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
            'flex h-10 w-full rounded-lg bg-slate-100 dark:bg-slate-800 px-3 py-2 text-sm',
            'border-b-2 border-b-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500',
            'focus:border-b-teal-600 dark:focus:border-b-teal-400 focus:outline-none',
            'transition-all duration-200 ease-cinematic',
            'disabled:cursor-not-allowed disabled:opacity-50',
            error && 'border-b-red-600 dark:border-b-red-400',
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
