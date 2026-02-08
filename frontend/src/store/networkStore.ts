import { create } from 'zustand';
import { syncEngine, SyncState } from '../services/syncEngine';

interface NetworkState {
    isOnline: boolean;
    isElectron: boolean;
    syncState: SyncState;
    syncMessage: string;
    pendingSyncCount: number;
    setOnline: (online: boolean) => void;
    setSyncState: (state: SyncState, message?: string) => void;
    setPendingSyncCount: (count: number) => void;
    initialize: () => Promise<void>;
    triggerSync: () => Promise<void>;
}

export const useNetworkStore = create<NetworkState>((set, get) => ({
    isOnline: true,
    isElectron: !!window.electronAPI?.isElectron,
    syncState: 'idle',
    syncMessage: '',
    pendingSyncCount: 0,

    setOnline: (online) => set({ isOnline: online }),

    setSyncState: (state, message) => set({ syncState: state, syncMessage: message || '' }),

    setPendingSyncCount: (count) => set({ pendingSyncCount: count }),

    initialize: async () => {
        const isElectron = !!window.electronAPI?.isElectron;
        set({ isElectron });

        if (isElectron) {
            // Check initial network status
            const online = await window.electronAPI!.isOnline();
            set({ isOnline: online });

            // Listen for network changes
            window.electronAPI!.onNetworkStatusChanged((isOnline) => {
                set({ isOnline });
            });

            // Subscribe to sync engine state changes
            syncEngine.subscribe((state, message) => {
                set({ syncState: state, syncMessage: message || '' });
            });

            // Initialize sync engine
            await syncEngine.initialize();

            // Update pending count
            const count = await syncEngine.getPendingCount();
            set({ pendingSyncCount: count });
        } else {
            // Browser mode: use navigator.onLine
            set({ isOnline: navigator.onLine });

            window.addEventListener('online', () => set({ isOnline: true }));
            window.addEventListener('offline', () => set({ isOnline: false }));
        }
    },

    triggerSync: async () => {
        if (get().isElectron && get().isOnline) {
            await syncEngine.fullSync();
            const count = await syncEngine.getPendingCount();
            set({ pendingSyncCount: count });
        }
    }
}));
