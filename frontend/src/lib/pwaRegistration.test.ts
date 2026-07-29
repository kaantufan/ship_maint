import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerProductionServiceWorker, registerSW } from './pwaRegistration';

describe('production service worker registration', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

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

    it('registers immediately in production and stops callbacks after disposal', async () => {
        vi.stubEnv('PROD', true);
        const registration = { installing: null };
        const serviceWorker = {
            register: vi.fn().mockResolvedValue(registration),
        };
        vi.stubGlobal('navigator', { serviceWorker });
        const onRegisteredSW = vi.fn();

        const dispose = registerSW({ immediate: true, onRegisteredSW });

        await vi.waitFor(() => {
            expect(onRegisteredSW).toHaveBeenCalledWith(
                '/sw-network-only-v4.js',
                registration,
            );
        });
        dispose();

        expect(serviceWorker.register).toHaveBeenCalledOnce();
    });

    it('defers registration until load and cancels the listener on disposal', () => {
        vi.stubEnv('PROD', true);
        const serviceWorker = { register: vi.fn() };
        const addEventListener = vi.fn();
        const removeEventListener = vi.fn();
        vi.stubGlobal('navigator', { serviceWorker });
        vi.stubGlobal('document', { readyState: 'loading' });
        vi.stubGlobal('window', { addEventListener, removeEventListener });

        const dispose = registerSW();
        const loadListener = addEventListener.mock.calls[0][1] as () => void;
        dispose();
        loadListener();

        expect(addEventListener).toHaveBeenCalledWith(
            'load',
            loadListener,
            { once: true },
        );
        expect(removeEventListener).toHaveBeenCalledWith('load', loadListener);
        expect(serviceWorker.register).not.toHaveBeenCalled();
    });

    it('is a no-op outside production', () => {
        vi.stubEnv('PROD', false);
        const removeEventListener = vi.spyOn(window, 'removeEventListener');

        const dispose = registerSW({ immediate: true });
        dispose();

        expect(removeEventListener).not.toHaveBeenCalled();
    });
});
