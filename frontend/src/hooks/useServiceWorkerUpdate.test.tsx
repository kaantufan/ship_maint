import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pwa = vi.hoisted(() => ({
    registerSW: vi.fn(),
    updateSW: vi.fn(),
}));

vi.mock('../lib/pwaRegistration', () => ({
    registerSW: pwa.registerSW,
}));

import { useServiceWorkerUpdate } from './useServiceWorkerUpdate';

type RegistrationCallbacks = {
    onNeedRefresh: () => void;
    onRegisteredSW: (swUrl: string, registration?: ServiceWorkerRegistration) => void;
};

describe('useServiceWorkerUpdate', () => {
    let callbacks: RegistrationCallbacks;

    beforeEach(() => {
        localStorage.clear();
        pwa.updateSW.mockReset().mockResolvedValue(undefined);
        pwa.registerSW.mockReset().mockImplementation((options: RegistrationCallbacks) => {
            callbacks = options;
            return pwa.updateSW;
        });
    });

    it('does not let a dismissed fixed worker URL suppress a future release', () => {
        localStorage.setItem('neryth-sw-dismissed-version', '/sw-network-only-v1.js');
        const { result } = renderHook(() => useServiceWorkerUpdate());

        act(() => callbacks.onNeedRefresh());
        expect(result.current.needRefresh).toBe(true);

        act(() => result.current.dismissUpdate());
        expect(result.current.needRefresh).toBe(false);

        act(() => callbacks.onNeedRefresh());
        expect(result.current.needRefresh).toBe(true);
        expect(localStorage.getItem('neryth-sw-dismissed-version')).toBe('/sw-network-only-v1.js');
    });

    it('activates the waiting worker and reloads when update is accepted', async () => {
        const { result } = renderHook(() => useServiceWorkerUpdate());

        await act(async () => result.current.updateServiceWorker());

        expect(pwa.updateSW).toHaveBeenCalledWith(true);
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
