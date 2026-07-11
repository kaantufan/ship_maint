import { useCallback, useEffect, useRef, useState } from 'react';

type NavigationAction = () => void;

/**
 * Protects long-form work from explicit in-app exits and browser unloads.
 * Callers keep router ownership by passing the intended navigation callback.
 */
export function useUnsavedChangesGuard(isDirty: boolean) {
    const [isConfirmOpen, setIsConfirmOpen] = useState(false);
    const pendingActionRef = useRef<NavigationAction | null>(null);
    const bypassRef = useRef(false);

    useEffect(() => {
        if (!isDirty) bypassRef.current = false;
    }, [isDirty]);

    useEffect(() => {
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            if (!isDirty || bypassRef.current) return;
            event.preventDefault();
            event.returnValue = '';
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [isDirty]);

    const requestNavigation = useCallback((action: NavigationAction) => {
        if (!isDirty || bypassRef.current) {
            action();
            return;
        }
        pendingActionRef.current = action;
        setIsConfirmOpen(true);
    }, [isDirty]);

    const cancelDiscard = useCallback(() => {
        pendingActionRef.current = null;
        setIsConfirmOpen(false);
    }, []);

    const confirmDiscard = useCallback(() => {
        const action = pendingActionRef.current;
        pendingActionRef.current = null;
        bypassRef.current = true;
        setIsConfirmOpen(false);
        action?.();
    }, []);

    const markSaved = useCallback(() => {
        bypassRef.current = true;
        pendingActionRef.current = null;
        setIsConfirmOpen(false);
    }, []);

    return {
        isConfirmOpen,
        requestNavigation,
        cancelDiscard,
        confirmDiscard,
        markSaved,
    };
}
