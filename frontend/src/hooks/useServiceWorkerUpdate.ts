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

import { registerSW } from '../lib/pwaRegistration';

const DISMISSED_OFFLINE_READY_KEY = 'neryth-sw-offline-ready-dismissed';

export function useServiceWorkerUpdate() {
    const [needRefresh, setNeedRefresh] = useState(false);
    const [offlineReady, setOfflineReady] = useState(false);
    const updateSWRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
    useEffect(() => {
        let updateInterval: ReturnType<typeof setInterval> | undefined;
        const updateSW = registerSW({
            immediate: true,
            onRegisteredSW(swUrl: string, registration: ServiceWorkerRegistration | undefined) {
                console.log('[SW] Registered:', swUrl);

                // Check for updates every 60 minutes
                if (registration) {
                    updateInterval = setInterval(() => {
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
                console.log('[SW] New content available');
                setNeedRefresh(true);
            },
            onRegisterError(error: Error) {
                console.error('[SW] Registration error:', error);
            },
        });

        updateSWRef.current = updateSW;
        return () => {
            if (updateInterval) clearInterval(updateInterval);
            updateSWRef.current = null;
        };
    }, []);

    const updateServiceWorker = useCallback(async () => {
        if (updateSWRef.current) {
            await updateSWRef.current(true); // Reload page after update
        }
    }, []);

    const dismissUpdate = useCallback(() => {
        // Dismiss only the currently rendered notification. The generated SW
        // URL is stable between builds, so persisting it would also suppress
        // every future release that reuses the same registration URL.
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
