import { useEffect, useId, useLayoutEffect, useRef, useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
    SURFACE_SCALE, getTriggerPoint, originFor, reducedFade, scrimIn, surfaceIn, surfaceOut, useReducedMotion,
} from '../lib/motion';

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
    size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
    descriptionId?: string;
}

// Open modals, oldest first. Escape and the Tab trap act only on the topmost one,
// so a confirm dialog opened from inside another modal does not close both.
const openModalStack: string[] = [];

const focusableSelector = 'input, select, textarea, a[href], button, [tabindex]';

function getFocusableElements(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => {
        if (element.tabIndex < 0 || element.matches(':disabled')) return false;
        if ('disabled' in element && Boolean((element as HTMLButtonElement).disabled)) return false;
        if (element instanceof HTMLInputElement && element.type === 'hidden') return false;
        let current: HTMLElement | null = element;
        while (current && current !== root.parentElement) {
            if (current.hidden
                || current.hasAttribute('inert')
                || current.getAttribute('aria-hidden') === 'true') return false;
            const style = window.getComputedStyle(current);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            if (current === root) break;
            current = current.parentElement;
        }
        return true;
    });
}

export default function Modal({ isOpen, onClose, title, children, size = 'md', descriptionId }: ModalProps) {
    const { t } = useTranslation();
    const modalRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const triggerRef = useRef<HTMLElement | null>(null);
    const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
    const reduceMotion = useReducedMotion();
    const [origin, setOrigin] = useState('center');

    // The surface grows from the centre of the control that opened it. Runs before paint and before
    // focus moves into the dialog (that happens in a later frame), so the trigger is still the focused element.
    useLayoutEffect(() => {
        if (!isOpen || !modalRef.current) return;
        setOrigin(originFor(modalRef.current.getBoundingClientRect(), getTriggerPoint()));
    }, [isOpen, portalTarget]);

    // Create portal target on mount
    useEffect(() => {
        let el = document.getElementById('modal-portal-root');
        if (!el) {
            el = document.createElement('div');
            el.id = 'modal-portal-root';
            document.body.appendChild(el);
        }
        setPortalTarget(el);
    }, []);

    // Focus trap: cycle Tab/Shift+Tab within modal
    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (openModalStack[openModalStack.length - 1] !== titleId) return;
        if (e.key === 'Escape') {
            onClose();
            return;
        }
        if (e.key === 'Tab' && modalRef.current) {
            const focusable = getFocusableElements(modalRef.current);
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey) {
                if (document.activeElement === first) { e.preventDefault(); last.focus(); }
            } else {
                if (document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
        }
    }, [onClose, titleId]);

    useEffect(() => {
        if (!isOpen) return undefined;
        openModalStack.push(titleId);
        return () => {
            const index = openModalStack.lastIndexOf(titleId);
            if (index >= 0) openModalStack.splice(index, 1);
        };
    }, [isOpen, titleId]);

    // Effect A — runs only when isOpen changes.
    // Captures the trigger element, locks body scroll, auto-focuses the first
    // interactive element (inputs before buttons so form inputs win), and
    // restores focus when the modal closes.
    // NOT in the same effect as the keydown listener so that changes to
    // handleKeyDown identity (caused by inline onClose props in callers) do not
    // re-run the focus logic on every render.
    useEffect(() => {
        if (!isOpen) return undefined;
        const trigger = document.activeElement as HTMLElement | null;
        triggerRef.current = trigger;
        document.body.style.overflow = 'hidden';
        const frame = requestAnimationFrame(() => {
            if (!modalRef.current) return;
            const focusable = getFocusableElements(modalRef.current);
            const firstFormControl = focusable.find((element) => (
                element instanceof HTMLInputElement
                || element instanceof HTMLSelectElement
                || element instanceof HTMLTextAreaElement
            ));
            (firstFormControl ?? focusable[0])?.focus();
        });
        return () => {
            cancelAnimationFrame(frame);
            document.body.style.overflow = 'unset';
            if (trigger?.isConnected && typeof trigger.focus === 'function') trigger.focus();
        };
    }, [isOpen]);

    // Effect B — attaches / detaches the keydown listener.
    // Depends on handleKeyDown so Esc and Tab trap always use the latest onClose ref.
    useEffect(() => {
        if (!isOpen) return;
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen, handleKeyDown]);

    const handleBackdropClick = (e: React.MouseEvent) => {
        if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
            onClose();
        }
    };

    const sizeClasses: Record<string, string> = {
        sm: 'max-w-sm',
        md: 'max-w-md',
        lg: 'max-w-lg',
        xl: 'max-w-xl',
        '2xl': 'max-w-2xl',
    };

    if (!portalTarget) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    key="modal-overlay"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1, transition: reduceMotion ? reducedFade : scrimIn }}
                    exit={{ opacity: 0, pointerEvents: 'none', transition: reduceMotion ? reducedFade : surfaceOut }}
                    className="fixed inset-0 z-50 flex items-center justify-center bg-[rgb(var(--n-scrim)/0.46)] p-4"
                    onClick={handleBackdropClick}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    aria-describedby={descriptionId}
                >
                    <motion.div
                        key="modal-panel"
                        ref={modalRef}
                        style={{ transformOrigin: origin }}
                        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: SURFACE_SCALE }}
                        animate={{ opacity: 1, scale: 1, transition: reduceMotion ? reducedFade : surfaceIn }}
                        exit={reduceMotion
                            ? { opacity: 0, transition: reducedFade }
                            : { opacity: 0, scale: SURFACE_SCALE, transition: surfaceOut }}
                        className={`${sizeClasses[size]} dialog w-full`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Header */}
                        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-n-hairline px-5 py-3">
                            <h2 id={titleId} className="text-base font-semibold text-n-text">{title}</h2>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label={t('common.close')}
                                className="icon-button"
                            >
                                <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                        </div>

                        {/* Content */}
                        <div className="min-h-0 overflow-y-auto px-5 py-5 max-h-[calc(100dvh-10rem)]">
                            {children}
                        </div>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>,
        portalTarget
    );
}
