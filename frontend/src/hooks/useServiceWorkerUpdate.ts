/**
 * useServiceWorkerUpdate — Detects when a new service worker is available
 * and provides a way to update the app.
 *
 * Uses vite-plugin-pwa's registerSW utility for robust update handling.
 *
 * Usage:
 *   const { needRefresh, updateServiceWorker } = useServiceWorkerUpdate();
 *   if (needRefresh) <button onClick={updateServiceWorker}>Update</button>
 */
import { useState, useEffect, useCallback, useRef } from 'react';

// vite-plugin-pwa generates this virtual module
// @ts-ignore
import { registerSW } from 'virtual:pwa-register';

// S0-T8: localStorage key for version-aware dismiss state.
// Bound to the current SW URL (which contains the build hash) — so dismissing
// hides this exact version, but a NEW build will re-trigger the prompt.
const DISMISSED_SW_VERSION_KEY = 'neryth-sw-dismissed-version';
const DISMISSED_OFFLINE_READY_KEY = 'neryth-sw-offline-ready-dismissed';

export function useServiceWorkerUpdate() {
    const [needRefresh, setNeedRefresh] = useState(false);
    const [offlineReady, setOfflineReady] = useState(false);
    const updateSWRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
    // Track current SW URL so dismiss can persist the decision per-version
    const swUrlRef = useRef<string>('');

    useEffect(() => {
        const updateSW = registerSW({
            immediate: true,
            onRegisteredSW(swUrl: string, registration: ServiceWorkerRegistration | undefined) {
                swUrlRef.current = swUrl;
                console.log('[SW] Registered:', swUrl);

                // Check for updates every 60 minutes
                if (registration) {
                    setInterval(() => {
                        registration.update();
                    }, 60 * 60 * 1000);
                }
            },
            onOfflineReady() {
                // Skip if user has previously dismissed the offline-ready toast
                if (localStorage.getItem(DISMISSED_OFFLINE_READY_KEY) === '1') {
                    console.log('[SW] Offline ready (previously acknowledged, skipping toast)');
                    return;
                }
                console.log('[SW] Offline ready');
                setOfflineReady(true);
            },
            onNeedRefresh() {
                // S0-T8: Suppress if user has dismissed this exact SW version before.
                // A new build → new SW URL → suppression no longer matches → toast shows again.
                const dismissedVersion = localStorage.getItem(DISMISSED_SW_VERSION_KEY);
                if (dismissedVersion && swUrlRef.current && dismissedVersion === swUrlRef.current) {
                    console.log('[SW] Update available but dismissed for this version');
                    return;
                }
                console.log('[SW] New content available');
                setNeedRefresh(true);
            },
            onRegisterError(error: Error) {
                console.error('[SW] Registration error:', error);
            },
        });

        updateSWRef.current = updateSW;
    }, []);

    const updateServiceWorker = useCallback(async () => {
        // Clear dismiss flag — user is actively updating; future versions' prompts should show fresh
        try { localStorage.removeItem(DISMISSED_SW_VERSION_KEY); } catch { /* ignore quota errors */ }
        if (updateSWRef.current) {
            await updateSWRef.current(true); // Reload page after update
        }
    }, []);

    const dismissUpdate = useCallback(() => {
        // Persist the dismiss decision tied to the current SW version
        try {
            if (swUrlRef.current) {
                localStorage.setItem(DISMISSED_SW_VERSION_KEY, swUrlRef.current);
            }
        } catch { /* ignore quota errors */ }
        setNeedRefresh(false);
    }, []);

    const dismissOfflineReady = useCallback(() => {
        // Persist offline-ready acknowledgement (one-time per browser)
        try { localStorage.setItem(DISMISSED_OFFLINE_READY_KEY, '1'); } catch { /* ignore */ }
        setOfflineReady(false);
    }, []);

    return {
        needRefresh,
        offlineReady,
        updateServiceWorker,
        dismissUpdate,
        dismissOfflineReady,
    };
}
