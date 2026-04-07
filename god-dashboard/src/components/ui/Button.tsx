import React from 'react';
import clsx from 'clsx';
import { Spinner } from './Spinner';

const variantStyles = {
  primary:
    'relative overflow-hidden bg-gradient-to-r from-green-700 to-teal-600 text-white font-bold shadow-lg shadow-green-700/25 hover:shadow-xl hover:shadow-green-700/40 hover:from-green-600 hover:to-teal-500',
  secondary:
    'bg-[color:var(--cm-surface-container-low)] backdrop-blur-sm text-[color:var(--cm-on-surface)] border border-[color:var(--cm-outline-variant)] shadow-sm hover:bg-[color:var(--cm-surface-container)] hover:border-teal-400 dark:hover:border-teal-500 hover:shadow-md hover:shadow-teal-500/10',
  ghost:
    'bg-transparent text-[color:var(--cm-on-surface-variant)] hover:bg-[color:var(--cm-surface-container-low)] hover:text-[color:var(--cm-on-surface)]',
  danger:
    'relative overflow-hidden bg-gradient-to-r from-red-600 to-red-500 text-white font-bold shadow-lg shadow-red-600/25 hover:shadow-xl hover:shadow-red-600/40 hover:from-red-500 hover:to-red-400',
} as const;

const sizeStyles = {
  sm: 'h-8 px-3 py-1.5 text-xs rounded-lg',
  md: 'h-11 px-5 py-2.5 text-sm',
  lg: 'h-13 px-6 py-3 text-base',
} as const;

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof variantStyles;
  size?: keyof typeof sizeStyles;
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      disabled,
      className,
      children,
      ...props
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        className={clsx(
          'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-semibold',
          'transition-all duration-300 ease-cinematic',
          'focus-visible:outline-none focus-visible:ring-2',
          'disabled:pointer-events-none disabled:opacity-50',
          'hover:scale-[1.02] hover:-translate-y-0.5 active:scale-[0.98] active:translate-y-0',
          variantStyles[variant],
          sizeStyles[size],
          className,
        )}
        {...props}
      >
        {loading && <Spinner size="sm" className="shrink-0" />}
        {children}
      </button>
    );
  },
);

Button.displayName = 'Button';
