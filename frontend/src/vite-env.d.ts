/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

// PWA virtual module type declarations
declare module 'virtual:pwa-register' {
    export interface RegisterSWOptions {
        immediate?: boolean;
        onNeedRefresh?: () => void;
        onOfflineReady?: () => void;
        onRegistered?: (registration: ServiceWorkerRegistration | undefined) => void;
        onRegisteredSW?: (swUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
        onRegisterError?: (error: Error) => void;
    }
    export function registerSW(options?: RegisterSWOptions): (reloadPage?: boolean) => Promise<void>;
}

interface ImportMetaEnv {
    readonly VITE_API_URL: string;
    readonly VITE_SOCKET_URL?: string;
    readonly VITE_SENTRY_DSN?: string;
    readonly VITE_TURNSTILE_SITE_KEY?: string;
    readonly VITE_ENABLE_BRANDING?: string;
    readonly VITE_ENABLE_CUSTOM_DOMAINS?: string;
    /** Reserved documentation flag; the Electron adapter remains disabled. */
    readonly VITE_ENABLE_ELECTRON_OFFLINE?: string;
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
