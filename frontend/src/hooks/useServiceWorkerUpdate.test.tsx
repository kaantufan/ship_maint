import { act, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pwa = vi.hoisted(() => ({
    registerSW: vi.fn(),
}));

vi.mock('../lib/pwaRegistration', () => ({
    registerSW: pwa.registerSW,
}));

import { useServiceWorkerUpdate } from './useServiceWorkerUpdate';

type RegistrationCallbacks = {
    onRegisteredSW: (swUrl: string, registration?: ServiceWorkerRegistration) => void;
    onOfflineReady: () => void;
};

describe('useServiceWorkerUpdate', () => {
    let callbacks: RegistrationCallbacks;

    beforeEach(() => {
        localStorage.clear();
        pwa.registerSW.mockReset().mockImplementation((options: RegistrationCallbacks) => {
            callbacks = options;
            return vi.fn();
        });
    });

    it('matches the auto-update production contract without unreachable prompt actions', () => {
        const { result } = renderHook(() => useServiceWorkerUpdate());
        expect(Object.keys(result.current).sort()).toStrictEqual(['dismissOfflineReady', 'offlineReady']);
        expect(pwa.registerSW.mock.calls[0][0]).not.toHaveProperty('onNeedRefresh');
        const viteConfig = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
        const promptSource = readFileSync(resolve(process.cwd(), 'src/components/UpdatePrompt.tsx'), 'utf8');
        expect(viteConfig).toMatch(/serwist\(\{/);
        expect(viteConfig).toMatch(/swDest:\s*'sw-network-only-v4\.js'/);
        expect(promptSource).not.toMatch(/needRefresh|updateServiceWorker|dismissUpdate/);
    });

    it('persists offline-ready acknowledgement only after explicit dismissal', () => {
        const { result } = renderHook(() => useServiceWorkerUpdate());

        expect(result.current.offlineReady).toBe(false);
        expect(localStorage.getItem('neryth-sw-offline-ready-dismissed')).toBeNull();

        act(() => callbacks.onOfflineReady());
        expect(result.current.offlineReady).toBe(true);
        expect(localStorage.getItem('neryth-sw-offline-ready-dismissed')).toBeNull();

        act(() => result.current.dismissOfflineReady());
        expect(result.current.offlineReady).toBe(false);
        expect(localStorage.getItem('neryth-sw-offline-ready-dismissed')).toBe('1');

        act(() => callbacks.onOfflineReady());
        expect(result.current.offlineReady).toBe(false);
    });

    it('cleans up the periodic registration update when the hook unmounts', () => {
        vi.useFakeTimers();
        const update = vi.fn();
        const { unmount } = renderHook(() => useServiceWorkerUpdate());

        callbacks.onRegisteredSW('/sw-network-only-v3.js', { update } as unknown as ServiceWorkerRegistration);
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(update).toHaveBeenCalledOnce();

        unmount();
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(update).toHaveBeenCalledOnce();
        vi.useRealTimers();
    });
});
