import * as React from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, type HTMLMotionProps } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { X } from '@phosphor-icons/react';
import {
    SURFACE_SCALE, getTriggerPoint, originFor, reducedFade, scrimIn, surfaceIn, surfaceOut, useReducedMotion,
} from '../../lib/motion';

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
        const reduceMotion = useReducedMotion();
        const [origin, setOrigin] = React.useState('center');

        // Grow from the control that opened the dialog: runs before paint, before focus moves in.
        React.useLayoutEffect(() => {
            if (!open || !contentRef.current) return;
            setOrigin(originFor(contentRef.current.getBoundingClientRect(), getTriggerPoint()));
        }, [open, portalTarget]);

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

        if (!portalTarget) return null;

        return createPortal(
            <AnimatePresence>
                {open && (
                    <motion.div
                        key="dialog-scrim"
                        className="fixed inset-0 z-50 bg-[rgb(var(--n-scrim)/0.46)]"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1, transition: reduceMotion ? reducedFade : scrimIn }}
                        exit={{ opacity: 0, pointerEvents: 'none', transition: reduceMotion ? reducedFade : surfaceOut }}
                        onClick={() => onOpenChange(false)}
                        aria-hidden="true"
                    />
                )}
                {open && (
                <div key="dialog-layer" className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
                    <motion.div
                        ref={contentRef}
                        role="dialog"
                        aria-modal="true"
                        style={{ transformOrigin: origin }}
                        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: SURFACE_SCALE }}
                        animate={{ opacity: 1, scale: 1, transition: reduceMotion ? reducedFade : surfaceIn }}
                        exit={reduceMotion
                            ? { opacity: 0, pointerEvents: 'none', transition: reducedFade }
                            : { opacity: 0, scale: SURFACE_SCALE, pointerEvents: 'none', transition: surfaceOut }}
                        className={cn(
                            'dialog relative w-full max-w-lg pointer-events-auto',
                            'max-h-[calc(100dvh-2rem)] overflow-y-auto',
                            className
                        )}
                        {...(props as unknown as HTMLMotionProps<'div'>)}
                    >
                        {children}

                        {/* Close button */}
                        <button
                            onClick={() => onOpenChange(false)}
                            className="icon-button absolute top-3 right-3"
                            aria-label={t('common.closeDialog')}
                        >
                            <X size={18} aria-hidden="true" />
                        </button>
                    </motion.div>
                </div>
                )}
            </AnimatePresence>,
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
        <div className={cn('px-5 pt-5 pb-2 pr-14', className)} {...props}>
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
                'text-[18px] leading-6 font-semibold text-[rgb(var(--n-text-0))]',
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
                'px-5 pb-5 pt-4',
                className
            )}
            {...props}
        >
            {children}
        </div>
    );
}
