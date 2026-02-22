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

export function useServiceWorkerUpdate() {
    const [needRefresh, setNeedRefresh] = useState(false);
    const [offlineReady, setOfflineReady] = useState(false);
    const updateSWRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

    useEffect(() => {
        const updateSW = registerSW({
            immediate: true,
            onRegisteredSW(swUrl: string, registration: ServiceWorkerRegistration | undefined) {
                console.log('[SW] Registered:', swUrl);

                // Check for updates every 60 minutes
                if (registration) {
                    setInterval(() => {
                        registration.update();
                    }, 60 * 60 * 1000);
                }
            },
            onOfflineReady() {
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
    }, []);

    const updateServiceWorker = useCallback(async () => {
        if (updateSWRef.current) {
            await updateSWRef.current(true); // Reload page after update
        }
    }, []);

    const dismissUpdate = useCallback(() => {
        setNeedRefresh(false);
    }, []);

    const dismissOfflineReady = useCallback(() => {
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
