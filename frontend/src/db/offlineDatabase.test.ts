import { beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
    OfflineActionType,
    getOfflineStats,
    getPendingActions,
    queueOfflineAction,
    cacheData,
    getCachedData,
    offlineDB,
    quarantineLegacyActions,
    createOfflineDB,
    createPreAuthDeviceResetController,
} from './offlineDatabase';
import { OfflineMutationError } from './offlinePolicy';
import { principalStorageKey } from '../lib/principalStorage';
import { useAuthStore } from '../store/authStore';

const principal = { companyId: 'tenant-a', userId: 'user-a' };

beforeEach(async () => {
    useAuthStore.setState({
        token: null,
        refreshToken: null,
        user: null,
        isAuthenticated: false,
        sessionEpoch: 0,
    });
    await offlineDB.actions.clear();
    await offlineDB.cache.clear();
});

describe('offline database safety contract', () => {
    it('does not expose the quarantine table and keeps summary access pre-auth only', async () => {
        expect(Object.prototype.hasOwnProperty.call(offlineDB, 'quarantineSummaries')).toBe(false);
        const controller = createPreAuthDeviceResetController();

        expect(controller).not.toBeNull();
        await expect(controller?.getSummary()).resolves.toEqual({
            LEGACY_ACTION_UNSUPPORTED: 0,
            LEGACY_OWNER_UNKNOWN: 0,
        });

        // The controller carries a module-private proof, but its operations
        // also re-check auth state so a login racing with a click cannot reuse
        // a pre-auth capability.
        useAuthStore.setState({ isAuthenticated: true });
        expect(createPreAuthDeviceResetController()).toBeNull();
        await expect(controller?.getSummary()).rejects.toMatchObject({ code: 'PRE_AUTH_REQUIRED' });
        await expect(controller?.clear()).rejects.toMatchObject({ code: 'PRE_AUTH_REQUIRED' });
    });

    it('does not leave the old raw summary functions as public exports', async () => {
        const moduleSource = await readFile(resolve(process.cwd(), 'src/db/offlineDatabase.ts'), 'utf8');
        expect(moduleSource).not.toContain('export async function getLegacyQuarantineSummary');
        expect(moduleSource).not.toContain('export async function clearLegacyQuarantineData');
        expect(moduleSource).not.toContain('quarantineSummaries!:');
        expect(moduleSource).not.toContain('quarantineLegacyActions(): Promise<number>');
        expect(moduleSource).toContain('PRE_AUTH_DEVICE_RESET_PROOF');
        expect(moduleSource).toContain('createPreAuthDeviceResetController');
    });

    it('never persists a mutation queue entry', async () => {
        await expect(queueOfflineAction(
            OfflineActionType.CREATE_WORK_ORDER,
            { facilityId: 'facility-a', title: 'secret' },
            'tenant-a',
            'facility-a',
        )).rejects.toBeInstanceOf(OfflineMutationError);
        await expect(getPendingActions('tenant-a')).resolves.toEqual([]);
    });

    it('does not expose tenant-specific queue or cache counts to authenticated callers', async () => {
        await expect(getOfflineStats('tenant-a')).resolves.toEqual({
            pending: 0,
            failed: 0,
            cached: 0,
        });
    });

    it('ignores ownerless cache writes instead of creating an inheritable key', async () => {
        await cacheData('work-orders', { tenantId: 'tenant-a' });
        expect(await getPendingActions()).toEqual([]);
    });

    it('keeps the exact v2 quarantine contract in source', async () => {
        const moduleSource = await readFile(resolve(process.cwd(), 'src/db/offlineDatabase.ts'), 'utf8');
        expect(moduleSource).toContain("this.version(2).stores");
        expect(moduleSource).toContain("LEGACY_ACTION_UNSUPPORTED");
        expect(moduleSource).toContain("LEGACY_OWNER_UNKNOWN");
        expect(moduleSource).toContain('await actionTable.clear()');
        expect(moduleSource).toContain('isPrincipalStorageKey');
    });

    it('quarantines only ownerless cache and preserves the current principal cache', async () => {
        await cacheData('work-orders', { id: 'owned-row' }, 3600, principal);
        await offlineDB.cache.put({
            key: 'legacy-ownerless-cache',
            data: { tenantId: 'secret-tenant', payload: 'must-delete' },
            timestamp: new Date(),
            ttl: 3600,
        });
        await offlineDB.actions.add({
            type: OfflineActionType.CREATE_WORK_ORDER,
            payload: { title: 'must-delete' },
            companyId: 'tenant-a',
            createdAt: new Date(),
            synced: false,
            retryCount: 0,
            priority: 0,
        });

        await expect(quarantineLegacyActions()).resolves.toBeUndefined();
        await expect(getCachedData('work-orders', principal)).resolves.toEqual({ id: 'owned-row' });
        expect(await offlineDB.cache.get('legacy-ownerless-cache')).toBeUndefined();
        expect(await offlineDB.cache.get(principalStorageKey('offline-cache:work-orders', principal)!)).toBeDefined();
    });

    it('quarantines malformed principal-looking cache keys as ownerless', async () => {
        const malformedKey = 'neryth:principal:v1:foo';
        await offlineDB.cache.put({
            key: malformedKey,
            data: { tenantId: 'secret-tenant', payload: 'must-delete' },
            timestamp: new Date(),
            ttl: 3600,
        });

        await expect(quarantineLegacyActions()).resolves.toBeUndefined();
        expect(await offlineDB.cache.get(malformedKey)).toBeUndefined();
    });

    it('runs a real V1 to V2 IndexedDB upgrade, redacts records, and is idempotent', async () => {
        const name = `NerythOfflineDB-fixture-${crypto.randomUUID()}`;
        const legacy = new Dexie(name);
        legacy.version(1).stores({
            actions: '++id, type, synced, createdAt, priority, companyId',
            cache: 'key, timestamp',
        });
        await legacy.open();
        const actions = legacy.table('actions');
        const cache = legacy.table('cache');
        await actions.bulkAdd([
            {
                type: OfflineActionType.CREATE_PO,
                payload: { tenantId: 'tenant-a', facilityId: 'fac-a', body: 'po-secret' },
                companyId: 'tenant-a',
                facilityId: 'fac-a',
                createdAt: new Date('2026-01-01T00:00:00Z'),
                synced: false,
                retryCount: 0,
                priority: 0,
            },
            {
                type: OfflineActionType.CREATE_WORK_ORDER,
                payload: { tenantId: 'tenant-b', facilityId: 'fac-b', body: 'wo-secret' },
                companyId: 'tenant-b',
                facilityId: 'fac-b',
                createdAt: new Date('2026-01-02T00:00:00Z'),
                synced: false,
                retryCount: 0,
                priority: 0,
            },
        ]);
        await cache.bulkAdd([
            { key: 'ownerless-cache', data: { payload: 'secret' }, timestamp: new Date(), ttl: 3600 },
            { key: principalStorageKey('offline-cache:owned', principal), data: { id: 'owned' }, timestamp: new Date(), ttl: 3600 },
        ]);
        await legacy.close();

        const migrated = createOfflineDB(name);
        await migrated.open();
        expect(await migrated.actions.count()).toBe(0);
        expect(await migrated.cache.get('ownerless-cache')).toBeUndefined();
        expect(await migrated.cache.get(principalStorageKey('offline-cache:owned', principal)!)).toMatchObject({ data: { id: 'owned' } });
        expect(await migrated.table('quarantineSummaries').get('LEGACY_ACTION_UNSUPPORTED')).toMatchObject({
            reason: 'LEGACY_ACTION_UNSUPPORTED', count: 1,
        });
        expect(await migrated.table('quarantineSummaries').get('LEGACY_OWNER_UNKNOWN')).toMatchObject({
            reason: 'LEGACY_OWNER_UNKNOWN', count: 1,
        });

        await migrated.close();
        const reopened = createOfflineDB(name);
        await reopened.open();
        expect(await reopened.actions.count()).toBe(0);
        expect(await reopened.table('quarantineSummaries').get('LEGACY_ACTION_UNSUPPORTED')).toMatchObject({ count: 1 });
        expect(await reopened.table('quarantineSummaries').get('LEGACY_OWNER_UNKNOWN')).toMatchObject({ count: 1 });
        expect(await reopened.cache.get(principalStorageKey('offline-cache:owned', principal)!)).toMatchObject({ data: { id: 'owned' } });
        await reopened.delete();
    });
});
