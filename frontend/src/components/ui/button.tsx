import * as React from 'react';
import { cn } from '../../lib/utils';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';

/**
 * Neryth Button
 * Emits the shared .btn-* classes from index.css (one look for JSX buttons and
 * plain-class buttons). Focus, disabled and press states live in that CSS.
 */

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'success' | 'gradient' | 'premium';
    size?: 'default' | 'sm' | 'lg' | 'icon' | 'xl';
    glow?: boolean;
    loading?: boolean;
    leftIcon?: React.ReactNode;
    rightIcon?: React.ReactNode;
    fullWidth?: boolean;
}

// gradient and premium are kept for API compatibility: the language has one primary and one outline.
const variantClass = {
    default: 'btn-primary',
    gradient: 'btn-primary',
    premium: 'btn-outline',
    secondary: 'btn-secondary',
    outline: 'btn-outline',
    ghost: 'btn-ghost',
    destructive: 'btn-danger',
    success: 'btn-success',
};

// Square icon buttons keep their variant through utilities (the .icon-button colour rules have zero specificity).
const iconVariantClass = {
    default: 'bg-[rgb(var(--n-primary))] text-[rgb(var(--n-on-primary))] hover:text-[rgb(var(--n-on-primary))]',
    gradient: 'bg-[rgb(var(--n-primary))] text-[rgb(var(--n-on-primary))] hover:text-[rgb(var(--n-on-primary))]',
    premium: 'border-n-control-line text-n-text',
    secondary: 'bg-n-control border-n-control-line text-n-text',
    outline: 'border-n-control-line text-n-text',
    ghost: '',
    destructive: 'bg-n-crit text-[rgb(var(--n-on-crit))] hover:text-[rgb(var(--n-on-crit))]',
    success: 'bg-[rgb(var(--n-ok-strong))] text-[rgb(var(--n-on-ok))] hover:text-[rgb(var(--n-on-ok))]',
};

const sizeClass = {
    default: '',
    sm: 'btn-sm',
    lg: 'btn-lg',
    xl: 'btn-xl',
    icon: '',
};

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
    (
        {
            className,
            variant = 'default',
            size = 'default',
            glow = false,
            loading = false,
            leftIcon,
            rightIcon,
            fullWidth = false,
            children,
            disabled,
            ...props
        },
        ref
    ) => {
        // `glow` prop kept for API compat but is intentionally a no-op.
        void glow;

        return (
            <button
                ref={ref}
                className={cn(
                    size === 'icon' ? ['icon-button', iconVariantClass[variant]] : variantClass[variant],
                    sizeClass[size],
                    fullWidth && 'w-full',
                    className,
                )}
                disabled={disabled || loading}
                aria-busy={loading || undefined}
                {...props}
            >
                {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {!loading && leftIcon && <span className="inline-flex">{leftIcon}</span>}
                <span>{children}</span>
                {!loading && rightIcon && <span className="inline-flex">{rightIcon}</span>}
            </button>
        );
    }
);

Button.displayName = 'Button';

export { Button };
