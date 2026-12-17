import * as React from 'react';
import { cn } from '../../lib/utils';
import { useExitPresence } from '../../lib/motion';
import { Check, CaretRight as ChevronRight } from '@phosphor-icons/react';

/**
 * Neryth 4.0 Dropdown Menu Component
 * Accessible nested menu with keyboard navigation
 */

export interface DropdownMenuProps {
    children: React.ReactNode;
    className?: string;
}

interface DropdownMenuContextValue {
    open: boolean;
    setOpen: (open: boolean) => void;
    activeIndex: number;
    setActiveIndex: (index: number) => void;
}

const DropdownMenuContext = React.createContext<DropdownMenuContextValue | undefined>(undefined);

export function DropdownMenu({ children, className }: DropdownMenuProps) {
    const [open, setOpen] = React.useState(false);
    const [activeIndex, setActiveIndex] = React.useState(-1);

    return (
        <DropdownMenuContext.Provider value={{ open, setOpen, activeIndex, setActiveIndex }}>
            <div className={cn('relative inline-block', className)}>{children}</div>
        </DropdownMenuContext.Provider>
    );
}

export interface DropdownMenuTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    children: React.ReactNode;
    asChild?: boolean;
}

export const DropdownMenuTrigger = React.forwardRef<HTMLButtonElement, DropdownMenuTriggerProps>(
    ({ children, asChild, onClick, ...props }, ref) => {
        const context = React.useContext(DropdownMenuContext);
        if (!context) throw new Error('DropdownMenuTrigger must be used within DropdownMenu');

        const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
            context.setOpen(!context.open);
            onClick?.(e);
        };

        if (asChild && React.isValidElement(children)) {
            return React.cloneElement(children, {
                ref,
                onClick: handleClick,
                ...props,
            } as React.HTMLAttributes<HTMLElement>);
        }

        return (
            <button ref={ref} onClick={handleClick} {...props}>
                {children}
            </button>
        );
    }
);
DropdownMenuTrigger.displayName = 'DropdownMenuTrigger';

export interface DropdownMenuContentProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
    align?: 'start' | 'center' | 'end';
    sideOffset?: number;
}

export const DropdownMenuContent = React.forwardRef<HTMLDivElement, DropdownMenuContentProps>(
    ({ children, className, align = 'center', sideOffset = 4, ...props }, ref) => {
        const context = React.useContext(DropdownMenuContext);
        if (!context) throw new Error('DropdownMenuContent must be used within DropdownMenu');
        const { open, setOpen, activeIndex, setActiveIndex } = context;

        const contentRef = React.useRef<HTMLDivElement>(null);
        React.useImperativeHandle(ref, () => contentRef.current!);
        const { mounted, closing } = useExitPresence(open);

        // Click outside to close
        React.useEffect(() => {
            const handleClickOutside = (event: MouseEvent) => {
                if (contentRef.current && !contentRef.current.contains(event.target as Node)) {
                    setOpen(false);
                }
            };

            if (open) {
                document.addEventListener('mousedown', handleClickOutside);
            }

            return () => {
                document.removeEventListener('mousedown', handleClickOutside);
            };
        }, [open, setOpen]);

        // Keyboard navigation
        React.useEffect(() => {
            const handleKeyDown = (e: KeyboardEvent) => {
                if (!open) return;

                const items = contentRef.current?.querySelectorAll('[role="menuitem"]');
                if (!items) return;

                switch (e.key) {
                    case 'Escape':
                        setOpen(false);
                        break;
                    case 'ArrowDown':
                        e.preventDefault();
                        setActiveIndex(Math.min(activeIndex + 1, items.length - 1));
                        (items[Math.min(activeIndex + 1, items.length - 1)] as HTMLElement)?.focus();
                        break;
                    case 'ArrowUp':
                        e.preventDefault();
                        setActiveIndex(Math.max(activeIndex - 1, 0));
                        (items[Math.max(activeIndex - 1, 0)] as HTMLElement)?.focus();
                        break;
                }
            };

            document.addEventListener('keydown', handleKeyDown);
            return () => document.removeEventListener('keydown', handleKeyDown);
        }, [open, activeIndex, setOpen, setActiveIndex]);

        if (!mounted) return null;

        const alignStyles = {
            start: 'left-0 origin-top-left',
            center: 'left-1/2 -translate-x-1/2 origin-top',
            end: 'right-0 origin-top-right',
        };

        return (
            <div
                ref={contentRef}
                role="menu"
                data-closing={closing || undefined}
                className={cn(
                    'absolute z-50 min-w-[12rem]',
                    'mt-1',
                    alignStyles[align],
                    'rounded-xl',
                    'bg-[rgb(var(--n-panel))]',
                    'border border-[rgb(var(--n-border))]/50',
                    'shadow-dropdown',
                    'menu-surface',
                    'p-1',
                    className
                )}
                style={{ marginTop: sideOffset }}
                {...props}
            >
                {children}
            </div>
        );
    }
);
DropdownMenuContent.displayName = 'DropdownMenuContent';

export interface DropdownMenuItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    children: React.ReactNode;
    inset?: boolean;
    onSelect?: () => void;
}

export const DropdownMenuItem = React.forwardRef<HTMLButtonElement, DropdownMenuItemProps>(
    ({ children, className, inset, onSelect, onClick, ...props }, ref) => {
        const context = React.useContext(DropdownMenuContext);
        if (!context) throw new Error('DropdownMenuItem must be used within DropdownMenu');

        const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
            onSelect?.();
            onClick?.(e);
            context.setOpen(false);
        };

        return (
            <button
                ref={ref}
                role="menuitem"
                onClick={handleClick}
                className={cn(
                    'relative flex items-center w-full',
                    'px-2 py-1.5 text-sm',
                    'rounded-lg',
                    'text-[rgb(var(--n-text-0))]',
                    'hover:bg-[rgb(var(--n-panel-alt))]',
                    'focus:bg-[rgb(var(--n-panel-alt))] focus:outline-none',
                    'transition-colors',
                    inset && 'pl-8',
                    className
                )}
                {...props}
            >
                {children}
            </button>
        );
    }
);
DropdownMenuItem.displayName = 'DropdownMenuItem';

export interface DropdownMenuCheckboxItemProps extends Omit<DropdownMenuItemProps, 'onSelect'> {
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
}

export const DropdownMenuCheckboxItem = React.forwardRef<HTMLButtonElement, DropdownMenuCheckboxItemProps>(
    ({ children, className, checked, onCheckedChange, ...props }, ref) => {
        const handleSelect = () => {
            onCheckedChange?.(!checked);
        };

        return (
            <DropdownMenuItem
                ref={ref}
                onSelect={handleSelect}
                className={cn('pl-8', className)}
                {...props}
            >
                <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                    {checked && <Check size={14} className="text-[rgb(var(--n-accent))]" />}
                </span>
                {children}
            </DropdownMenuItem>
        );
    }
);
DropdownMenuCheckboxItem.displayName = 'DropdownMenuCheckboxItem';

export type DropdownMenuSeparatorProps = React.HTMLAttributes<HTMLDivElement>;

export function DropdownMenuSeparator({ className, ...props }: DropdownMenuSeparatorProps) {
    return (
        <div
            className={cn(
                '-mx-1 my-1 h-px',
                'bg-[rgb(var(--n-border))]/50',
                className
            )}
            {...props}
        />
    );
}

export interface DropdownMenuLabelProps extends React.HTMLAttributes<HTMLDivElement> {
    inset?: boolean;
}

export function DropdownMenuLabel({ className, inset, ...props }: DropdownMenuLabelProps) {
    return (
        <div
            className={cn(
                'px-2 py-1.5 text-xs font-semibold text-[rgb(var(--n-muted))]',
                inset && 'pl-8',
                className
            )}
            {...props}
        />
    );
}

export interface DropdownMenuGroupProps {
    children: React.ReactNode;
}

export function DropdownMenuGroup({ children }: DropdownMenuGroupProps) {
    return <div role="group">{children}</div>;
}

export interface DropdownMenuSubProps {
    children: React.ReactNode;
}

export function DropdownMenuSub({ children }: DropdownMenuSubProps) {
    const [open, setOpen] = React.useState(false);
    return (
        <DropdownMenuContext.Provider value={{ open, setOpen, activeIndex: -1, setActiveIndex: () => {} }}>
            <div className="relative">{children}</div>
        </DropdownMenuContext.Provider>
    );
}

export const DropdownMenuSubTrigger = React.forwardRef<HTMLButtonElement, DropdownMenuItemProps>(
    ({ children, className, ...props }, ref) => {
        const context = React.useContext(DropdownMenuContext);
        if (!context) throw new Error('DropdownMenuSubTrigger must be used within DropdownMenuSub');

        return (
            <button
                ref={ref}
                onMouseEnter={() => context.setOpen(true)}
                className={cn(
                    'relative flex items-center w-full justify-between',
                    'px-2 py-1.5 text-sm',
                    'rounded-lg',
                    'text-[rgb(var(--n-text-0))]',
                    'hover:bg-[rgb(var(--n-panel-alt))]',
                    'focus:bg-[rgb(var(--n-panel-alt))] focus:outline-none',
                    'transition-colors',
                    'pr-8',
                    className
                )}
                {...props}
            >
                {children}
                <ChevronRight size={14} className="absolute right-2 text-[rgb(var(--n-muted))]" />
            </button>
        );
    }
);
DropdownMenuSubTrigger.displayName = 'DropdownMenuSubTrigger';

export const DropdownMenuSubContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
    ({ children, className, ...props }, ref) => {
        const context = React.useContext(DropdownMenuContext);
        if (!context) throw new Error('DropdownMenuSubContent must be used within DropdownMenuSub');

        if (!context.open) return null;

        return (
            <div
                ref={ref}
                className={cn(
                    'absolute left-full top-0 z-50 min-w-[12rem]',
                    'ml-1',
                    'rounded-xl',
                    'bg-[rgb(var(--n-panel))]',
                    'border border-[rgb(var(--n-border))]/50',
                    'shadow-dropdown',
                    'animate-slide-left',
                    'p-1',
                    className
                )}
                onMouseLeave={() => context.setOpen(false)}
                {...props}
            >
                {children}
            </div>
        );
    }
);
DropdownMenuSubContent.displayName = 'DropdownMenuSubContent';
