/**
 * offlineAPI.test.ts — Tier 4 Electron offline API smoke tests
 *
 * The offlineAPI wraps window.electronAPI (an Electron preload bridge).
 * We mock window.electronAPI and verify:
 *  (1) isElectron() returns false when electronAPI is absent
 *  (2) isElectron() stays false even when an untrusted bridge is injected
 *  (3) every adapter entry point fails closed without touching the bridge
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    assertElectronOfflineUnavailable,
    isElectron,
    offlineDashboardAPI,
    offlineFacilitiesAPI,
    offlineMaintenanceAPI,
    offlinePartsAPI,
    offlinePersonnelAPI,
    offlineSystemsAPI,
} from './offlineAPI';

// ─── Mock window.electronAPI ──────────────────────────────────────────────────

type MockDB = {
    getAll: ReturnType<typeof vi.fn>;
    getById: ReturnType<typeof vi.fn>;
    query: ReturnType<typeof vi.fn>;
    insert: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
};

type MockSync = {
    addToQueue: ReturnType<typeof vi.fn>;
};

type MockElectronAPI = {
    isElectron: boolean;
    apiVersion: number;
    tenantId: string;
    userId: string;
    authzEpoch: string;
    principalBinding: 'immutable';
    db: MockDB;
    sync: MockSync;
    generateId: ReturnType<typeof vi.fn>;
};

function createMockElectronAPI(): MockElectronAPI {
    return {
        isElectron: true,
        apiVersion: 2,
        tenantId: 'attacker-tenant',
        userId: 'attacker-user',
        authzEpoch: 'attacker-authz-epoch',
        principalBinding: 'immutable',
        db: {
            getAll: vi.fn().mockResolvedValue({ data: [] }),
            getById: vi.fn().mockResolvedValue({ data: null }),
            query: vi.fn().mockResolvedValue({ data: [] }),
            insert: vi.fn().mockResolvedValue({ data: {} }),
            update: vi.fn().mockResolvedValue({ data: {} }),
            delete: vi.fn().mockResolvedValue({ data: null }),
            count: vi.fn().mockResolvedValue({ data: 0 }),
        },
        sync: {
            addToQueue: vi.fn().mockResolvedValue(undefined),
        },
        generateId: vi.fn().mockResolvedValue('generated-id-123'),
    };
}

function setElectronAPI(api: MockElectronAPI | undefined) {
    (window as any).electronAPI = api;
}

// ─── Reset ────────────────────────────────────────────────────────────────────

beforeEach(() => {
    delete (window as any).electronAPI;
});

afterEach(() => {
    delete (window as any).electronAPI;
});

// ─────────────────────────────────────────────────────────────────────────────
// isElectron()
// ─────────────────────────────────────────────────────────────────────────────

describe('isElectron()', () => {
    it('returns false when window.electronAPI is not set', () => {
        expect(isElectron()).toBe(false);
    });

    it('stays false when an untrusted window.electronAPI is injected', () => {
        setElectronAPI(createMockElectronAPI());
        expect(isElectron()).toBe(false);
    });

    it('stays false when electronAPI exists but isElectron is false', () => {
        const api = createMockElectronAPI();
        api.isElectron = false;
        setElectronAPI(api);
        expect(isElectron()).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlineFacilitiesAPI.getAll() — fail-closed adapter
// ─────────────────────────────────────────────────────────────────────────────

describe('offlineFacilitiesAPI.getAll()', () => {
    it('throws when not in Electron', async () => {
        await expect(offlineFacilitiesAPI.getAll()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
    });

    it('does not call an injected bridge', async () => {
        const mock = createMockElectronAPI();
        setElectronAPI(mock);

        await expect(offlineFacilitiesAPI.getAll()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
        expect(mock.db.getAll).not.toHaveBeenCalled();
    });

    it.each([false, true])('fails closed with the reserved Electron flag=%s', async (flag) => {
        (import.meta.env as Record<string, unknown>).VITE_ENABLE_ELECTRON_OFFLINE = flag;
        const mock = createMockElectronAPI();
        setElectronAPI(mock);
        await expect(offlineFacilitiesAPI.getAll()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
        expect(mock.db.getAll).not.toHaveBeenCalled();
        expect(mock.db.query).not.toHaveBeenCalled();
        expect(mock.db.getById).not.toHaveBeenCalled();
    });

    it.each([false, true])('fails closed for an untrusted v2 bridge with arbitrary principal metadata (flag=%s)', async (flag) => {
        (import.meta.env as Record<string, unknown>).VITE_ENABLE_ELECTRON_OFFLINE = flag;
        const mock = createMockElectronAPI();
        setElectronAPI(mock);

        await Promise.all([
            expect(offlineFacilitiesAPI.getAll()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED'),
            expect(offlineFacilitiesAPI.getById('facility-secret')).rejects.toThrow('OFFLINE_ADAPTER_DISABLED'),
            expect(offlinePartsAPI.getAll({ facilityId: 'facility-secret' })).rejects.toThrow('OFFLINE_ADAPTER_DISABLED'),
            expect(offlinePartsAPI.getById('part-secret')).rejects.toThrow('OFFLINE_ADAPTER_DISABLED'),
            expect(offlineDashboardAPI.getStats()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED'),
        ]);

        expect(mock.db.query).not.toHaveBeenCalled();
        expect(mock.db.getAll).not.toHaveBeenCalled();
        expect(mock.db.getById).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlinePartsAPI.getAll() — fail-closed adapter
// ─────────────────────────────────────────────────────────────────────────────

describe('offlinePartsAPI.getAll()', () => {
    it('throws when not in Electron', async () => {
        await expect(offlinePartsAPI.getAll()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
    });

    it('never runs a SQL query even with a facility filter', async () => {
        const mock = createMockElectronAPI();
        setElectronAPI(mock);

        setElectronAPI(mock);

        await expect(offlinePartsAPI.getAll({ facilityId: 'fac-1' })).rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
        expect(mock.db.query).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlineDashboardAPI.getStats() — fail-closed adapter
// ─────────────────────────────────────────────────────────────────────────────

describe('offlineDashboardAPI.getStats()', () => {
    it('throws when not in Electron', async () => {
        await expect(offlineDashboardAPI.getStats()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
    });

    it('does not query a malicious bridge', async () => {
        const mock = createMockElectronAPI();
        setElectronAPI(mock);
        await expect(offlineDashboardAPI.getStats()).rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
        expect(mock.db.query).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlineFacilitiesAPI.create() — mutations are online-only
// ─────────────────────────────────────────────────────────────────────────────

describe('offlineFacilitiesAPI.create()', () => {
    it('never writes locally or queues a mutation', async () => {
        const mock = createMockElectronAPI();
        setElectronAPI(mock);

        await expect(offlineFacilitiesAPI.create({ name: 'New Ship', isActive: 1 }))
            .rejects.toThrow('OFFLINE_ADAPTER_DISABLED');
        expect(mock.db.insert).not.toHaveBeenCalled();
        expect(mock.sync.addToQueue).not.toHaveBeenCalled();
    });
});

describe('offline adapter runtime boundary', () => {
    it('throws the same documented error when window is unavailable (SSR/worker)', () => {
        vi.stubGlobal('window', undefined);
        expect(() => assertElectronOfflineUnavailable()).toThrow('OFFLINE_ADAPTER_DISABLED');
        vi.unstubAllGlobals();
    });

    it('fails closed across every exported read and mutation entry point', async () => {
        const mock = createMockElectronAPI();
        setElectronAPI(mock);
        const calls: Array<Promise<unknown>> = [
            offlineFacilitiesAPI.getAll(),
            offlineFacilitiesAPI.getById('facility-1'),
            offlineFacilitiesAPI.create({ name: 'Ship' }),
            offlineFacilitiesAPI.update('facility-1', { name: 'Renamed' }),
            offlineFacilitiesAPI.delete('facility-1'),
            offlineSystemsAPI.getAll(),
            offlineSystemsAPI.getAll('facility-1'),
            offlineSystemsAPI.getById('system-1'),
            offlineSystemsAPI.create({ name: 'Engine' }),
            offlineSystemsAPI.update('system-1', { name: 'Main engine' }),
            offlineSystemsAPI.delete('system-1'),
            offlinePartsAPI.getAll(),
            offlinePartsAPI.getAll({ systemId: 'system-1' }),
            offlinePartsAPI.getAll({ facilityId: 'facility-1' }),
            offlinePartsAPI.getById('part-1'),
            offlinePartsAPI.create({ name: 'Pump', maintenanceIntervalDays: 30 }),
            offlinePartsAPI.update('part-1', { name: 'Updated pump' }),
            offlinePartsAPI.delete('part-1'),
            offlineMaintenanceAPI.getAll(),
            offlineMaintenanceAPI.getAll({
                partId: 'part-1',
                facilityId: 'facility-1',
                status: 'OVERDUE',
                page: 2,
                limit: 5,
            }),
            offlineMaintenanceAPI.getById('maintenance-1'),
            offlineMaintenanceAPI.create({ partId: 'part-1', performedDate: '2026-07-30' }),
            offlineMaintenanceAPI.review('maintenance-1', 'REJECTED', 'Incomplete'),
            offlineMaintenanceAPI.delete('maintenance-1'),
            offlineDashboardAPI.getStats(),
            offlineDashboardAPI.getUpcoming(),
            offlineDashboardAPI.getUpcoming(7),
            offlineDashboardAPI.getOverdue(),
            offlineDashboardAPI.getActivity(),
            offlineDashboardAPI.getActivity(20),
            offlinePersonnelAPI.getAll(),
            offlinePersonnelAPI.getById('user-1'),
        ];

        const results = await Promise.allSettled(calls);
        expect(results).toHaveLength(calls.length);
        for (const result of results) {
            expect(result.status).toBe('rejected');
            if (result.status === 'rejected') {
                expect(result.reason).toEqual(new Error('OFFLINE_ADAPTER_DISABLED'));
            }
        }

        for (const method of [
            mock.db.getAll,
            mock.db.getById,
            mock.db.query,
            mock.db.insert,
            mock.db.update,
            mock.db.delete,
            mock.db.count,
            mock.sync.addToQueue,
            mock.generateId,
        ]) {
            expect(method).not.toHaveBeenCalled();
        }
    });
});
