import * as React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { X } from '@phosphor-icons/react';

/**
 * Neryth 4.0 Dialog/Modal Component
 * Accessible modal with focus trap, backdrop, and animations
 * Renders via portal outside #root to avoid inert/stacking issues
 */

export interface DialogProps {
    children: React.ReactNode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    className?: string;
}

interface DialogContextValue {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

const DialogContext = React.createContext<DialogContextValue | undefined>(undefined);

export function Dialog({
    children,
    open: controlledOpen,
    onOpenChange,
    className,
}: DialogProps) {
    const [internalOpen, setInternalOpen] = React.useState(false);
    const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;

    const handleOpenChange = React.useCallback((newOpen: boolean) => {
        if (controlledOpen === undefined) {
            setInternalOpen(newOpen);
        }
        onOpenChange?.(newOpen);
    }, [controlledOpen, onOpenChange]);

    return (
        <DialogContext.Provider value={{ open: isOpen, onOpenChange: handleOpenChange }}>
            <div className={className}>{children}</div>
        </DialogContext.Provider>
    );
}

export interface DialogTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    children: React.ReactNode;
    asChild?: boolean;
}

export const DialogTrigger = React.forwardRef<HTMLButtonElement, DialogTriggerProps>(
    ({ children, asChild, ...props }, ref) => {
        const context = React.useContext(DialogContext);
        if (!context) throw new Error('DialogTrigger must be used within Dialog');

        if (asChild && React.isValidElement(children)) {
            return React.cloneElement(children, {
                onClick: () => context.onOpenChange(true),
            } as React.HTMLAttributes<HTMLElement>);
        }

        return (
            <button ref={ref} onClick={() => context.onOpenChange(true)} {...props}>
                {children}
            </button>
        );
    }
);
DialogTrigger.displayName = 'DialogTrigger';

export interface DialogContentProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
}

export const DialogContent = React.forwardRef<HTMLDivElement, DialogContentProps>(
    ({ children, className, ...props }, ref) => {
        const { t } = useTranslation();
        const context = React.useContext(DialogContext);
        if (!context) throw new Error('DialogContent must be used within Dialog');
        const { open, onOpenChange } = context;

        const contentRef = React.useRef<HTMLDivElement>(null);
        const [portalTarget, setPortalTarget] = React.useState<HTMLElement | null>(null);
        React.useImperativeHandle(ref, () => contentRef.current!);

        // Get portal target on mount
        React.useEffect(() => {
            let el = document.getElementById('dialog-portal-root');
            if (!el) {
                el = document.createElement('div');
                el.id = 'dialog-portal-root';
                document.body.appendChild(el);
            }
            setPortalTarget(el);
        }, []);

        // Focus trap
        React.useEffect(() => {
            if (!open) return;

            const content = contentRef.current;
            if (!content) return;

            const focusable = content.querySelectorAll<HTMLElement>(
                'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
            );
            const firstElement = focusable[0];
            firstElement?.focus();

            const handleKeyDown = (e: KeyboardEvent) => {
                if (e.key === 'Escape') {
                    onOpenChange(false);
                    return;
                }
                if (e.key !== 'Tab') return;

                const lastElement = focusable[focusable.length - 1];
                if (e.shiftKey && document.activeElement === firstElement) {
                    e.preventDefault();
                    lastElement?.focus();
                } else if (!e.shiftKey && document.activeElement === lastElement) {
                    e.preventDefault();
                    firstElement?.focus();
                }
            };

            document.addEventListener('keydown', handleKeyDown);
            return () => document.removeEventListener('keydown', handleKeyDown);
        }, [open, onOpenChange]);

        // Lock body scroll
        React.useEffect(() => {
            if (open) {
                document.body.style.overflow = 'hidden';
            } else {
                document.body.style.overflow = '';
            }
            return () => {
                document.body.style.overflow = '';
            };
        }, [open]);

        if (!open || !portalTarget) return null;

        return createPortal(
            <>
                {/* Backdrop */}
                <div
                    className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm animate-fade-in"
                    onClick={() => onOpenChange(false)}
                    aria-hidden="true"
                />

                {/* Dialog */}
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
                    <div
                        ref={contentRef}
                        role="dialog"
                        aria-modal="true"
                        className={cn(
                            'relative w-full max-w-lg pointer-events-auto',
                            'rounded-2xl',
                            'bg-[rgb(var(--n-panel))]',
                            'border border-[rgb(var(--n-border))]/50',
                            'shadow-elevated',
                            'animate-scale-in',
                            className
                        )}
                        {...props}
                    >
                        {children}

                        {/* Close button */}
                        <button
                            onClick={() => onOpenChange(false)}
                            className={cn(
                                'absolute top-4 right-4',
                                'p-2 rounded-lg',
                                'text-[rgb(var(--n-muted))]',
                                'hover:text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]',
                                'transition-colors'
                            )}
                            aria-label={t('common.closeDialog')}
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>
            </>,
            portalTarget
        );
    }
);
DialogContent.displayName = 'DialogContent';

export interface DialogHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
}

export function DialogHeader({ children, className, ...props }: DialogHeaderProps) {
    return (
        <div className={cn('px-6 pt-6 pb-2', className)} {...props}>
            {children}
        </div>
    );
}

export interface DialogTitleProps extends React.HTMLAttributes<HTMLHeadingElement> {
    children: React.ReactNode;
}

export function DialogTitle({ children, className, ...props }: DialogTitleProps) {
    return (
        <h2
            className={cn(
                'text-lg font-semibold text-[rgb(var(--n-text-0))]',
                className
            )}
            {...props}
        >
            {children}
        </h2>
    );
}

export interface DialogDescriptionProps extends React.HTMLAttributes<HTMLParagraphElement> {
    children: React.ReactNode;
}

export function DialogDescription({ children, className, ...props }: DialogDescriptionProps) {
    return (
        <p
            className={cn(
                'text-sm text-[rgb(var(--n-muted))] mt-1',
                className
            )}
            {...props}
        >
            {children}
        </p>
    );
}

export interface DialogFooterProps extends React.HTMLAttributes<HTMLDivElement> {
    children: React.ReactNode;
}

export function DialogFooter({ children, className, ...props }: DialogFooterProps) {
    return (
        <div
            className={cn(
                'flex items-center justify-end gap-3',
                'px-6 pb-6 pt-4',
                className
            )}
            {...props}
        >
            {children}
        </div>
    );
}
