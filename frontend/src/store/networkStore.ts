import { create } from 'zustand';

interface NetworkState {
    isOnline: boolean;
    setOnline: (online: boolean) => void;
    initialize: () => () => void;
}

let networkLeaseCount = 0;

function handleOnline() {
    useNetworkStore.setState({ isOnline: true });
}

function handleOffline() {
    useNetworkStore.setState({ isOnline: false });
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
    useNetworkStore.setState({ isOnline: navigator.onLine });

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

    setOnline: (online) => set({ isOnline: online }),
    initialize: initializeNetworkSubscription,
}));
