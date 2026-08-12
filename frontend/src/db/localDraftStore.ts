import {
    PRINCIPAL_STORAGE_PREFIX,
    principalStorageKey,
} from '../lib/principalStorage';
import type { OfflineScope, OfflineStoreOptions } from './readSnapshotStore';

export type { OfflineScope, OfflineStoreOptions } from './readSnapshotStore';

export const LOCAL_DRAFT_SCHEMA_VERSION = 1;
export const LOCAL_DRAFT_TTL_MS = 60 * 60 * 1000;
export const LOCAL_DRAFT_MAX_BYTES = 32 * 1024;

const STORAGE_NAMESPACE = 'offline-local-draft:v1';
const STORAGE_PREFIX = `${PRINCIPAL_STORAGE_PREFIX}:${encodeURIComponent(STORAGE_NAMESPACE)}%3A`;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_DEPTH = 3;
const ALLOWED_FIELDS = new Set([
    'id', 'title', 'label', 'type', 'category', 'status', 'priority', 'reason',
    'facilityId', 'partId', 'workOrderId', 'workOrderNumber', 'itemId',
    'quantity', 'newQuantity', 'unit', 'location', 'expectedVersion',
    'description', 'notes', 'value', 'isActive',
]);

interface StoredLocalDraft {
    schemaVersion: number;
    scope: OfflineScope;
    draftId: string;
    savedAt: number;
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

function assertDraftId(draftId: string): void {
    if (typeof draftId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(draftId)) {
        fail('OFFLINE_DRAFT_ID_INVALID');
    }
}

function assertClock(value: number | undefined, fallback: number): number {
    const clock = value ?? fallback;
    if (!Number.isFinite(clock) || clock < 0) fail('OFFLINE_DRAFT_CLOCK_INVALID');
    return clock;
}

function assertTtl(value: number | undefined): number {
    const ttl = value ?? LOCAL_DRAFT_TTL_MS;
    if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > MAX_TTL_MS) fail('OFFLINE_DRAFT_TTL_INVALID');
    return ttl;
}

function isForbiddenField(field: string): boolean {
    return /(?:password|passcode|token|secret|verification|reset|refresh|authorization|cookie|email|phone|cost|price|amount|document|private|evidence|binary|blob|base64|attachment|credential)/i.test(field);
}

function validateValue(value: unknown, depth = 0): void {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        if (typeof value === 'string' && value.length > 4_000) fail('OFFLINE_DRAFT_VALUE_TOO_LARGE');
        if (typeof value === 'number' && !Number.isFinite(value)) fail('OFFLINE_DRAFT_VALUE_NOT_ALLOWED');
        return;
    }
    if (depth >= MAX_DEPTH || (typeof Uint8Array !== 'undefined' && value instanceof Uint8Array)
        || (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer)
        || (typeof Blob !== 'undefined' && value instanceof Blob)
        || value instanceof Date || typeof value !== 'object') {
        fail('OFFLINE_DRAFT_VALUE_NOT_ALLOWED');
    }
    if (Array.isArray(value)) {
        if (value.length > 100) fail('OFFLINE_DRAFT_VALUE_TOO_LARGE');
        value.forEach((entry) => validateValue(entry, depth + 1));
        return;
    }
    for (const [field, entry] of Object.entries(value as Record<string, unknown>)) {
        if (isForbiddenField(field) || !ALLOWED_FIELDS.has(field)) fail('OFFLINE_DRAFT_FIELD_NOT_ALLOWED');
        validateValue(entry, depth + 1);
    }
}

function assertDraftData(data: unknown): void {
    if (!data || typeof data !== 'object') fail('OFFLINE_DRAFT_VALUE_NOT_ALLOWED');
    validateValue(data);
    let serialized: string;
    try {
        serialized = JSON.stringify(data);
    } catch {
        fail('OFFLINE_DRAFT_VALUE_NOT_ALLOWED');
    }
    if (new TextEncoder().encode(serialized!).byteLength > LOCAL_DRAFT_MAX_BYTES) {
        fail('OFFLINE_DRAFT_TOO_LARGE');
    }
}

function keyFor(draftId: string, scope: OfflineScope): string {
    assertDraftId(draftId);
    assertScope(scope);
    return principalStorageKey(
        `${STORAGE_NAMESPACE}:${draftId}:${scope.facilityId}`,
        scope,
    ) as string;
}

function readRecord(key: string): StoredLocalDraft | null {
    const area = storage();
    if (!area) return null;
    const raw = area.getItem(key);
    if (!raw) return null;
    try {
        const record = JSON.parse(raw) as StoredLocalDraft;
        if (!record || record.schemaVersion !== LOCAL_DRAFT_SCHEMA_VERSION
            || typeof record.savedAt !== 'number' || typeof record.expiresAt !== 'number'
            || typeof record.draftId !== 'string' || !record.scope || typeof record.data !== 'object') {
            area.removeItem(key);
            return null;
        }
        return record;
    } catch {
        area.removeItem(key);
        return null;
    }
}

function scopeMatches(left: OfflineScope, right: OfflineScope): boolean {
    return left.companyId === right.companyId
        && left.userId === right.userId
        && left.facilityId === right.facilityId;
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

export function saveLocalDraft(
    draftId: string,
    scope: OfflineScope,
    data: unknown,
    options: OfflineStoreOptions = {},
): boolean {
    assertDraftData(data);
    const savedAt = assertClock(options.nowMs, Date.now());
    const expiresAt = savedAt + assertTtl(options.ttlMs);
    const area = storage();
    if (!area) return false;
    const serialized = JSON.stringify({
        schemaVersion: LOCAL_DRAFT_SCHEMA_VERSION,
        scope: { ...scope },
        draftId,
        savedAt,
        expiresAt,
        data,
    } satisfies StoredLocalDraft);
    if (new TextEncoder().encode(serialized).byteLength > LOCAL_DRAFT_MAX_BYTES) {
        fail('OFFLINE_DRAFT_TOO_LARGE');
    }
    try {
        area.setItem(keyFor(draftId, scope), serialized);
        return true;
    } catch {
        return false;
    }
}

export function loadLocalDraft<T = unknown>(
    draftId: string,
    scope: OfflineScope,
    options: Pick<OfflineStoreOptions, 'nowMs'> = {},
): T | null {
    const key = keyFor(draftId, scope);
    const record = readRecord(key);
    if (!record || record.draftId !== draftId || !scopeMatches(record.scope, scope)) return null;
    const now = assertClock(options.nowMs, Date.now());
    if (record.expiresAt <= now) {
        storage()?.removeItem(key);
        return null;
    }
    try {
        assertDraftData(record.data);
    } catch {
        storage()?.removeItem(key);
        return null;
    }
    return record.data as T;
}

export function clearLocalDraft(draftId: string, scope: OfflineScope): void {
    storage()?.removeItem(keyFor(draftId, scope));
}

export function clearLocalDrafts(scope?: OfflineScope): void {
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

export function clearExpiredLocalDrafts(nowMs = Date.now()): void {
    const now = assertClock(nowMs, Date.now());
    const area = storage();
    if (!area) return;
    for (const key of keys()) {
        const record = readRecord(key);
        if (!record || record.expiresAt <= now) area.removeItem(key);
    }
}
