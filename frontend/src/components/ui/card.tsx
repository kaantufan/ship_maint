import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Card System
 * Ultra-premium card variants: default, elevated, glass, interactive, spotlight, stat, alert
 */

// ============================================
// CARD COMPONENT
// ============================================

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
    variant?: 'default' | 'elevated' | 'glass' | 'interactive' | 'spotlight' | 'stat' | 'alert';
    accent?: 'default' | 'success' | 'warning' | 'danger' | 'info';
}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
    ({ className, variant = 'default', accent = 'default', ...props }, ref) => {
        const baseStyles = cn(
            'rounded-xl',
            'transition-all duration-200 ease-cinematic',
        );

        const variants = {
            default: cn(
                'bg-[rgb(var(--n-panel))]',
                'border border-[rgb(var(--n-border))]/50',
            ),
            elevated: cn(
                'bg-[rgb(var(--n-panel))]',
                'border border-[rgb(var(--n-border))]/50',
                'shadow-panel',
            ),
            glass: cn(
                'bg-[rgb(var(--n-panel))]/80',
                'backdrop-blur-xl',
                'border border-[rgb(var(--n-border))]/30',
            ),
            interactive: cn(
                'bg-[rgb(var(--n-panel))]',
                'border border-[rgb(var(--n-border))]/50',
                'shadow-panel',
                'hover:shadow-panel-hover hover:-translate-y-[2px]',
                'cursor-pointer',
            ),
            spotlight: cn(
                'bg-[rgb(var(--n-panel))]',
                'border border-[rgb(var(--n-border))]/50',
                'relative overflow-hidden',
                'group',
            ),
            stat: cn(
                'bg-[rgb(var(--n-panel))]',
                'border border-[rgb(var(--n-border))]/30',
                'p-5',
            ),
            alert: cn(
                'bg-[rgb(var(--n-panel))]',
                'border-l-[3px]',
                accent === 'success' && 'border-l-[rgb(var(--n-ok))]',
                accent === 'warning' && 'border-l-[rgb(var(--n-warn))]',
                accent === 'danger' && 'border-l-[rgb(var(--n-crit))]',
                accent === 'info' && 'border-l-[rgb(var(--n-accent))]',
                accent === 'default' && 'border-l-[rgb(var(--n-accent))]',
            ),
        };

        return (
            <div
                ref={ref}
                className={cn(baseStyles, variants[variant], className)}
                {...props}
            />
        );
    }
);

Card.displayName = 'Card';

// ============================================
// CARD HEADER
// ============================================

export interface CardHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
    title?: string;
    description?: string;
    icon?: React.ReactNode;
    action?: React.ReactNode;
}

const CardHeader = React.forwardRef<HTMLDivElement, CardHeaderProps>(
    ({ className, title, description, icon, action, children, ...props }, ref) => (
        <div
            ref={ref}
            className={cn(
                'flex flex-col gap-1.5 p-5 pb-0',
                className
            )}
            {...props}
        >
            {(title || description || icon || action) ? (
                <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                        {title && (
                            <div className="flex items-center gap-2">
                                {icon && <span className="text-[rgb(var(--n-muted))]">{icon}</span>}
                                <h3 className="text-lg font-semibold tracking-tight text-[rgb(var(--n-text-0))] truncate">
                                    {title}
                                </h3>
                            </div>
                        )}
                        {description && (
                            <p className="text-sm text-[rgb(var(--n-muted))] mt-1">
                                {description}
                            </p>
                        )}
                    </div>
                    {action && <div className="flex-shrink-0">{action}</div>}
                </div>
            ) : children}
        </div>
    )
);

CardHeader.displayName = 'CardHeader';

// ============================================
// CARD CONTENT
// ============================================

const CardContent = React.forwardRef<
    HTMLDivElement,
    React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
    <div ref={ref} className={cn('p-5', className)} {...props} />
));

CardContent.displayName = 'CardContent';

// ============================================
// CARD FOOTER
// ============================================

const CardFooter = React.forwardRef<
    HTMLDivElement,
    React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
    <div
        ref={ref}
        className={cn(
            'flex items-center gap-2 p-5 pt-0',
            className
        )}
        {...props}
    />
));

CardFooter.displayName = 'CardFooter';

// ============================================
// STAT CARD (Specialized for KPIs)
// ============================================

export interface StatCardProps extends React.HTMLAttributes<HTMLDivElement> {
    title: string;
    value: string | number;
    trend?: {
        value: number;
        label?: string;
    };
    icon?: React.ReactNode;
    iconColor?: 'default' | 'success' | 'warning' | 'danger' | 'info';
}

const StatCard = React.forwardRef<HTMLDivElement, StatCardProps>(
    ({ className, title, value, trend, icon, iconColor = 'default', ...props }, ref) => {
        const iconColors = {
            default: 'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))]',
            success: 'bg-[rgb(var(--n-ok))]/10 text-[rgb(var(--n-ok))]',
            warning: 'bg-[rgb(var(--n-warn))]/10 text-[rgb(var(--n-warn))]',
            danger: 'bg-[rgb(var(--n-crit))]/10 text-[rgb(var(--n-crit))]',
            info: 'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))]',
        };

        const trendColor = trend && trend.value > 0
            ? 'text-[rgb(var(--n-ok))]'
            : trend && trend.value < 0
                ? 'text-[rgb(var(--n-crit))]'
                : 'text-[rgb(var(--n-muted))]';

        return (
            <Card
                ref={ref}
                variant="stat"
                className={cn(
                    'group cursor-pointer',
                    'hover:shadow-panel-hover hover:-translate-y-[2px]',
                    className
                )}
                {...props}
            >
                <div className="flex items-start justify-between">
                    <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium tracking-wide uppercase text-[rgb(var(--n-muted))] truncate">
                            {title}
                        </p>
                        <p className="mt-2 text-3xl font-bold tracking-tighter tabular-nums text-[rgb(var(--n-text-0))]">
                            {typeof value === 'number' ? value.toLocaleString() : value}
                        </p>
                        {trend && (
                            <div className="mt-2 flex items-center gap-1.5">
                                <span className={cn('text-xs font-semibold', trendColor)}>
                                    {trend.value > 0 ? '+' : ''}{trend.value}%
                                </span>
                                {trend.label && (
                                    <span className="text-xs text-[rgb(var(--n-muted))]">
                                        {trend.label}
                                    </span>
                                )}
                            </div>
                        )}
                    </div>
                    {icon && (
                        <div className={cn(
                            'flex-shrink-0 p-2.5 rounded-xl',
                            iconColors[iconColor]
                        )}>
                            {icon}
                        </div>
                    )}
                </div>
            </Card>
        );
    }
);

StatCard.displayName = 'StatCard';

export { Card, CardHeader, CardContent, CardFooter, StatCard };
