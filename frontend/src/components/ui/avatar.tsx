import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Avatar Component
 * User profile images with fallback initials
 */

export interface AvatarProps extends React.HTMLAttributes<HTMLDivElement> {
    src?: string;
    alt?: string;
    fallback?: string;
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
    variant?: 'circle' | 'square' | 'rounded';
    status?: 'online' | 'offline' | 'away' | 'busy';
}

const sizeStyles = {
    xs: 'w-6 h-6 text-[10px]',
    sm: 'w-8 h-8 text-xs',
    md: 'w-10 h-10 text-sm',
    lg: 'w-12 h-12 text-base',
    xl: 'w-16 h-16 text-lg',
};

const variantStyles = {
    circle: 'rounded-full',
    square: 'rounded-none',
    rounded: 'rounded-xl',
};

const statusColors = {
    online: 'bg-[rgb(var(--n-ok))]',
    offline: 'bg-[rgb(var(--n-muted))]',
    away: 'bg-[rgb(var(--n-warn))]',
    busy: 'bg-[rgb(var(--n-crit))]',
};

export const Avatar = React.forwardRef<HTMLDivElement, AvatarProps>(
    (
        {
            src,
            alt,
            fallback,
            size = 'md',
            variant = 'circle',
            status,
            className,
            ...props
        },
        ref
    ) => {
        const [error, setError] = React.useState(false);

        // Get initials from fallback or alt
        const getInitials = () => {
            const text = fallback || alt || '';
            return text
                .split(' ')
                .map((n) => n[0])
                .join('')
                .toUpperCase()
                .slice(0, 2);
        };

        // Generate consistent color from string
        const getColorFromString = (str: string) => {
            const colors = [
                'bg-blue-500',
                'bg-green-500',
                'bg-purple-500',
                'bg-pink-500',
                'bg-indigo-500',
                'bg-teal-500',
                'bg-orange-500',
                'bg-cyan-500',
            ];
            let hash = 0;
            for (let i = 0; i < str.length; i++) {
                hash = str.charCodeAt(i) + ((hash << 5) - hash);
            }
            return colors[Math.abs(hash) % colors.length];
        };

        const showImage = src && !error;
        const showFallback = !showImage && (fallback || alt);
        const fallbackBg = showFallback ? getColorFromString(fallback || alt || '') : 'bg-[rgb(var(--n-panel-alt))]';

        return (
            <div
                ref={ref}
                className={cn(
                    'relative inline-flex items-center justify-center',
                    'overflow-hidden',
                    'bg-[rgb(var(--n-panel-alt))]',
                    sizeStyles[size],
                    variantStyles[variant],
                    className
                )}
                {...props}
            >
                {showImage ? (
                    <img
                        src={src}
                        alt={alt}
                        className="w-full h-full object-cover"
                        onError={() => setError(true)}
                    />
                ) : showFallback ? (
                    <span
                        className={cn(
                            'flex items-center justify-center w-full h-full',
                            'font-semibold text-white',
                            fallbackBg
                        )}
                    >
                        {getInitials()}
                    </span>
                ) : (
                    <svg
                        className="w-1/2 h-1/2 text-[rgb(var(--n-muted))]"
                        fill="currentColor"
                        viewBox="0 0 24 24"
                    >
                        <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
                    </svg>
                )}

                {/* Status indicator */}
                {status && (
                    <span
                        className={cn(
                            'absolute bottom-0 right-0',
                            'w-2.5 h-2.5 rounded-full border-2 border-[rgb(var(--n-panel))]',
                            statusColors[status]
                        )}
                    />
                )}
            </div>
        );
    }
);
Avatar.displayName = 'Avatar';

export interface AvatarGroupProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
    max?: number;
    spacing?: 'tight' | 'normal' | 'loose';
}

export function AvatarGroup({
    children,
    max,
    spacing = 'normal',
    className,
    ...props
}: AvatarGroupProps) {
    const childrenArray = React.Children.toArray(children);
    const visibleChildren = max ? childrenArray.slice(0, max) : childrenArray;
    const remainingCount = max ? childrenArray.length - max : 0;

    const spacingStyles = {
        tight: '-space-x-2',
        normal: '-space-x-3',
        loose: '-space-x-4',
    };

    return (
        <div
            className={cn(
                'flex items-center',
                spacingStyles[spacing],
                className
            )}
            {...props}
        >
            {visibleChildren.map((child, index) => (
                <div
                    key={index}
                    className="relative ring-2 ring-[rgb(var(--n-panel))] rounded-full"
                >
                    {child}
                </div>
            ))}
            {remainingCount > 0 && (
                <div
                    className={cn(
                        'relative flex items-center justify-center',
                        'w-10 h-10 rounded-full',
                        'bg-[rgb(var(--n-panel-alt))]',
                        'ring-2 ring-[rgb(var(--n-panel))]',
                        'text-sm font-medium text-[rgb(var(--n-muted))]'
                    )}
                >
                    +{remainingCount}
                </div>
            )}
        </div>
    );
}
