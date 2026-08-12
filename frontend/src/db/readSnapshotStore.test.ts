import { beforeEach, describe, expect, it } from 'vitest';
import {
    clearReadSnapshots,
    loadReadSnapshot,
    readReadSnapshot,
    writeReadSnapshot,
    type OfflineScope,
} from './readSnapshotStore';

const scopeA: OfflineScope = { companyId: 'company-a', userId: 'user-a', facilityId: 'facility-a' };
const scopeB: OfflineScope = { companyId: 'company-b', userId: 'user-b', facilityId: 'facility-b' };

beforeEach(() => {
    localStorage.clear();
    clearReadSnapshots();
});

describe('principal-bound read snapshots', () => {
    it('stores only allowlisted low-sensitivity view-model fields and scopes by facility', () => {
        expect(writeReadSnapshot('dashboard', scopeA, {
            id: 'wo-1',
            title: 'Pump inspection',
            status: 'OPEN',
            priority: 'HIGH',
            count: 2,
        })).toBe(true);

        expect(readReadSnapshot('dashboard', scopeA)).toMatchObject({
            id: 'wo-1',
            title: 'Pump inspection',
            status: 'OPEN',
            priority: 'HIGH',
            count: 2,
        });
        expect(readReadSnapshot('dashboard', { ...scopeA, facilityId: 'facility-other' })).toBeNull();
        expect(readReadSnapshot('dashboard', scopeB)).toBeNull();
    });

    it('rejects secrets, sensitive fields, binary values, and oversized snapshots', () => {
        expect(() => writeReadSnapshot('unsafe', scopeA, { token: 'secret' })).toThrow('OFFLINE_SNAPSHOT_FIELD_NOT_ALLOWED');
        expect(() => writeReadSnapshot('unsafe', scopeA, { email: 'person@example.test' })).toThrow('OFFLINE_SNAPSHOT_FIELD_NOT_ALLOWED');
        expect(() => writeReadSnapshot('unsafe', scopeA, { title: new Uint8Array([1, 2]) })).toThrow('OFFLINE_SNAPSHOT_VALUE_NOT_ALLOWED');
        expect(() => writeReadSnapshot('unsafe', scopeA, { title: 'x'.repeat(70_000) })).toThrow('OFFLINE_SNAPSHOT_VALUE_TOO_LARGE');
    });

    it('expires snapshots by short TTL and removes malformed/schema-stale records', () => {
        expect(writeReadSnapshot('expiring', scopeA, { title: 'Short lived' }, { nowMs: 1_000, ttlMs: 1_000 })).toBe(true);
        expect(readReadSnapshot('expiring', scopeA, { nowMs: 1_999 })).toEqual({ title: 'Short lived' });
        expect(readReadSnapshot('expiring', scopeA, { nowMs: 2_001 })).toBeNull();

        expect(writeReadSnapshot('stale', scopeA, { title: 'stale' })).toBe(true);
        const key = Object.keys(localStorage).find((candidate) => candidate.includes('offline-read-snapshot'));
        expect(key).toBeTruthy();
        localStorage.setItem(key!, JSON.stringify({ schemaVersion: 999, data: { title: 'stale' } }));
        expect(readReadSnapshot('stale', scopeA)).toBeNull();
        expect(localStorage.getItem(key!)).toBeNull();
    });

    it('clears all snapshot records without touching unrelated principal data', () => {
        writeReadSnapshot('a', scopeA, { title: 'A' });
        writeReadSnapshot('b', scopeB, { title: 'B' });
        localStorage.setItem('unrelated', 'keep');

        clearReadSnapshots();

        expect(readReadSnapshot('a', scopeA)).toBeNull();
        expect(readReadSnapshot('b', scopeB)).toBeNull();
        expect(localStorage.getItem('unrelated')).toBe('keep');
    });
});

// Keep the alias exercised so callers can choose the verb that matches their
// read-path vocabulary without creating a second storage implementation.
it('exports a load alias for read snapshots', () => {
    expect(loadReadSnapshot).toBe(readReadSnapshot);
});
