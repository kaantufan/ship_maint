/// <reference types="vite/client" />

interface ImportMetaEnv {
    readonly VITE_API_URL: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}

interface ElectronDBAPI {
    getAll: (table: string, where?: Record<string, any>, options?: Record<string, any>) => Promise<{ data: any[] }>;
    getById: (table: string, id: string) => Promise<{ data: any }>;
    insert: (table: string, data: Record<string, any>) => Promise<{ data: any }>;
    update: (table: string, id: string, data: Record<string, any>) => Promise<{ data: any }>;
    delete: (table: string, id: string) => Promise<void>;
    query: (sql: string, params?: any[]) => Promise<{ data: any[] }>;
    count: (table: string, where?: Record<string, any>) => Promise<{ data: number }>;
}

interface ElectronSyncAPI {
    addToQueue: (entity: string, id: string, action: string, data: Record<string, any>) => Promise<void>;
}

interface ElectronAPI {
    isElectron: boolean;
    db: ElectronDBAPI;
    sync: ElectronSyncAPI;
    generateId: () => Promise<string>;
}

interface Window {
    electronAPI?: ElectronAPI;
}
