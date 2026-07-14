const LEGACY_AUTHENTICATED_CACHES = ['api-cache', 'image-cache'] as const;
const CURRENT_SW_PATH = '/sw-network-only-v4.js';

type CacheStore = Pick<CacheStorage, 'delete'>;
type WorkerIdentity = { scriptURL: string };
type WorkerRegistration = Pick<ServiceWorkerRegistration, 'unregister'> & {
    active?: WorkerIdentity | null;
    waiting?: WorkerIdentity | null;
    installing?: WorkerIdentity | null;
};
type WorkerContainer = { getRegistrations: () => Promise<readonly WorkerRegistration[]> };

const browserCacheStore = (): CacheStore | undefined =>
    typeof caches === 'undefined' ? undefined : caches;

const browserWorkerContainer = (): WorkerContainer | undefined =>
    typeof navigator === 'undefined' || !('serviceWorker' in navigator)
        ? undefined
        : navigator.serviceWorker;

/**
 * Remove API responses cached by pre-V7.6 service workers before React starts.
 * A worker is trusted only when every installed lifecycle candidate uses the
 * versioned NetworkOnly filename emitted by the current build. This positive
 * identity check remains safe across rollback/redeploy cycles where a browser
 * may reinstall the old `/sw.js` worker after a previous migration.
 */
export async function purgeLegacyApiCache(
    cacheStore: CacheStore | undefined = browserCacheStore(),
    workerContainer: WorkerContainer | undefined = browserWorkerContainer()
): Promise<boolean> {
    let cacheFailure: unknown;

    if (cacheStore) {
        try {
            await Promise.all(
                LEGACY_AUTHENTICATED_CACHES.map((cacheName) => cacheStore.delete(cacheName))
            );
        } catch (error) {
            cacheFailure = error;
        }
    }

    if (!workerContainer) {
        if (cacheFailure) throw cacheFailure;
        return false;
    }

    const registrations = await workerContainer.getRegistrations();

    if (cacheFailure) {
        const removedWorker = await unregisterWorkers(registrations, cacheFailure);
        // Reload once after removing the controller, then retry cache deletion
        // before rendering. With no worker left to remove, fail closed.
        if (removedWorker) return true;
        throw cacheFailure;
    }

    if (registrations.every(isCurrentRegistration)) return false;

    return unregisterWorkers(
        registrations,
        new Error('Legacy API service worker could not be removed')
    );
}

function isCurrentRegistration(registration: WorkerRegistration): boolean {
    const workers = [registration.active, registration.waiting, registration.installing]
        .filter((worker): worker is WorkerIdentity => Boolean(worker));
    return workers.length > 0 && workers.every(isCurrentWorker);
}

function isCurrentWorker(worker: WorkerIdentity): boolean {
    try {
        return new URL(worker.scriptURL, 'https://neryth.invalid').pathname === CURRENT_SW_PATH;
    } catch {
        return false;
    }
}

async function unregisterWorkers(
    registrations: readonly WorkerRegistration[],
    failure: unknown
): Promise<boolean> {
    const results = await Promise.all(registrations.map((registration) => registration.unregister()));
    if (results.some((unregistered) => !unregistered)) throw failure;
    return registrations.length > 0;
}
