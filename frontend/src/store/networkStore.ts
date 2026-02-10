import { create } from 'zustand';

interface NetworkState {
    isOnline: boolean;
    setOnline: (online: boolean) => void;
    initialize: () => void;
}

export const useNetworkStore = create<NetworkState>((set) => ({
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,

    setOnline: (online) => set({ isOnline: online }),

    initialize: () => {
        set({ isOnline: navigator.onLine });
        window.addEventListener('online', () => set({ isOnline: true }));
        window.addEventListener('offline', () => set({ isOnline: false }));
    }
}));
