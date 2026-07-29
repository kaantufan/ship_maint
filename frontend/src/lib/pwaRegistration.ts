const SERVICE_WORKER_URL = '/sw-network-only-v4.js';

export interface RegisterSWOptions {
    immediate?: boolean;
    onOfflineReady?: () => void;
    onRegistered?: (registration: ServiceWorkerRegistration | undefined) => void;
    onRegisteredSW?: (
        swUrl: string,
        registration: ServiceWorkerRegistration | undefined,
    ) => void;
    onRegisterError?: (error: Error) => void;
}

const asError = (error: unknown): Error => (
    error instanceof Error ? error : new Error(String(error))
);

export async function registerProductionServiceWorker(
    serviceWorker: ServiceWorkerContainer,
    options: RegisterSWOptions = {},
): Promise<ServiceWorkerRegistration | undefined> {
    try {
        const registration = await serviceWorker.register(SERVICE_WORKER_URL, {
            scope: '/',
            updateViaCache: 'none',
        });
        options.onRegistered?.(registration);
        options.onRegisteredSW?.(SERVICE_WORKER_URL, registration);

        const installing = registration.installing;
        if (installing) {
            const notifyFirstInstall = () => {
                if (installing.state === 'installed' && !serviceWorker.controller) {
                    options.onOfflineReady?.();
                }
            };
            installing.addEventListener('statechange', notifyFirstInstall);
            notifyFirstInstall();
        }

        return registration;
    } catch (error: unknown) {
        options.onRegisterError?.(asError(error));
        return undefined;
    }
}

export function registerSW(options: RegisterSWOptions = {}): () => void {
    if (
        !import.meta.env.PROD
        || typeof navigator === 'undefined'
        || !('serviceWorker' in navigator)
    ) {
        return () => undefined;
    }

    let disposed = false;
    const guardedOptions: RegisterSWOptions = {
        ...options,
        onOfflineReady: () => {
            if (!disposed) options.onOfflineReady?.();
        },
        onRegistered: (registration) => {
            if (!disposed) options.onRegistered?.(registration);
        },
        onRegisteredSW: (swUrl, registration) => {
            if (!disposed) options.onRegisteredSW?.(swUrl, registration);
        },
        onRegisterError: (error) => {
            if (!disposed) options.onRegisterError?.(error);
        },
    };
    const startRegistration = () => {
        if (!disposed) {
            void registerProductionServiceWorker(navigator.serviceWorker, guardedOptions);
        }
    };

    if (options.immediate || document.readyState === 'complete') {
        startRegistration();
    } else {
        window.addEventListener('load', startRegistration, { once: true });
    }

    return () => {
        disposed = true;
        window.removeEventListener('load', startRegistration);
    };
}
