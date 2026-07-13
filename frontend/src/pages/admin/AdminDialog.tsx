import { useCallback, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from '@phosphor-icons/react';

interface AdminDialogProps {
    open: boolean;
    title: string;
    closeLabel: string;
    onClose: () => void;
    children: React.ReactNode;
    size?: 'sm' | 'md' | 'lg';
}

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Small, accessible dialog primitive for the platform console.
 * It keeps admin actions in the page language and avoids native browser prompts.
 */
export default function AdminDialog({ open, title, closeLabel, onClose, children, size = 'md' }: AdminDialogProps) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLElement | null>(null);
    const onCloseRef = useRef(onClose);
    const titleId = useId();
    onCloseRef.current = onClose;

    const handleKeyDown = useCallback((event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            onCloseRef.current();
            return;
        }
        if (event.key !== 'Tab' || !dialogRef.current) return;

        const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
        if (focusable.length === 0) {
            event.preventDefault();
            dialogRef.current.focus();
            return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }, []);

    useEffect(() => {
        if (!open) return;

        triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', handleKeyDown);

        requestAnimationFrame(() => {
            const firstField = dialogRef.current?.querySelector<HTMLElement>('input, select, textarea');
            const firstFocusable = dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
            (firstField || firstFocusable || dialogRef.current)?.focus();
        });

        return () => {
            document.body.style.overflow = previousOverflow;
            document.removeEventListener('keydown', handleKeyDown);
            triggerRef.current?.focus();
        };
    }, [handleKeyDown, open]);

    if (!open || typeof document === 'undefined') return null;

    const sizeClass = size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-2xl' : 'max-w-lg';

    return createPortal(
        <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                ref={dialogRef}
                tabIndex={-1}
                className={`card-elevated w-full ${sizeClass} max-h-[min(90vh,720px)] overflow-y-auto p-5 outline-none sm:p-6`}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <div className="flex items-start justify-between gap-4 border-b border-n-border pb-4">
                    <h2 id={titleId} className="text-lg font-semibold text-n-text">{title}</h2>
                    <button type="button" className="icon-button" onClick={onClose} aria-label={closeLabel}>
                        <X size={17} aria-hidden="true" />
                    </button>
                </div>
                <div className="pt-5">{children}</div>
            </div>
        </div>,
        document.body,
    );
}
