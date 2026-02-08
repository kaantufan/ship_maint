// TypeScript declarations for Electron API exposed via preload.js

interface ElectronDBAPI {
    query: (sql: string, params?: any[]) => Promise<{ success: boolean; data?: any[]; error?: string }>;
    execute: (sql: string, params?: any[]) => Promise<{ success: boolean; data?: any; error?: string }>;
    getAll: (table: string, where?: Record<string, any>, options?: { orderBy?: string; limit?: number; offset?: number }) => Promise<{ success: boolean; data?: any[]; error?: string }>;
    getById: (table: string, id: string) => Promise<{ success: boolean; data?: any; error?: string }>;
    insert: (table: string, data: Record<string, any>) => Promise<{ success: boolean; data?: any; error?: string }>;
    update: (table: string, id: string, data: Record<string, any>) => Promise<{ success: boolean; data?: any; error?: string }>;
    delete: (table: string, id: string) => Promise<{ success: boolean; error?: string }>;
    count: (table: string, where?: Record<string, any>) => Promise<{ success: boolean; data?: number; error?: string }>;
}

interface ElectronSyncAPI {
    getMeta: (key: string) => Promise<{ success: boolean; data?: string | null; error?: string }>;
    setMeta: (key: string, value: string) => Promise<{ success: boolean; error?: string }>;
    addToQueue: (entityType: string, entityId: string, action: string, payload: any) => Promise<{ success: boolean; error?: string }>;
    getPending: () => Promise<{ success: boolean; data?: any[]; error?: string }>;
    markDone: (id: number) => Promise<{ success: boolean; error?: string }>;
    markFailed: (id: number) => Promise<{ success: boolean; error?: string }>;
    clearCompleted: () => Promise<{ success: boolean; error?: string }>;
    bulkImport: (table: string, rows: any[]) => Promise<{ success: boolean; error?: string }>;
    clearTable: (table: string) => Promise<{ success: boolean; error?: string }>;
}

interface ElectronAPI {
    db: ElectronDBAPI;
    sync: ElectronSyncAPI;
    getAppInfo: () => Promise<{ version: string; platform: string; isPackaged: boolean; userDataPath: string }>;
    isOnline: () => Promise<boolean>;
    generateId: () => Promise<string>;
    onNetworkStatusChanged: (callback: (isOnline: boolean) => void) => void;
    removeNetworkListener: () => void;
    platform: string;
    isElectron: boolean;
}

declare global {
    interface Window {
        electronAPI?: ElectronAPI;
    }
}

export {};
