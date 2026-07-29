import { describe, expect, it, vi } from 'vitest';

import { registerProductionServiceWorker } from './pwaRegistration';

describe('production service worker registration', () => {
    it('registers the versioned worker and reports first-install offline readiness', async () => {
        let stateChange: (() => void) | undefined;
        const installing = {
            state: 'installing',
            addEventListener: vi.fn((_event: string, listener: () => void) => {
                stateChange = listener;
            }),
        };
        const registration = { installing };
        const serviceWorker = {
            controller: null,
            register: vi.fn().mockResolvedValue(registration),
        };
        const onRegisteredSW = vi.fn();
        const onOfflineReady = vi.fn();

        await registerProductionServiceWorker(
            serviceWorker as unknown as ServiceWorkerContainer,
            { onRegisteredSW, onOfflineReady },
        );

        expect(serviceWorker.register).toHaveBeenCalledWith(
            '/sw-network-only-v4.js',
            { scope: '/', updateViaCache: 'none' },
        );
        expect(onRegisteredSW).toHaveBeenCalledWith(
            '/sw-network-only-v4.js',
            registration,
        );

        installing.state = 'installed';
        stateChange?.();
        expect(onOfflineReady).toHaveBeenCalledOnce();
    });

    it('normalizes non-Error registration failures for the error callback', async () => {
        const serviceWorker = {
            register: vi.fn().mockRejectedValue('registration failed'),
        };
        const onRegisterError = vi.fn();

        await registerProductionServiceWorker(
            serviceWorker as unknown as ServiceWorkerContainer,
            { onRegisterError },
        );

        expect(onRegisterError).toHaveBeenCalledWith(
            new Error('registration failed'),
        );
    });
});
