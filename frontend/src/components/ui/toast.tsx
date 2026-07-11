import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { motion, AnimatePresence } from 'framer-motion';

/**
 * Neryth 4.0 Toast System
 * Native notification system with stacking support
 */

export interface Toast {
    id: string;
    title?: string;
    description?: string;
    variant?: 'default' | 'success' | 'warning' | 'error';
    duration?: number;
    action?: {
        label: string;
        onClick: () => void;
    };
}

interface ToastContextValue {
    toasts: Toast[];
    addToast: (toast: Omit<Toast, 'id'>) => string;
    removeToast: (id: string) => void;
    updateToast: (id: string, toast: Partial<Toast>) => void;
}

const ToastContext = React.createContext<ToastContextValue | undefined>(undefined);

export function useToast() {
    const context = React.useContext(ToastContext);
    if (!context) throw new Error('useToast must be used within ToastProvider');
    return context;
}

export interface ToastProviderProps {
    children: React.ReactNode;
}

export function ToastProvider({ children }: ToastProviderProps) {
    const [toasts, setToasts] = React.useState<Toast[]>([]);

    const addToast = React.useCallback((toast: Omit<Toast, 'id'>) => {
        const id = crypto.randomUUID().slice(0, 9);
        setToasts((prev) => [...prev, { ...toast, id }]);
        return id;
    }, []);

    const removeToast = React.useCallback((id: string) => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
    }, []);

    const updateToast = React.useCallback((id: string, toast: Partial<Toast>) => {
        setToasts((prev) =>
            prev.map((t) => (t.id === id ? { ...t, ...toast } : t))
        );
    }, []);

    return (
        <ToastContext.Provider value={{ toasts, addToast, removeToast, updateToast }}>
            {children}
            <ToastViewport />
        </ToastContext.Provider>
    );
}

function ToastViewport() {
    const { toasts, removeToast } = useToast();

    return (
        <div
            className={cn(
                'fixed bottom-4 right-4 z-[100]',
                'flex flex-col gap-2',
                'max-w-[420px] w-full'
            )}
        >
            <AnimatePresence mode="popLayout">
                {toasts.map((toast) => (
                    <ToastItem
                        key={toast.id}
                        toast={toast}
                        onRemove={() => removeToast(toast.id)}
                    />
                ))}
            </AnimatePresence>
        </div>
    );
}

interface ToastItemProps {
    toast: Toast;
    onRemove: () => void;
}

function ToastItem({ toast, onRemove }: ToastItemProps) {
    const { t } = useTranslation();
    const duration = toast.duration || 5000;

    React.useEffect(() => {
        const timer = setTimeout(onRemove, duration);
        return () => clearTimeout(timer);
    }, [duration, onRemove]);

    const variantStyles = {
        default: 'border-[rgb(var(--n-border))]/50',
        success: 'border-[rgb(var(--n-ok))]/30 bg-[rgb(var(--n-ok))]/5',
        warning: 'border-[rgb(var(--n-warn))]/30 bg-[rgb(var(--n-warn))]/5',
        error: 'border-[rgb(var(--n-crit))]/30 bg-[rgb(var(--n-crit))]/5',
    };

    const iconColors = {
        default: 'text-[rgb(var(--n-accent))]',
        success: 'text-[rgb(var(--n-ok))]',
        warning: 'text-[rgb(var(--n-warn))]',
        error: 'text-[rgb(var(--n-crit))]',
    };

    return (
        <motion.div
            layout
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: 100, scale: 0.95 }}
            transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
            className={cn(
                'relative overflow-hidden rounded-xl',
                'bg-[rgb(var(--n-panel))]',
                'border shadow-lg',
                'p-4',
                variantStyles[toast.variant || 'default']
            )}
        >
            {/* Progress bar */}
            <motion.div
                initial={{ scaleX: 1 }}
                animate={{ scaleX: 0 }}
                transition={{ duration: duration / 1000, ease: 'linear' }}
                className={cn(
                    'absolute bottom-0 left-0 right-0 h-0.5 origin-left',
                    toast.variant === 'success' && 'bg-[rgb(var(--n-ok))]',
                    toast.variant === 'warning' && 'bg-[rgb(var(--n-warn))]',
                    toast.variant === 'error' && 'bg-[rgb(var(--n-crit))]',
                    toast.variant === 'default' && 'bg-[rgb(var(--n-accent))]'
                )}
            />

            <div className="flex items-start gap-3">
                {/* Icon */}
                <div className={cn('mt-0.5', iconColors[toast.variant || 'default'])}>
                    {toast.variant === 'success' && (
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                        </svg>
                    )}
                    {toast.variant === 'error' && (
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    )}
                    {toast.variant === 'warning' && (
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                    )}
                    {(!toast.variant || toast.variant === 'default') && (
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                    )}
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0">
                    {toast.title && (
                        <p className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                            {toast.title}
                        </p>
                    )}
                    {toast.description && (
                        <p className={cn(
                            'text-sm text-[rgb(var(--n-muted))]',
                            toast.title && 'mt-1'
                        )}>
                            {toast.description}
                        </p>
                    )}
                    {toast.action && (
                        <button
                            onClick={toast.action.onClick}
                            className="mt-2 text-sm font-medium text-[rgb(var(--n-accent))] hover:text-[rgb(var(--n-accent-light))] transition-colors"
                        >
                            {toast.action.label}
                        </button>
                    )}
                </div>

                {/* Close button */}
                <button
                    onClick={onRemove}
                    className={cn(
                        'p-1 rounded-lg',
                        'text-[rgb(var(--n-muted))]',
                        'hover:text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]',
                        'transition-colors'
                    )}
                    aria-label={t('notifications.close')}
                >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                </button>
            </div>
        </motion.div>
    );
}

// Utility functions
export function toast(options: Omit<Toast, 'id'>) {
    // This is a helper that can be used outside React components
    // It requires the ToastProvider to be mounted
    const event = new CustomEvent('neryth-toast', { detail: options });
    window.dispatchEvent(event);
}
