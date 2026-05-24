/**
 * offlineAPI.test.ts — Tier 4 Electron offline API smoke tests
 *
 * The offlineAPI wraps window.electronAPI (an Electron preload bridge).
 * We mock window.electronAPI and verify:
 *  (1) isElectron() returns false when electronAPI is absent
 *  (2) isElectron() returns true when electronAPI.isElectron is set
 *  (3) requireElectron() throws when not in Electron
 *  (4) offlineFacilitiesAPI.getAll() delegates to electronAPI.db.getAll
 *  (5) offlinePartsAPI.getAll() with systemId filter queries correct table
 *  (6) offlineDashboardAPI.getStats() delegates to electronAPI
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isElectron, offlineFacilitiesAPI, offlinePartsAPI, offlineDashboardAPI } from './offlineAPI';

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
    db: MockDB;
    sync: MockSync;
    generateId: ReturnType<typeof vi.fn>;
};

function createMockElectronAPI(): MockElectronAPI {
    return {
        isElectron: true,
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

    it('returns true when window.electronAPI.isElectron is truthy', () => {
        setElectronAPI(createMockElectronAPI());
        expect(isElectron()).toBe(true);
    });

    it('returns false when electronAPI exists but isElectron is false', () => {
        const api = createMockElectronAPI();
        api.isElectron = false;
        setElectronAPI(api);
        expect(isElectron()).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlineFacilitiesAPI.getAll() — requires Electron
// ─────────────────────────────────────────────────────────────────────────────

describe('offlineFacilitiesAPI.getAll()', () => {
    it('throws when not in Electron', async () => {
        await expect(offlineFacilitiesAPI.getAll()).rejects.toThrow(
            'Electron API is not available'
        );
    });

    it('calls electronAPI.db.getAll with "facilities" table', async () => {
        const mock = createMockElectronAPI();
        mock.db.getAll.mockResolvedValue({ data: [{ id: 'fac-1', name: 'Ship A' }] });
        setElectronAPI(mock);

        const result = await offlineFacilitiesAPI.getAll();

        expect(mock.db.getAll).toHaveBeenCalledWith(
            'facilities',
            expect.anything(),
            expect.anything()
        );
        expect(result.success).toBe(true);
        expect(result.data).toHaveLength(1);
    });

    it('returns empty array when no facilities exist', async () => {
        const mock = createMockElectronAPI();
        mock.db.getAll.mockResolvedValue({ data: [] });
        setElectronAPI(mock);

        const result = await offlineFacilitiesAPI.getAll();
        expect(result.data).toEqual([]);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlinePartsAPI.getAll()
// ─────────────────────────────────────────────────────────────────────────────

describe('offlinePartsAPI.getAll()', () => {
    it('throws when not in Electron', async () => {
        await expect(offlinePartsAPI.getAll()).rejects.toThrow(
            'Electron API is not available'
        );
    });

    it('queries parts table by systemId when provided', async () => {
        const mock = createMockElectronAPI();
        mock.db.getAll.mockResolvedValue({ data: [{ id: 'p-1', name: 'Pump' }] });
        setElectronAPI(mock);

        await offlinePartsAPI.getAll({ systemId: 'sys-1' });

        expect(mock.db.getAll).toHaveBeenCalledWith(
            'parts',
            expect.objectContaining({ systemId: 'sys-1' }),
            expect.anything()
        );
    });

    it('runs SQL query when facilityId is provided', async () => {
        const mock = createMockElectronAPI();
        mock.db.query.mockResolvedValue({ data: [] });
        setElectronAPI(mock);

        await offlinePartsAPI.getAll({ facilityId: 'fac-1' });

        expect(mock.db.query).toHaveBeenCalledWith(
            expect.stringContaining('facilityId'),
            ['fac-1']
        );
    });

    it('returns all parts when no filter', async () => {
        const mock = createMockElectronAPI();
        mock.db.getAll.mockResolvedValue({ data: [{ id: 'p-1' }, { id: 'p-2' }] });
        setElectronAPI(mock);

        const result = await offlinePartsAPI.getAll();
        expect(result.data).toHaveLength(2);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlineDashboardAPI.getStats()
// ─────────────────────────────────────────────────────────────────────────────

describe('offlineDashboardAPI.getStats()', () => {
    it('throws when not in Electron', async () => {
        await expect(offlineDashboardAPI.getStats()).rejects.toThrow(
            'Electron API is not available'
        );
    });

    it('returns stats object with expected shape', async () => {
        const mock = createMockElectronAPI();
        mock.db.count.mockResolvedValue({ data: 3 });
        mock.db.query
            .mockResolvedValueOnce({ data: [{ count: 12 }] }) // parts count
            .mockResolvedValueOnce({ data: [{ count: 2 }] });  // overdue
        setElectronAPI(mock);

        // Provide auth data
        localStorage.setItem('auth-storage', JSON.stringify({
            state: { user: { id: 'u-1', companyId: 'c-1' } }
        }));

        const result = await offlineDashboardAPI.getStats();

        expect(result.success).toBe(true);
        expect(result.data).toHaveProperty('totalFacilities');
        expect(result.data).toHaveProperty('totalParts');
        expect(result.data).toHaveProperty('pendingApprovals');
        expect(result.data).toHaveProperty('overdueMaintenance');

        localStorage.removeItem('auth-storage');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// offlineFacilitiesAPI.create()
// ─────────────────────────────────────────────────────────────────────────────

describe('offlineFacilitiesAPI.create()', () => {
    it('inserts facility and adds to sync queue', async () => {
        const mock = createMockElectronAPI();
        setElectronAPI(mock);

        const result = await offlineFacilitiesAPI.create({ name: 'New Ship', isActive: 1 });

        expect(mock.db.insert).toHaveBeenCalledWith('facilities', expect.objectContaining({
            id: 'generated-id-123',
            name: 'New Ship',
        }));
        expect(mock.sync.addToQueue).toHaveBeenCalled();
        expect(result.success).toBe(true);
    });
});
