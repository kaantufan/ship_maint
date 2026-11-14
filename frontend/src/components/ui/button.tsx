import * as React from 'react';
import { cn } from '../../lib/utils';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';

/**
 * Neryth 4.0 Button System
 * Ultra-premium button variants with gradient, glow and modern effects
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
        // v7.5 Nordic A-language: flat, sharp, no glow/gradient/scale.
        // `glow` prop kept for API compat but is intentionally a no-op.
        void glow;
        const baseStyles = cn(
            // Base
            'inline-flex items-center justify-center gap-2 whitespace-nowrap',
            'rounded-btn text-sm font-semibold',
            'transition-[background-color,border-color,color,transform] duration-150 ease-cinematic',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--n-accent))] focus-visible:ring-offset-2 focus-visible:ring-offset-[rgb(var(--n-bg-0))]',
            'disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed',

            // Physical press (no lift, no scale)
            'active:translate-y-px',

            // Full width
            fullWidth && 'w-full',
        );

        const variants = {
            // Primary - solid teal accent
            default: cn(
                'bg-[rgb(var(--n-accent))] text-white dark:text-[#04222B] font-semibold',
                'border border-transparent',
                'hover:bg-[rgb(var(--n-accent-strong))]',
            ),

            // Gradient - flattened to solid accent (same language as primary)
            gradient: cn(
                'bg-[rgb(var(--n-accent))] text-white dark:text-[#04222B] font-semibold',
                'border border-transparent',
                'hover:bg-[rgb(var(--n-accent-strong))]',
            ),

            // Premium - accent-outline ghost (flat, no glow)
            premium: cn(
                'bg-[rgb(var(--n-panel))]',
                'border border-[rgb(var(--n-accent))]/50',
                'text-[rgb(var(--n-accent))]',
                'hover:bg-[rgb(var(--n-accent))]/[0.08]',
                'hover:border-[rgb(var(--n-accent))]',
            ),

            // Secondary - panel-alt surface
            secondary: cn(
                'bg-[rgb(var(--n-panel-alt))]',
                'text-[rgb(var(--n-text-0))]',
                'border border-[rgb(var(--n-border))]',
                'hover:border-[rgb(var(--n-accent))]/40',
            ),

            // Outline - clean bordered
            outline: cn(
                'bg-transparent',
                'text-[rgb(var(--n-text-1))]',
                'border border-[rgb(var(--n-border))]',
                'hover:bg-[rgb(var(--n-panel-alt))]',
                'hover:text-[rgb(var(--n-text-0))]',
                'hover:border-[rgb(var(--n-accent))]/50',
            ),

            // Ghost - minimal
            ghost: cn(
                'bg-transparent',
                'text-[rgb(var(--n-text-1))]',
                'border border-transparent',
                'hover:bg-[rgb(var(--n-panel-alt))]',
                'hover:text-[rgb(var(--n-text-0))]',
            ),

            // Destructive - solid crit
            destructive: cn(
                'bg-[rgb(var(--n-crit))] text-[rgb(var(--n-on-crit))] font-semibold',
                'border border-transparent',
                'hover:brightness-95',
            ),

            // Success - solid ok
            success: cn(
                'bg-[rgb(var(--n-ok-strong))] text-[rgb(var(--n-on-ok))] font-semibold',
                'border border-transparent',
                'hover:brightness-95',
            ),
        };

        const sizes = {
            sm: 'h-10 px-3 py-1.5 text-xs rounded-btn [@media(pointer:coarse)]:h-11',
            default: 'h-11 px-5 py-2.5 text-sm',
            lg: 'h-13 px-6 py-3 text-base',
            xl: 'h-14 px-8 py-4 text-lg',
            icon: 'h-11 w-11 p-0',
        };

        return (
            <button
                ref={ref}
                className={cn(baseStyles, variants[variant], sizes[size], className)}
                disabled={disabled || loading}
                aria-busy={loading || undefined}
                {...props}
            >
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                {!loading && leftIcon && <span className="mr-1">{leftIcon}</span>}
                <span className="relative z-10">{children}</span>
                {!loading && rightIcon && <span className="ml-1">{rightIcon}</span>}
            </button>
        );
    }
);

Button.displayName = 'Button';

export { Button };
