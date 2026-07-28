import { afterEach, describe, expect, it, vi } from 'vitest';

function setNavigatorOnline(isOnline: boolean) {
    Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        value: isOnline,
    });
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    setNavigatorOnline(true);
});

describe('networkStore subscription lifecycle', () => {
    it('registers listeners before reconciling the current navigator snapshot', async () => {
        setNavigatorOnline(true);
        const originalAddEventListener = window.addEventListener.bind(window);
        let transitionInjected = false;
        vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
            originalAddEventListener(type, listener, options);
            if (type === 'online' && !transitionInjected) {
                transitionInjected = true;
                setNavigatorOnline(false);
                window.dispatchEvent(new Event('offline'));
            }
        });
        const { useNetworkStore } = await import('./networkStore');

        const cleanup = useNetworkStore.getState().initialize();

        expect(transitionInjected).toBe(true);
        expect(useNetworkStore.getState().isOnline).toBe(false);
        expect(useNetworkStore.getState().onlineGeneration).toBe(0);
        cleanup();
    });

    it('shares named listeners across leases and detaches them after the final cleanup', async () => {
        setNavigatorOnline(true);
        const added = new Map<string, EventListenerOrEventListenerObject>();
        const removed = new Map<string, EventListenerOrEventListenerObject>();
        const originalAddEventListener = window.addEventListener.bind(window);
        const originalRemoveEventListener = window.removeEventListener.bind(window);
        vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
            if (type === 'online' || type === 'offline') added.set(type, listener);
            originalAddEventListener(type, listener, options);
        });
        vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
            if (type === 'online' || type === 'offline') removed.set(type, listener);
            originalRemoveEventListener(type, listener, options);
        });
        const { useNetworkStore } = await import('./networkStore');

        const releaseFirst = useNetworkStore.getState().initialize();
        const releaseSecond = useNetworkStore.getState().initialize();

        expect(added.size).toBe(2);
        expect((added.get('online') as EventListener).name).toBe('handleOnline');
        expect((added.get('offline') as EventListener).name).toBe('handleOffline');
        setNavigatorOnline(false);
        window.dispatchEvent(new Event('offline'));
        expect(useNetworkStore.getState().isOnline).toBe(false);

        releaseFirst();
        setNavigatorOnline(true);
        window.dispatchEvent(new Event('online'));
        expect(useNetworkStore.getState().isOnline).toBe(true);
        expect(useNetworkStore.getState().onlineGeneration).toBe(1);
        expect(removed.size).toBe(0);

        releaseSecond();
        expect(removed.get('online')).toBe(added.get('online'));
        expect(removed.get('offline')).toBe(added.get('offline'));
        useNetworkStore.getState().setOnline(false);
        window.dispatchEvent(new Event('online'));
        expect(useNetworkStore.getState().isOnline).toBe(false);

        releaseSecond();
        expect(window.removeEventListener).toHaveBeenCalledTimes(2);
    });

    it('increments the online generation only for an offline-to-online transition', async () => {
        setNavigatorOnline(true);
        const { useNetworkStore } = await import('./networkStore');
        const cleanup = useNetworkStore.getState().initialize();
        const initialGeneration = useNetworkStore.getState().onlineGeneration;

        useNetworkStore.getState().setOnline(true);
        window.dispatchEvent(new Event('online'));
        expect(useNetworkStore.getState().onlineGeneration).toBe(initialGeneration);

        useNetworkStore.getState().setOnline(false);
        expect(useNetworkStore.getState().onlineGeneration).toBe(initialGeneration);
        useNetworkStore.getState().setOnline(true);
        expect(useNetworkStore.getState().onlineGeneration).toBe(initialGeneration + 1);

        useNetworkStore.getState().setOnline(true);
        expect(useNetworkStore.getState().onlineGeneration).toBe(initialGeneration + 1);
        cleanup();
    });
});
