import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth Card System
 * Flat containers: 1px structural line, 16px radius, no fill, no shadow, no blur, no coloured edge.
 * Padding stays with the caller (CardHeader / CardContent / className), so a Card never double-pads.
 */

// ============================================
// CARD COMPONENT
// ============================================

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
    variant?: 'default' | 'elevated' | 'glass' | 'interactive' | 'spotlight' | 'stat' | 'alert';
    accent?: 'default' | 'success' | 'warning' | 'danger' | 'info';
}

// Every variant shares one flat look; only interactive adds a hover fill, stat a padding and spotlight clipping.
const variantClass: Record<NonNullable<CardProps['variant']>, string> = {
    default: '',
    elevated: '',
    glass: '',
    alert: '',
    interactive: 'cursor-pointer hover:bg-n-control hover:border-n-control-line',
    spotlight: 'relative overflow-hidden',
    stat: 'p-5',
};

const Card = React.forwardRef<HTMLDivElement, CardProps>(
    ({ className, variant = 'default', accent = 'default', ...props }, ref) => {
        // `accent` kept for API compat: the language has no coloured card edges.
        void accent;

        return (
            <div
                ref={ref}
                className={cn('rounded-card border border-n-hairline min-w-0 transition-all duration-200 ease-cinematic', variantClass[variant], className)}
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
                                <h3 className="truncate text-[rgb(var(--n-text-0))]">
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
    ({ className, title, value, trend, icon, iconColor = 'default', onClick, ...props }, ref) => {
        const iconColors = {
            default: 'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))]',
            success: 'bg-[rgb(var(--n-ok))]/10 text-[rgb(var(--n-ok-strong))]',
            warning: 'bg-[rgb(var(--n-warn))]/10 text-[rgb(var(--n-warn))]',
            danger: 'bg-[rgb(var(--n-crit))]/10 text-[rgb(var(--n-crit-text))]',
            info: 'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))]',
        };

        const trendColor = trend && trend.value > 0
            ? 'text-[rgb(var(--n-ok-strong))]'
            : trend && trend.value < 0
                ? 'text-[rgb(var(--n-crit-text))]'
                : 'text-[rgb(var(--n-muted))]';

        return (
            <Card
                ref={ref}
                // Only a card that actually does something looks clickable.
                variant={onClick ? 'interactive' : 'stat'}
                className={cn('p-5', className)}
                onClick={onClick}
                {...props}
            >
                <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                        <p className="truncate text-xs font-semibold text-[rgb(var(--n-muted))]">
                            {title}
                        </p>
                        <p className="metric-number mt-2">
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
                            'flex-shrink-0 p-2 rounded-control',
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
