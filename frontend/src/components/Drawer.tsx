import { useEffect, useRef, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "@phosphor-icons/react";

/**
 * Drawer — Right-slide-over panel (Audit S2-T20).
 * Use for forms with 4+ fields. For 1-3 field confirms, prefer Modal.
 * Use full-page route for 10+ field multi-section workflows.
 */
interface DrawerProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
    width?: "sm" | "md" | "lg";
    footer?: React.ReactNode;
}

const widthClasses: Record<string, string> = {
    sm: "max-w-md",  // 448px
    md: "max-w-lg",  // 512px
    lg: "max-w-2xl", // 672px
};

export default function Drawer({ isOpen, onClose, title, children, width = "md", footer }: DrawerProps) {
    const drawerRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLElement | null>(null);
    const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

    useEffect(() => {
        let el = document.getElementById("drawer-portal-root");
        if (!el) { el = document.createElement("div"); el.id = "drawer-portal-root"; document.body.appendChild(el); }
        setPortalTarget(el);
    }, []);

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (e.key === "Escape") { onClose(); return; }
        if (e.key === "Tab" && drawerRef.current) {
            const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
                "button, [href], input, select, textarea, [tabindex]:not([tabindex=\"-1\"])"
            );
            if (focusable.length === 0) return;
            const first = focusable[0]; const last = focusable[focusable.length - 1];
            if (e.shiftKey) { if (document.activeElement === first) { e.preventDefault(); last.focus(); } }
            else { if (document.activeElement === last) { e.preventDefault(); first.focus(); } }
        }
    }, [onClose]);

    useEffect(() => {
        if (isOpen) {
            triggerRef.current = document.activeElement as HTMLElement;
            document.addEventListener("keydown", handleKeyDown);
            document.body.style.overflow = "hidden";
            requestAnimationFrame(() => {
                const firstFocusable = drawerRef.current?.querySelector<HTMLElement>(
                    "button, [href], input, select, textarea, [tabindex]:not([tabindex=\"-1\"])"
                );
                firstFocusable?.focus();
            });
        }
        return () => {
            document.removeEventListener("keydown", handleKeyDown);
            document.body.style.overflow = "unset";
            if (triggerRef.current && typeof triggerRef.current.focus === "function") triggerRef.current.focus();
        };
    }, [isOpen, handleKeyDown]);

    if (!portalTarget) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    key="drawer-overlay"
                    initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                    transition={{ duration: 0.15 }}
                    className="fixed inset-0 z-50 flex justify-end"
                    style={{ background: "rgba(4, 3, 10, 0.6)" }}
                    onClick={(e) => { if (drawerRef.current && !drawerRef.current.contains(e.target as Node)) onClose(); }}
                    role="dialog" aria-modal="true" aria-labelledby="drawer-title"
                >
                    <motion.div
                        key="drawer-panel" ref={drawerRef}
                        initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }}
                        transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                        className={`${widthClasses[width]} w-full bg-n-panel border-l border-n-border flex flex-col h-full`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between px-6 py-4 border-b border-n-border flex-shrink-0">
                            <h2 id="drawer-title" className="text-base font-semibold text-n-text">{title}</h2>
                            <button onClick={onClose} aria-label="Close drawer"
                                className="p-1.5 text-n-muted hover:text-n-text hover:bg-n-panel-alt rounded-lg transition-all min-w-[32px] min-h-[32px] flex items-center justify-center">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
                        {footer && (
                            <div className="px-6 py-4 border-t border-n-border flex-shrink-0">{footer}</div>
                        )}
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>,
        portalTarget
    );
}
