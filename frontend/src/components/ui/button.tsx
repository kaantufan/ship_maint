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
        const baseStyles = cn(
            // Base
            'inline-flex items-center justify-center gap-2 whitespace-nowrap',
            'rounded-xl text-sm font-semibold',
            'transition-all duration-300 ease-cinematic',
            'focus-visible:outline-none focus-visible:ring-2',
            'disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed',
            
            // Hover effects
            'hover:scale-[1.02] hover:-translate-y-0.5',
            'active:scale-[0.98] active:translate-y-0',
            
            // Full width
            fullWidth && 'w-full',
        );

        const variants = {
            // Primary - Cyan gradient (Ocean Tech theme)
            default: cn(
                'relative overflow-hidden',
                'bg-gradient-to-r from-[rgb(var(--n-accent))] to-[rgb(var(--n-accent-light))]',
                'text-[rgb(var(--n-bg-0))] font-bold',
                'shadow-lg shadow-[rgb(var(--n-accent))]/25',
                'hover:shadow-xl hover:shadow-[rgb(var(--n-accent))]/40',
                'hover:from-[rgb(var(--n-accent-light))] hover:to-[rgb(var(--n-accent))]',
                'before:absolute before:inset-0 before:bg-white/20 before:opacity-0 before:hover:opacity-100 before:transition-opacity',
                glow && 'hover:shadow-[0_0_30px_rgba(34,211,238,0.5)]',
            ),
            
            // Gradient - Premium gradient effect
            gradient: cn(
                'relative overflow-hidden',
                'bg-gradient-to-r from-[rgb(var(--n-accent))] via-[rgb(var(--n-accent-light))] to-[rgb(var(--n-accent))]',
                'bg-[length:200%_auto]',
                'text-[rgb(var(--n-bg-0))] font-bold',
                'shadow-lg shadow-[rgb(var(--n-accent))]/30',
                'hover:shadow-xl hover:shadow-[rgb(var(--n-accent))]/50',
                'hover:bg-[position:100%_center]',
                'transition-all duration-500',
                'animate-gradient-shift',
            ),
            
            // Premium - Glassmorphism + Glow
            premium: cn(
                'relative overflow-hidden',
                'bg-[rgb(var(--n-panel))]/80 backdrop-blur-xl',
                'border border-[rgb(var(--n-accent))]/50',
                'text-[rgb(var(--n-accent))]',
                'shadow-[0_0_20px_rgba(34,211,238,0.15)]',
                'hover:shadow-[0_0_30px_rgba(34,211,238,0.3)]',
                'hover:border-[rgb(var(--n-accent))]',
                'hover:bg-[rgb(var(--n-panel))]',
            ),
            
            // Secondary - Glass effect
            secondary: cn(
                'bg-[rgb(var(--n-panel-alt))]/80 backdrop-blur-sm',
                'text-[rgb(var(--n-text-0))]',
                'border border-[rgb(var(--n-border))]/60',
                'shadow-sm',
                'hover:bg-[rgb(var(--n-panel))]',
                'hover:border-[rgb(var(--n-accent))]/40',
                'hover:shadow-md hover:shadow-[rgb(var(--n-accent))]/10',
            ),
            
            // Outline - Clean bordered
            outline: cn(
                'bg-transparent',
                'text-[rgb(var(--n-text-1))]',
                'border-2 border-[rgb(var(--n-border))]/70',
                'hover:bg-[rgb(var(--n-panel-alt))]/50',
                'hover:text-[rgb(var(--n-text-0))]',
                'hover:border-[rgb(var(--n-accent))]/60',
            ),
            
            // Ghost - Minimal
            ghost: cn(
                'bg-transparent',
                'text-[rgb(var(--n-text-1))]',
                'hover:bg-[rgb(var(--n-panel-alt))]',
                'hover:text-[rgb(var(--n-text-0))]',
            ),
            
            // Destructive - Rose gradient
            destructive: cn(
                'relative overflow-hidden',
                'bg-gradient-to-r from-[rgb(var(--n-crit))] to-[rgb(251,146,154)]',
                'text-white font-bold',
                'shadow-lg shadow-[rgb(var(--n-crit))]/25',
                'hover:shadow-xl hover:shadow-[rgb(var(--n-crit))]/40',
                glow && 'hover:shadow-[0_0_30px_rgba(251,113,133,0.5)]',
            ),
            
            // Success - Emerald gradient
            success: cn(
                'relative overflow-hidden',
                'bg-gradient-to-r from-[rgb(var(--n-ok))] to-[rgb(110,231,183)]',
                'text-[rgb(var(--n-bg-0))] font-bold',
                'shadow-lg shadow-[rgb(var(--n-ok))]/25',
                'hover:shadow-xl hover:shadow-[rgb(var(--n-ok))]/40',
                glow && 'hover:shadow-[0_0_30px_rgba(52,211,153,0.5)]',
            ),
        };

        const sizes = {
            sm: 'h-8 px-3 py-1.5 text-xs rounded-lg',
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
