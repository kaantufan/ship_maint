import * as React from 'react';
import { cn } from '../../lib/utils';

/**
 * Neryth 4.0 Tabs Component
 * Accessible tab navigation with keyboard support
 */

export interface TabsProps {
    children: React.ReactNode;
    defaultValue?: string;
    value?: string;
    onValueChange?: (value: string) => void;
    className?: string;
}

interface TabsContextValue {
    value: string;
    onValueChange: (value: string) => void;
}

const TabsContext = React.createContext<TabsContextValue | undefined>(undefined);

export function Tabs({
    children,
    defaultValue,
    value: controlledValue,
    onValueChange,
    className,
}: TabsProps) {
    const [internalValue, setInternalValue] = React.useState(defaultValue || '');
    const value = controlledValue !== undefined ? controlledValue : internalValue;

    const handleValueChange = (newValue: string) => {
        if (controlledValue === undefined) {
            setInternalValue(newValue);
        }
        onValueChange?.(newValue);
    };

    return (
        <TabsContext.Provider value={{ value, onValueChange: handleValueChange }}>
            <div className={cn('w-full', className)}>{children}</div>
        </TabsContext.Provider>
    );
}

export interface TabsListProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
}

export const TabsList = React.forwardRef<HTMLDivElement, TabsListProps>(
    ({ children, className, ...props }, ref) => (
        <div
            ref={ref}
            className={cn(
                'inline-flex items-center gap-1',
                'p-1 rounded-[var(--n-radius-card)]',
                'bg-[rgb(var(--n-panel-alt))]',
                'border border-[rgb(var(--n-border))]/30',
                className
            )}
            role="tablist"
            {...props}
        >
            {children}
        </div>
    )
);
TabsList.displayName = 'TabsList';

export interface TabsTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    value: string;
    children: React.ReactNode;
}

export const TabsTrigger = React.forwardRef<HTMLButtonElement, TabsTriggerProps>(
    ({ value, children, className, ...props }, ref) => {
        const context = React.useContext(TabsContext);
        if (!context) throw new Error('TabsTrigger must be used within Tabs');

        const isActive = context.value === value;

        return (
            <button
                ref={ref}
                role="tab"
                aria-selected={isActive}
                onClick={() => context.onValueChange(value)}
                className={cn(
                    'relative px-4 py-2 text-sm font-medium',
                    'rounded-lg transition-all duration-200',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--n-accent))]/30',
                    isActive
                        ? 'text-[rgb(var(--n-accent))]'
                        : 'text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-text-1))]',
                    className
                )}
                {...props}
            >
                {isActive && (
                    <span
                        className="absolute inset-0 rounded-lg bg-[rgb(var(--n-panel))] shadow-sm"
                        aria-hidden="true"
                    />
                )}
                <span className="relative z-10">{children}</span>
            </button>
        );
    }
);
TabsTrigger.displayName = 'TabsTrigger';

export interface TabsContentProps extends React.HTMLAttributes<HTMLDivElement> {
    value: string;
    children: React.ReactNode;
}

export const TabsContent = React.forwardRef<HTMLDivElement, TabsContentProps>(
    ({ value, children, className, ...props }, ref) => {
        const context = React.useContext(TabsContext);
        if (!context) throw new Error('TabsContent must be used within Tabs');

        const isActive = context.value === value;
        if (!isActive) return null;

        return (
            <div
                ref={ref}
                role="tabpanel"
                className={cn(
                    'mt-4 animate-fade-in',
                    className
                )}
                {...props}
            >
                {children}
            </div>
        );
    }
);
TabsContent.displayName = 'TabsContent';
