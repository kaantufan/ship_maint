import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useNetworkStatus } from './useNetworkStatus';

function setOnline(value: boolean) {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value });
    act(() => { window.dispatchEvent(new Event(value ? 'online' : 'offline')); });
}

describe('useNetworkStatus', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    });
    afterEach(() => vi.useRealTimers());

    it('reports "reconnected" after an outage and clears it after 4 seconds', () => {
        const { result } = renderHook(() => useNetworkStatus());
        expect(result.current.wasOffline).toBe(false);

        setOnline(false);
        expect(result.current.isOnline).toBe(false);

        setOnline(true);
        expect(result.current.wasOffline).toBe(true);

        act(() => { vi.advanceTimersByTime(3999); });
        expect(result.current.wasOffline).toBe(true);
        act(() => { vi.advanceTimersByTime(1); });
        expect(result.current.wasOffline).toBe(false);
        expect(result.current.isOnline).toBe(true);
    });

    it('does not clear the banner early when connectivity flaps and restarts the 4 second window', () => {
        const { result } = renderHook(() => useNetworkStatus());
        setOnline(false);
        setOnline(true);
        act(() => { vi.advanceTimersByTime(3000); });
        setOnline(false);
        setOnline(true);
        act(() => { vi.advanceTimersByTime(3000); });
        expect(result.current.wasOffline).toBe(true);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(result.current.wasOffline).toBe(false);
    });
});
