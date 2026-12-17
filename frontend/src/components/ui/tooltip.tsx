import * as React from 'react';
import { cn } from '../../lib/utils';
import { useExitPresence } from '../../lib/motion';

/**
 * Neryth 4.0 Tooltip Component
 * Accessible, position-aware tooltip with keyboard support
 */

export interface TooltipProps {
    children: React.ReactNode;
    content: React.ReactNode;
    side?: 'top' | 'right' | 'bottom' | 'left';
    delay?: number;
    className?: string;
    disabled?: boolean;
}

const sideStyles = {
    top: 'bottom-full left-1/2 -translate-x-1/2 mb-2',
    right: 'left-full top-1/2 -translate-y-1/2 ml-2',
    bottom: 'top-full left-1/2 -translate-x-1/2 mt-2',
    left: 'right-full top-1/2 -translate-y-1/2 mr-2',
};

// The surface grows from the edge that faces the trigger.
const originStyles = {
    top: 'origin-bottom',
    right: 'origin-left',
    bottom: 'origin-top',
    left: 'origin-right',
};

const arrowStyles = {
    top: 'top-full left-1/2 -translate-x-1/2 border-t-[rgb(var(--n-panel))]',
    right: 'right-full top-1/2 -translate-y-1/2 border-r-[rgb(var(--n-panel))]',
    bottom: 'bottom-full left-1/2 -translate-x-1/2 border-b-[rgb(var(--n-panel))]',
    left: 'left-full top-1/2 -translate-y-1/2 border-l-[rgb(var(--n-panel))]',
};

export function Tooltip({
    children,
    content,
    side = 'top',
    delay = 200,
    className,
    disabled = false,
}: TooltipProps) {
    const [isVisible, setIsVisible] = React.useState(false);
    const [isFocused, setIsFocused] = React.useState(false);
    const timeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const triggerRef = React.useRef<HTMLDivElement>(null);

    const show = () => {
        if (disabled) return;
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        timeoutRef.current = setTimeout(() => setIsVisible(true), delay);
    };

    const hide = () => {
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        setIsVisible(false);
    };

    React.useEffect(() => {
        return () => {
            if (timeoutRef.current) clearTimeout(timeoutRef.current);
        };
    }, []);

    const isOpen = isVisible || isFocused;
    const { mounted, closing } = useExitPresence(isOpen);

    return (
        <div className="relative inline-flex">
            <div
                ref={triggerRef}
                onMouseEnter={show}
                onMouseLeave={hide}
                onFocus={() => setIsFocused(true)}
                onBlur={() => setIsFocused(false)}
                className="inline-flex"
            >
                {children}
            </div>
            
            {mounted && (
                <div
                    role="tooltip"
                    data-closing={closing || undefined}
                    className={cn(
                        'absolute z-50 px-3 py-2',
                        'rounded-lg text-sm font-medium',
                        'bg-[rgb(var(--n-panel))]',
                        'border border-[rgb(var(--n-border))]/50',
                        'shadow-dropdown',
                        'text-[rgb(var(--n-text-0))]',
                        'whitespace-nowrap',
                        'menu-surface',
                        originStyles[side],
                        sideStyles[side],
                        className
                    )}
                >
                    {content}
                    {/* Arrow */}
                    <span
                        className={cn(
                            'absolute w-2 h-2',
                            'border-4 border-transparent',
                            arrowStyles[side]
                        )}
                    />
                </div>
            )}
        </div>
    );
}

// Simple tooltip trigger wrapper
export interface TooltipTriggerProps {
    children: React.ReactElement;
    asChild?: boolean;
}

export function TooltipProvider({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}
