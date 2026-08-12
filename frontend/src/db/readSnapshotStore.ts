import { PRINCIPAL_STORAGE_PREFIX, principalStorageKey } from '../lib/principalStorage';

/** The principal and facility that own a browser offline value. */
export interface OfflineScope {
    companyId: string;
    userId: string;
    facilityId: string;
}

export interface OfflineStoreOptions {
    /** Injectable clock for deterministic tests; production uses Date.now(). */
    nowMs?: number;
    ttlMs?: number;
}

export const READ_SNAPSHOT_SCHEMA_VERSION = 1;
export const READ_SNAPSHOT_TTL_MS = 15 * 60 * 1000;
export const READ_SNAPSHOT_MAX_BYTES = 64 * 1024;

const STORAGE_NAMESPACE = 'offline-read-snapshot:v1';
const STORAGE_PREFIX = `${PRINCIPAL_STORAGE_PREFIX}:${encodeURIComponent(STORAGE_NAMESPACE)}%3A`;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_DEPTH = 4;

// These are intentionally view-model fields, not transport or identity data.
// Unknown keys fail closed instead of being silently persisted.
const ALLOWED_FIELDS = new Set([
    'id', 'name', 'title', 'label', 'code', 'type', 'category',
    'status', 'priority', 'sector', 'facilityId', 'partId', 'workOrderId',
    'workOrderNumber', 'isActive', 'isCompleted', 'count', 'total', 'page',
    'pages', 'updatedAt', 'createdAt', 'dueAt', 'nextDueAt', 'quantity',
    'unit', 'version', 'items', 'rows', 'results', 'data',
]);

interface StoredReadSnapshot {
    schemaVersion: number;
    scope: OfflineScope;
    capturedAt: number;
    expiresAt: number;
    data: unknown;
}

function fail(code: string): never {
    throw new Error(code);
}

function storage(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

function assertScope(scope: OfflineScope): void {
    if (!scope || [scope.companyId, scope.userId, scope.facilityId].some((value) => (
        typeof value !== 'string' || value.trim().length === 0 || value.length > 160
    ))) fail('OFFLINE_SCOPE_INVALID');
}

function assertNamespace(namespace: string): void {
    if (typeof namespace !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(namespace)) {
        fail('OFFLINE_SNAPSHOT_NAMESPACE_INVALID');
    }
}

function assertClock(value: number | undefined, fallback: number): number {
    const clock = value ?? fallback;
    if (!Number.isFinite(clock) || clock < 0) fail('OFFLINE_SNAPSHOT_CLOCK_INVALID');
    return clock;
}

function assertTtl(value: number | undefined): number {
    const ttl = value ?? READ_SNAPSHOT_TTL_MS;
    if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > MAX_TTL_MS) fail('OFFLINE_SNAPSHOT_TTL_INVALID');
    return ttl;
}

function isForbiddenField(field: string): boolean {
    return /(?:password|passcode|token|secret|verification|reset|refresh|authorization|cookie|email|phone|cost|price|amount|document|private|evidence|binary|blob|base64|attachment|credential)/i.test(field);
}

function validateValue(value: unknown, depth = 0): void {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        if (typeof value === 'string' && value.length > 4_000) fail('OFFLINE_SNAPSHOT_VALUE_TOO_LARGE');
        if (typeof value === 'number' && !Number.isFinite(value)) fail('OFFLINE_SNAPSHOT_VALUE_NOT_ALLOWED');
        return;
    }
    if (depth >= MAX_DEPTH || (typeof Uint8Array !== 'undefined' && value instanceof Uint8Array)
        || (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer)
        || (typeof Blob !== 'undefined' && value instanceof Blob)
        || value instanceof Date || typeof value !== 'object') {
        fail('OFFLINE_SNAPSHOT_VALUE_NOT_ALLOWED');
    }
    if (Array.isArray(value)) {
        if (value.length > 100) fail('OFFLINE_SNAPSHOT_VALUE_TOO_LARGE');
        value.forEach((entry) => validateValue(entry, depth + 1));
        return;
    }
    const record = value as Record<string, unknown>;
    for (const [field, entry] of Object.entries(record)) {
        if (isForbiddenField(field) || !ALLOWED_FIELDS.has(field)) fail('OFFLINE_SNAPSHOT_FIELD_NOT_ALLOWED');
        validateValue(entry, depth + 1);
    }
}

function assertSnapshotData(data: unknown): void {
    if (!data || typeof data !== 'object') fail('OFFLINE_SNAPSHOT_VALUE_NOT_ALLOWED');
    validateValue(data);
    let serialized: string;
    try {
        serialized = JSON.stringify(data);
    } catch {
        fail('OFFLINE_SNAPSHOT_VALUE_NOT_ALLOWED');
    }
    if (new TextEncoder().encode(serialized!).byteLength > READ_SNAPSHOT_MAX_BYTES) {
        fail('OFFLINE_SNAPSHOT_TOO_LARGE');
    }
}

function keyFor(namespace: string, scope: OfflineScope): string {
    assertNamespace(namespace);
    assertScope(scope);
    const namespaceWithScope = `${STORAGE_NAMESPACE}:${namespace}:${scope.facilityId}`;
    return principalStorageKey(namespaceWithScope, scope) as string;
}

function readRecord(key: string): StoredReadSnapshot | null {
    const area = storage();
    if (!area) return null;
    const raw = area.getItem(key);
    if (!raw) return null;
    try {
        const record = JSON.parse(raw) as StoredReadSnapshot;
        if (!record || record.schemaVersion !== READ_SNAPSHOT_SCHEMA_VERSION
            || typeof record.capturedAt !== 'number' || typeof record.expiresAt !== 'number'
            || !record.scope || typeof record.data !== 'object') {
            area.removeItem(key);
            return null;
        }
        return record;
    } catch {
        area.removeItem(key);
        return null;
    }
}

function keys(): string[] {
    const area = storage();
    if (!area) return [];
    const found: string[] = [];
    for (let index = 0; index < area.length; index += 1) {
        const key = area.key(index);
        if (key?.startsWith(STORAGE_PREFIX)) found.push(key);
    }
    return found;
}

function scopeMatches(left: OfflineScope, right: OfflineScope): boolean {
    return left.companyId === right.companyId
        && left.userId === right.userId
        && left.facilityId === right.facilityId;
}

export function writeReadSnapshot(
    namespace: string,
    scope: OfflineScope,
    data: unknown,
    options: OfflineStoreOptions = {},
): boolean {
    assertSnapshotData(data);
    const capturedAt = assertClock(options.nowMs, Date.now());
    const expiresAt = capturedAt + assertTtl(options.ttlMs);
    const area = storage();
    if (!area) return false;
    const record: StoredReadSnapshot = {
        schemaVersion: READ_SNAPSHOT_SCHEMA_VERSION,
        scope: { ...scope },
        capturedAt,
        expiresAt,
        data,
    };
    const serialized = JSON.stringify(record);
    if (new TextEncoder().encode(serialized).byteLength > READ_SNAPSHOT_MAX_BYTES) {
        fail('OFFLINE_SNAPSHOT_TOO_LARGE');
    }
    try {
        area.setItem(keyFor(namespace, scope), serialized);
        return true;
    } catch {
        return false;
    }
}

export function readReadSnapshot<T = unknown>(
    namespace: string,
    scope: OfflineScope,
    options: Pick<OfflineStoreOptions, 'nowMs'> = {},
): T | null {
    const key = keyFor(namespace, scope);
    const record = readRecord(key);
    if (!record || !scopeMatches(record.scope, scope)) return null;
    const now = assertClock(options.nowMs, Date.now());
    if (record.expiresAt <= now) {
        storage()?.removeItem(key);
        return null;
    }
    try {
        assertSnapshotData(record.data);
    } catch {
        storage()?.removeItem(key);
        return null;
    }
    return record.data as T;
}

export function clearReadSnapshots(scope?: OfflineScope): void {
    const area = storage();
    if (!area) return;
    for (const key of keys()) {
        if (!scope) {
            area.removeItem(key);
            continue;
        }
        const record = readRecord(key);
        if (record && scopeMatches(record.scope, scope)) area.removeItem(key);
    }
}

export function clearExpiredReadSnapshots(nowMs = Date.now()): void {
    const now = assertClock(nowMs, Date.now());
    const area = storage();
    if (!area) return;
    for (const key of keys()) {
        const record = readRecord(key);
        if (!record || record.expiresAt <= now) area.removeItem(key);
    }
}

export const saveReadSnapshot = writeReadSnapshot;
export const loadReadSnapshot = readReadSnapshot;
