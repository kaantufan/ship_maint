/**
 * Storage helpers for data that belongs to one authenticated principal.
 *
 * A principal is the tuple (companyId, userId).  We intentionally refuse to
 * read or write a value without both identifiers: an ownerless fallback can
 * survive logout and become visible to a different tenant or user.
 */

export interface StoragePrincipal {
    companyId: string;
    userId: string;
}

export type PrincipalStorageArea = 'local' | 'session';

export const PRINCIPAL_STORAGE_PREFIX = 'neryth:principal:v1';
const LEGACY_STORAGE_CLEANUP_VERSION = 'neryth:legacy-storage-cleanup:v1';

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

export function toStoragePrincipal(value: {
    companyId?: string | null;
    id?: string | null;
    userId?: string | null;
} | null | undefined): StoragePrincipal | null {
    if (!value || !isNonEmptyString(value.companyId)) return null;
    const userId = value.userId ?? value.id;
    if (!isNonEmptyString(userId)) return null;
    return {
        companyId: value.companyId,
        userId,
    };
}

/** Return the exact storage key used for a namespace and principal. */
export function principalStorageKey(
    namespace: string,
    principal: StoragePrincipal | null | undefined,
): string | null {
    if (!isNonEmptyString(namespace) || !principal
        || !isNonEmptyString(principal.companyId)
        || !isNonEmptyString(principal.userId)) {
        return null;
    }

    return [
        PRINCIPAL_STORAGE_PREFIX,
        encodeURIComponent(namespace),
        encodeURIComponent(principal.companyId),
        encodeURIComponent(principal.userId),
    ].join(':');
}

/** Whether a durable key is explicitly bound to a (company, user) tuple. */
export function isPrincipalStorageKey(key: string): boolean {
    if (typeof key !== 'string') return false;

    const prefix = `${PRINCIPAL_STORAGE_PREFIX}:`;
    if (!key.startsWith(prefix)) return false;

    const segments = key.slice(prefix.length).split(':');
    if (segments.length !== 3 || segments.some((segment) => segment.length === 0)) return false;

    // A durable key is valid only when every segment is the canonical output
    // of encodeURIComponent. This rejects malformed/ownerless keys such as a
    // bare prefix, missing user, extra segments, and invalid percent escapes.
    try {
        return segments.every((segment) => {
            const decoded = decodeURIComponent(segment);
            if (decoded.trim().length === 0) return false;
            // Namespace/company/user values are emitted by principalStorageKey;
            // reject alternate spellings that would not round-trip exactly.
            if (encodeURIComponent(decoded) !== segment) return false;
            return true;
        });
    } catch {
        return false;
    }
}

/**
 * Remove pre-CP4 unscoped preferences once, without copying their values into
 * the new principal namespace.  The version marker makes the cleanup
 * idempotent and keeps later releases free to add another migration version.
 */
export function cleanupLegacyUnscopedStorage(): void {
    let storage: Storage;
    try {
        storage = window.localStorage;
        if (storage.getItem(LEGACY_STORAGE_CLEANUP_VERSION) === '1') return;
        for (const key of ['preferredFacility', 'preferred-facility', 'facilityId']) {
            storage.removeItem(key);
        }
        storage.setItem(LEGACY_STORAGE_CLEANUP_VERSION, '1');
    } catch {
        // Storage is optional. A denied/ephemeral store cannot become an
        // ownerless read because all new reads still require a principal key.
    }
}

function getStorage(area: PrincipalStorageArea): Storage | null {
    try {
        return area === 'session' ? window.sessionStorage : window.localStorage;
    } catch {
        return null;
    }
}

export function readPrincipalValue<T>(
    namespace: string,
    principal: StoragePrincipal | null | undefined,
    area: PrincipalStorageArea = 'local',
): T | null {
    const key = principalStorageKey(namespace, principal);
    const storage = getStorage(area);
    if (!key || !storage) return null;

    try {
        const raw = storage.getItem(key);
        if (raw === null) return null;
        return JSON.parse(raw) as T;
    } catch {
        // Corrupted state is not an authorization input. Remove only the
        // principal-scoped value and fall back to a clean default.
        try {
            storage.removeItem(key);
        } catch {
            // Storage can be denied in private browsing; the clean default is
            // still safe even when removal is unavailable.
        }
        return null;
    }
}

export function writePrincipalValue<T>(
    namespace: string,
    principal: StoragePrincipal | null | undefined,
    value: T,
    area: PrincipalStorageArea = 'local',
): boolean {
    const key = principalStorageKey(namespace, principal);
    const storage = getStorage(area);
    if (!key || !storage) return false;

    try {
        storage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        return false;
    }
}

export function removePrincipalValue(
    namespace: string,
    principal: StoragePrincipal | null | undefined,
    area: PrincipalStorageArea = 'local',
): void {
    const key = principalStorageKey(namespace, principal);
    const storage = getStorage(area);
    if (!key || !storage) return;
    try {
        storage.removeItem(key);
    } catch {
        // Best effort only. A storage denial cannot make an ownerless value
        // appear because reads still require the same principal key.
    }
}

/**
 * A small in-memory principal context used by stores that cannot import the
 * auth store without introducing a module cycle (notably facilityStore).
 */
let activePrincipal: StoragePrincipal | null = null;

export function setActivePrincipal(principal: StoragePrincipal | null): void {
    activePrincipal = principal && toStoragePrincipal(principal);
}

export function getActivePrincipal(): StoragePrincipal | null {
    return activePrincipal;
}

export function clearActivePrincipal(): void {
    activePrincipal = null;
}

/**
 * Read only the small device-reset aggregate retained for legacy queue
 * quarantine. This helper is deliberately separate from principal data: it
 * must only be called by a pre-authenticated device reset surface.
 */
export const PRINCIPAL_STORAGE_NAMESPACE = {
    onboarding: 'onboarding',
    setupChecklist: 'setup-checklist',
    assistantGreeting: 'assistant-greeting',
    facilitySelection: 'facility-selection',
} as const;
