import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth Badge
 * Maps the existing variants onto the five shared .badge-* tones in index.css
 * (pill, 12px/500, one 6px dot, 6% tone). Size and dot props stay for API compatibility:
 * the language has one badge size and every badge carries its single dot.
 */

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
    variant?: 'default' | 'secondary' | 'outline' | 'success' | 'warning' | 'danger' | 'info';
    size?: 'default' | 'sm' | 'lg';
    dot?: boolean;
    dotPosition?: 'left' | 'right';
}

const toneClass: Record<NonNullable<BadgeProps['variant']>, string> = {
    default: 'badge-info',
    info: 'badge-info',
    secondary: 'badge-neutral',
    outline: 'badge-neutral',
    success: 'badge-success',
    warning: 'badge-warning',
    danger: 'badge-danger',
};

const Badge = React.forwardRef<HTMLDivElement, BadgeProps>(
    ({ className, variant = 'default', size, dot, dotPosition, ...props }, ref) => {
        void size; void dot; void dotPosition;
        return <div ref={ref} className={cn(toneClass[variant], 'transition-colors duration-200', className)} {...props} />;
    }
);

Badge.displayName = 'Badge';

export { Badge };
