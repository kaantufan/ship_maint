/// <reference lib="webworker" />

import type { PrecacheEntry, SerwistGlobalConfig } from 'serwist';

import { createNerythServiceWorker } from './src/pwa/serviceWorker';

declare global {
    interface WorkerGlobalScope extends SerwistGlobalConfig {
        __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
    }
}

declare const self: ServiceWorkerGlobalScope;

createNerythServiceWorker(self.__SW_MANIFEST).addEventListeners();
