import * as React from 'react';
import { cn } from '../../lib/utils';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';

/**
 * Neryth Button
 * Emits the shared .btn-* classes from index.css (one look for JSX buttons and
 * plain-class buttons). Focus, disabled, press and loading states live in that CSS:
 * while `loading` the label, icons and width stay (hidden, still named), the spinner overlays them.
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

const sizeClass = {
    default: '',
    sm: 'btn-sm',
    lg: 'btn-lg',
    xl: 'btn-xl',
    icon: 'btn-icon',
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
                    variantClass[variant],
                    sizeClass[size],
                    fullWidth && 'w-full',
                    loading && 'is-loading',
                    className,
                )}
                disabled={disabled || loading}
                aria-busy={loading || undefined}
                {...props}
            >
                {loading && <Loader2 className="btn-spinner h-4 w-4 animate-spin" aria-hidden="true" />}
                {leftIcon && <span className="inline-flex">{leftIcon}</span>}
                <span>{children}</span>
                {rightIcon && <span className="inline-flex">{rightIcon}</span>}
            </button>
        );
    }
);

Button.displayName = 'Button';

export { Button };
