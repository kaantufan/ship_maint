import * as React from 'react';
import { cn } from '../../lib/utils';
import { useExitPresence } from '../../lib/motion';

/**
 * Neryth 4.0 Popover Component
 * Floating panel for menus, filters, and overlays
 */

export interface PopoverProps {
    children: React.ReactNode;
    content: React.ReactNode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    side?: 'top' | 'right' | 'bottom' | 'left';
    align?: 'start' | 'center' | 'end';
    className?: string;
    triggerClassName?: string;
}

const sideStyles = {
    top: 'bottom-full mb-2',
    right: 'left-full ml-2',
    bottom: 'top-full mt-2',
    left: 'right-full mr-2',
};

// The surface grows from the edge that faces the trigger.
const originStyles = {
    top: 'origin-bottom',
    right: 'origin-left',
    bottom: 'origin-top',
    left: 'origin-right',
};

const alignStyles = {
    start: 'left-0',
    center: 'left-1/2 -translate-x-1/2',
    end: 'right-0',
};

export function Popover({
    children,
    content,
    open: controlledOpen,
    onOpenChange,
    side = 'bottom',
    align = 'center',
    className,
    triggerClassName,
}: PopoverProps) {
    const [internalOpen, setInternalOpen] = React.useState(false);
    const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;
    const containerRef = React.useRef<HTMLDivElement>(null);
    const { mounted, closing } = useExitPresence(isOpen);

    const handleOpenChange = React.useCallback((newOpen: boolean) => {
        if (controlledOpen === undefined) {
            setInternalOpen(newOpen);
        }
        onOpenChange?.(newOpen);
    }, [controlledOpen, onOpenChange]);

    React.useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                handleOpenChange(false);
            }
        };

        if (isOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isOpen, handleOpenChange]);

    return (
        <div ref={containerRef} className={cn('relative inline-block', triggerClassName)}>
            <div
                onClick={() => handleOpenChange(!isOpen)}
                className="cursor-pointer"
            >
                {children}
            </div>

            {mounted && (
                <div
                    data-closing={closing || undefined}
                    className={cn(
                        'absolute z-50 min-w-[200px]',
                        'rounded-xl',
                        'bg-[rgb(var(--n-panel))]',
                        'border border-[rgb(var(--n-border))]/50',
                        'shadow-dropdown',
                        'menu-surface',
                        originStyles[side],
                        sideStyles[side],
                        alignStyles[align],
                        className
                    )}
                >
                    {content}
                </div>
            )}
        </div>
    );
}

export interface PopoverContentProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
}

export const PopoverContent = React.forwardRef<HTMLDivElement, PopoverContentProps>(
    ({ children, className, ...props }, ref) => (
        <div
            ref={ref}
            className={cn('p-4', className)}
            {...props}
        >
            {children}
        </div>
    )
);
PopoverContent.displayName = 'PopoverContent';

export interface PopoverTriggerProps {
    children: React.ReactNode;
    asChild?: boolean;
}

export function PopoverTrigger({ children, asChild }: PopoverTriggerProps) {
    if (asChild && React.isValidElement(children)) {
        return children;
    }
    return <>{children}</>;
}
