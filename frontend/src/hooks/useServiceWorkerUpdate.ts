/**
 * useServiceWorkerUpdate — Reports when the auto-updating service worker has
 * finished preparing the application for offline use.
 *
 * Uses the browser service-worker API through a small tested registration seam.
 *
 * The worker claims clients immediately, so update-available prompts are not
 * part of the production contract.
 */
import { useState, useEffect, useCallback } from 'react';

import { registerSW } from '../lib/pwaRegistration';

const DISMISSED_OFFLINE_READY_KEY = 'neryth-sw-offline-ready-dismissed';

export function useServiceWorkerUpdate() {
    const [offlineReady, setOfflineReady] = useState(false);
    useEffect(() => {
        let updateInterval: ReturnType<typeof setInterval> | undefined;
        const disposeRegistration = registerSW({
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
            onRegisterError(error: Error) {
                console.error('[SW] Registration error:', error);
            },
        });

        return () => {
            disposeRegistration();
            if (updateInterval) clearInterval(updateInterval);
        };
    }, []);

    const dismissOfflineReady = useCallback(() => {
        // Persist offline-ready acknowledgement (one-time per browser)
        try { localStorage.setItem(DISMISSED_OFFLINE_READY_KEY, '1'); } catch { /* ignore */ }
        setOfflineReady(false);
    }, []);

    return {
        offlineReady,
        dismissOfflineReady,
    };
}
