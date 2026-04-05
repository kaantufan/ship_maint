import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Badge System
 * Pill-style status badges with dot indicators
 */

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
    variant?: 'default' | 'secondary' | 'outline' | 'success' | 'warning' | 'danger' | 'info';
    size?: 'default' | 'sm' | 'lg';
    dot?: boolean;
    dotPosition?: 'left' | 'right';
}

const Badge = React.forwardRef<HTMLDivElement, BadgeProps>(
    (
        {
            className,
            variant = 'default',
            size = 'default',
            dot = false,
            dotPosition = 'left',
            children,
            ...props
        },
        ref
    ) => {
        const baseStyles = cn(
            'inline-flex items-center gap-1.5',
            'rounded-full font-medium',
            'transition-colors duration-200',
        );

        const sizes = {
            sm: 'px-2 py-0.5 text-[10px]',
            default: 'px-2.5 py-1 text-xs',
            lg: 'px-3 py-1.5 text-sm',
        };

        const variants = {
            default: cn(
                'bg-[rgb(var(--n-accent))]/10',
                'text-[rgb(var(--n-accent))]',
                'border border-[rgb(var(--n-accent))]/20',
            ),
            secondary: cn(
                'bg-[rgb(var(--n-panel-alt))]',
                'text-[rgb(var(--n-text-1))]',
                'border border-[rgb(var(--n-border))]/50',
            ),
            outline: cn(
                'bg-transparent',
                'text-[rgb(var(--n-muted))]',
                'border border-[rgb(var(--n-border))]',
            ),
            success: cn(
                'bg-[rgb(var(--n-ok))]/10',
                'text-[rgb(var(--n-ok))]',
                'border border-[rgb(var(--n-ok))]/20',
            ),
            warning: cn(
                'bg-[rgb(var(--n-warn))]/10',
                'text-[rgb(var(--n-warn))]',
                'border border-[rgb(var(--n-warn))]/20',
            ),
            danger: cn(
                'bg-[rgb(var(--n-crit))]/10',
                'text-[rgb(var(--n-crit))]',
                'border border-[rgb(var(--n-crit))]/20',
            ),
            info: cn(
                'bg-[rgb(var(--n-accent))]/10',
                'text-[rgb(var(--n-accent))]',
                'border border-[rgb(var(--n-accent))]/20',
            ),
        };

        const dotColors = {
            default: 'bg-[rgb(var(--n-accent))]',
            secondary: 'bg-[rgb(var(--n-muted))]',
            outline: 'bg-[rgb(var(--n-muted))]',
            success: 'bg-[rgb(var(--n-ok))]',
            warning: 'bg-[rgb(var(--n-warn))]',
            danger: 'bg-[rgb(var(--n-crit))]',
            info: 'bg-[rgb(var(--n-accent))]',
        };

        const Dot = () => (
            <span className={cn('w-1.5 h-1.5 rounded-full', dotColors[variant])} />
        );

        return (
            <div
                ref={ref}
                className={cn(baseStyles, sizes[size], variants[variant], className)}
                {...props}
            >
                {dot && dotPosition === 'left' && <Dot />}
                {children}
                {dot && dotPosition === 'right' && <Dot />}
            </div>
        );
    }
);

Badge.displayName = 'Badge';

export { Badge };
