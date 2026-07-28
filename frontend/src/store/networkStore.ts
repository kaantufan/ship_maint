import { create } from 'zustand';

interface NetworkState {
    isOnline: boolean;
    /**
     * Monotonic connectivity identity. It advances only after a confirmed
     * offline -> online transition so authorization queries can require a new
     * server decision instead of trusting a still-fresh pre-disconnect cache.
     */
    onlineGeneration: number;
    setOnline: (online: boolean) => void;
    initialize: () => () => void;
}

let networkLeaseCount = 0;

function applyOnlineState(isOnline: boolean) {
    useNetworkStore.setState((state) => {
        if (state.isOnline === isOnline) return state;
        return {
            isOnline,
            onlineGeneration: isOnline
                ? state.onlineGeneration + 1
                : state.onlineGeneration,
        };
    });
}

function handleOnline() {
    applyOnlineState(true);
}

function handleOffline() {
    applyOnlineState(false);
}

function initializeNetworkSubscription(): () => void {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return () => undefined;

    if (networkLeaseCount === 0) {
        window.addEventListener('online', handleOnline);
        try {
            window.addEventListener('offline', handleOffline);
        } catch (error) {
            window.removeEventListener('online', handleOnline);
            throw error;
        }
    }
    networkLeaseCount += 1;

    // Register both listeners before reconciling the current snapshot. If the
    // browser changes state between listener registration calls, this read
    // closes the gap; later events are handled by the named listeners.
    applyOnlineState(navigator.onLine);

    let released = false;
    return () => {
        if (released) return;
        released = true;
        networkLeaseCount -= 1;
        if (networkLeaseCount === 0) {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        }
    };
}

export const useNetworkStore = create<NetworkState>((set) => ({
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    onlineGeneration: 0,

    setOnline: (online) => {
        set((state) => {
            if (state.isOnline === online) return state;
            return {
                isOnline: online,
                onlineGeneration: online
                    ? state.onlineGeneration + 1
                    : state.onlineGeneration,
            };
        });
    },
    initialize: initializeNetworkSubscription,
}));
