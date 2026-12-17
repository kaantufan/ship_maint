import * as React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { seat, instant } from '../../lib/motion';
import { cn } from '../../lib/utils';

/**
 * Neryth Tabs Component
 * Accessible tab navigation; the selected tab keeps its pill (colours/radius/lines follow the new language).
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
    /** Scopes the shared pill (layoutId) to this tab list. */
    id: string;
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

    const id = React.useId();

    const handleValueChange = (newValue: string) => {
        if (controlledValue === undefined) {
            setInternalValue(newValue);
        }
        onValueChange?.(newValue);
    };

    return (
        <TabsContext.Provider value={{ value, onValueChange: handleValueChange, id }}>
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
                'p-1 rounded-control',
                'bg-n-control',
                'border border-n-control-line',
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
        const reduceMotion = useReducedMotion();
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
                    'rounded-control transition-colors duration-200',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--n-accent))]',
                    isActive
                        ? 'text-n-text'
                        : 'text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-text-1))]',
                    className
                )}
                {...props}
            >
                {isActive && (
                    <motion.span
                        layoutId={`tab-fill-${context.id}`}
                        transition={reduceMotion ? instant : seat}
                        className="absolute inset-0 rounded-control border border-n-control-line bg-[rgb(var(--n-panel))]"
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
