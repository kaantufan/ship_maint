import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Spotlight Card
 * Aceternity UI-inspired mouse-tracking glow effect
 * Ultra-premium interactive component
 */

export interface SpotlightCardProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
    className?: string;
    spotlightColor?: string;
    spotlightSize?: number;
}

const SpotlightCard = React.forwardRef<HTMLDivElement, SpotlightCardProps>(
    (
        {
            children,
            className,
            spotlightColor = 'rgba(var(--n-accent), 0.15)',
            spotlightSize = 400,
            ...props
        },
        forwardedRef
    ) => {
        const [mousePosition, setMousePosition] = React.useState({ x: 0, y: 0 });
        const [isHovered, setIsHovered] = React.useState(false);
        const cardRef = React.useRef<HTMLDivElement>(null);

        const handleMouseMove = React.useCallback(
            (e: React.MouseEvent<HTMLDivElement>) => {
                if (!cardRef.current) return;
                const rect = cardRef.current.getBoundingClientRect();
                setMousePosition({
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top,
                });
            },
            []
        );

        const handleMouseEnter = React.useCallback(() => {
            setIsHovered(true);
        }, []);

        const handleMouseLeave = React.useCallback(() => {
            setIsHovered(false);
        }, []);

        // Merge refs
        React.useImperativeHandle(forwardedRef, () => cardRef.current as HTMLDivElement);

        return (
            <div
                ref={cardRef}
                className={cn(
                    'relative overflow-hidden rounded-xl',
                    'bg-[rgb(var(--n-panel))]',
                    'border border-[rgb(var(--n-border))]/50',
                    'transition-all duration-300 ease-cinematic',
                    'hover:border-[rgb(var(--n-accent))]/30',
                    'group',
                    className
                )}
                onMouseMove={handleMouseMove}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                {...props}
            >
                {/* Spotlight overlay */}
                <div
                    className={cn(
                        'pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-500',
                        isHovered && 'opacity-100'
                    )}
                    style={{
                        background: `radial-gradient(${spotlightSize}px circle at ${mousePosition.x}px ${mousePosition.y}px, ${spotlightColor}, transparent 40%)`,
                    }}
                />

                {/* Border glow on hover */}
                <div
                    className={cn(
                        'pointer-events-none absolute inset-0 rounded-xl opacity-0 transition-opacity duration-500',
                        'group-hover:opacity-100'
                    )}
                    style={{
                        boxShadow: `inset 0 0 1px 1px rgba(var(--n-accent), 0.1)`,
                    }}
                />

                {/* Content */}
                <div className="relative z-10">{children}</div>
            </div>
        );
    }
);

SpotlightCard.displayName = 'SpotlightCard';

// ============================================
// SPOTLIGHT CONTAINER (Multiple cards)
// ============================================

export interface SpotlightContainerProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
    className?: string;
}

const SpotlightContainer = React.forwardRef<HTMLDivElement, SpotlightContainerProps>(
    ({ children, className, ...props }, ref) => {
        return (
            <div
                ref={ref}
                className={cn(
                    'relative',
                    'before:absolute before:inset-0 before:rounded-xl',
                    'before:bg-gradient-to-r before:from-transparent before:via-[rgb(var(--n-accent))]/5 before:to-transparent',
                    'before:opacity-0 hover:before:opacity-100',
                    'before:transition-opacity before:duration-700',
                    className
                )}
                {...props}
            >
                {children}
            </div>
        );
    }
);

SpotlightContainer.displayName = 'SpotlightContainer';

export { SpotlightCard, SpotlightContainer };
