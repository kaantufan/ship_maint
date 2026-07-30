import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNetworkStatus } from './useNetworkStatus';

type ChangeListener = () => void;

function setOnline(value: boolean) {
    Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value,
    });
}

function installConnection(effectiveType = '4g') {
    const listeners = new Set<ChangeListener>();
    const connection = {
        effectiveType,
        downlink: 12,
        rtt: 40,
        saveData: false,
        addEventListener: vi.fn((_type: string, listener: ChangeListener) => listeners.add(listener)),
        removeEventListener: vi.fn((_type: string, listener: ChangeListener) => listeners.delete(listener)),
    };
    Object.defineProperty(navigator, 'connection', {
        configurable: true,
        value: connection,
    });
    return {
        connection,
        setEffectiveType(value: string) {
            connection.effectiveType = value;
            listeners.forEach((listener) => listener());
        },
    };
}

describe('useNetworkStatus', () => {
    beforeEach(() => {
        setOnline(true);
        delete (navigator as unknown as { connection?: unknown }).connection;
    });

    afterEach(() => {
        delete (navigator as unknown as { connection?: unknown }).connection;
        setOnline(true);
        vi.restoreAllMocks();
    });

    it('initializes from navigator and tracks an offline-to-online recovery', () => {
        let currentTime = 100;
        const now = vi.spyOn(Date, 'now').mockImplementation(() => currentTime);
        const network = installConnection('4g');
        const { result } = renderHook(() => useNetworkStatus());

        expect(result.current).toEqual({
            isOnline: true,
            quality: 'excellent',
            connectionInfo: {
                effectiveType: '4g',
                downlink: 12,
                rtt: 40,
                saveData: false,
            },
            wasOffline: false,
            lastChanged: 100,
        });

        currentTime = 200;
        setOnline(false);
        act(() => window.dispatchEvent(new Event('offline')));
        expect(result.current).toMatchObject({
            isOnline: false,
            quality: 'offline',
            wasOffline: false,
            lastChanged: 200,
        });

        currentTime = 300;
        setOnline(true);
        act(() => window.dispatchEvent(new Event('online')));
        expect(result.current).toMatchObject({
            isOnline: true,
            quality: 'excellent',
            wasOffline: true,
            lastChanged: 300,
        });
        expect(now).toHaveBeenCalled();
        expect(network.connection.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    });

    it('updates quality on Network Information changes and cleans all listeners', () => {
        const network = installConnection('3g');
        const removeWindow = vi.spyOn(window, 'removeEventListener');
        const { result, unmount } = renderHook(() => useNetworkStatus());

        expect(result.current.quality).toBe('good');
        act(() => network.setEffectiveType('slow-2g'));
        expect(result.current.quality).toBe('poor');

        unmount();
        expect(removeWindow).toHaveBeenCalledWith('online', expect.any(Function));
        expect(removeWindow).toHaveBeenCalledWith('offline', expect.any(Function));
        expect(network.connection.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    });

    it('works without the optional Network Information API', () => {
        const { result, unmount } = renderHook(() => useNetworkStatus());

        expect(result.current.quality).toBe('good');
        expect(result.current.connectionInfo).toBeNull();
        expect(() => unmount()).not.toThrow();
    });
});
