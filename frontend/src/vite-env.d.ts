/// <reference types="vite/client" />

interface ElectronAPI {
    db: {
        query: (sql: string, params?: unknown[]) => Promise<unknown[]>;
        execute: (sql: string, params?: unknown[]) => Promise<{ changes: number }>;
    };
    getAppInfo: () => Promise<{
        version: string;
        platform: string;
        isPackaged: boolean;
    }>;
    platform: string;
    isElectron: boolean;
}

declare global {
    interface Window {
        electronAPI?: ElectronAPI;
    }
}

interface ImportMetaEnv {
    readonly VITE_API_URL: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
