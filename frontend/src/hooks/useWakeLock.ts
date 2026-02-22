/**
 * useWakeLock — Screen Wake Lock API hook.
 * Prevents the device screen from dimming/sleeping during critical operations
 * like filling maintenance checklists, conducting inspections, or reading manuals.
 *
 * Usage:
 *   const { isLocked, request, release, isSupported } = useWakeLock();
 *   // Auto-acquire on mount:
 *   const { isLocked } = useWakeLock({ autoAcquire: true });
 */
import { useState, useEffect, useCallback, useRef } from 'react';

interface UseWakeLockOptions {
    /** Automatically acquire wake lock when component mounts */
    autoAcquire?: boolean;
    /** Release when the document is hidden (re-acquire on return) */
    reacquireOnVisibility?: boolean;
}

export function useWakeLock(options: UseWakeLockOptions = {}) {
    const { autoAcquire = false, reacquireOnVisibility = true } = options;
    const [isLocked, setIsLocked] = useState(false);
    const wakeLockRef = useRef<WakeLockSentinel | null>(null);
    const isSupported = 'wakeLock' in navigator;

    const request = useCallback(async (): Promise<boolean> => {
        if (!isSupported) return false;
        try {
            // Release existing lock first
            if (wakeLockRef.current) {
                await wakeLockRef.current.release();
            }

            const sentinel = await navigator.wakeLock.request('screen');
            wakeLockRef.current = sentinel;
            setIsLocked(true);

            sentinel.addEventListener('release', () => {
                wakeLockRef.current = null;
                setIsLocked(false);
            });

            return true;
        } catch (err) {
            console.warn('[WakeLock] Failed to acquire:', err);
            setIsLocked(false);
            return false;
        }
    }, [isSupported]);

    const release = useCallback(async (): Promise<void> => {
        if (wakeLockRef.current) {
            try {
                await wakeLockRef.current.release();
            } catch {
                // Already released
            }
            wakeLockRef.current = null;
            setIsLocked(false);
        }
    }, []);

    // Auto-acquire on mount
    useEffect(() => {
        if (autoAcquire && isSupported) {
            request();
        }
        return () => {
            release();
        };
    }, [autoAcquire, isSupported, request, release]);

    // Re-acquire on visibility change (browser releases wake lock when tab hidden)
    useEffect(() => {
        if (!reacquireOnVisibility || !isSupported) return;

        const handleVisibility = () => {
            if (document.visibilityState === 'visible' && !wakeLockRef.current && isLocked) {
                request();
            }
        };

        document.addEventListener('visibilitychange', handleVisibility);
        return () => document.removeEventListener('visibilitychange', handleVisibility);
    }, [reacquireOnVisibility, isSupported, isLocked, request]);

    return {
        isLocked,
        isSupported,
        request,
        release,
    };
}
