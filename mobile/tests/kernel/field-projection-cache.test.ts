import { MobileProtocolError, MobileTransportError } from '@/api/client';
import type { SqlDatabase, SqlValue } from '@/db/types';
import {
  FieldProjectionCache,
  canonicalFieldCapabilityFingerprint,
  type FieldProjectionScope,
} from '@/field/projectionCache';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const PRINCIPAL_ID = '00000000-0000-4000-8000-000000000002';
const FACILITY_ID = '00000000-0000-4000-8000-000000000003';
const DEVICE_ID = '00000000-0000-4000-8000-000000000004';
const REQUEST_ID = '00000000-0000-4000-8000-000000000005';

type ProjectionRow = {
  payload_json: string;
  payload_hash: string;
  schema_version: number;
  cached_at: string;
  invalidated_at: string | null;
};

class ProjectionDatabase implements SqlDatabase {
  calls: string[] = [];
  row: ProjectionRow | null = null;
  key: SqlValue[] | null = null;

  async execAsync(sql: string): Promise<void> { this.calls.push(`exec:${sql}`); }
  async runAsync(sql: string, ...params: SqlValue[]) {
    this.calls.push(`run:${sql}`);
    if (sql.includes('INSERT INTO field_projection_cache')) {
      this.key = params.slice(0, 9);
      this.row = {
        payload_json: params[10] as string,
        payload_hash: params[11] as string,
        schema_version: params[9] as number,
        cached_at: params[12] as string,
        invalidated_at: null,
      };
    }
    if (sql.includes('SET invalidated_at=')) {
      if (this.row?.invalidated_at === null) this.row.invalidated_at = params[0] as string;
    }
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string, ...params: SqlValue[]): Promise<T | null> {
    this.calls.push(`first:${sql}`);
    if (this.key && this.key.some((value, index) => value !== params[index])) return null;
    return this.row as T | null;
  }
  async getAllAsync<T>(): Promise<T[]> { return []; }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>): Promise<void> { await task(this); }
  async closeAsync(): Promise<void> {}
}

function scope(role: FieldProjectionScope['role'] = 'REQUESTER'): FieldProjectionScope {
  return {
    companyId: COMPANY_ID,
    principalId: PRINCIPAL_ID,
    authzVersion: 7,
    facilityId: FACILITY_ID,
    deviceId: DEVICE_ID,
    role,
    capabilities: {
      'maintenance.read': true,
      'work-orders.read': true,
      'work-orders.write': false,
    },
  };
}

const ownRequest = {
  kind: 'OWN_REQUEST' as const,
  recordId: REQUEST_ID,
  title: 'Own request',
  state: 'OPEN',
  priority: 'MEDIUM' as const,
  updatedAt: '2026-08-26T10:00:00.000Z',
  allowedActions: ['OPEN'] as const,
};

describe('FieldProjectionCache', () => {
  test('fingerprints device, role, and every capability boolean canonically', () => {
    const base = scope('TECHNICIAN');
    const fingerprint = canonicalFieldCapabilityFingerprint(base);
    expect(canonicalFieldCapabilityFingerprint({ ...base, deviceId: `${DEVICE_ID}-changed` })).not.toBe(fingerprint);
    expect(canonicalFieldCapabilityFingerprint({ ...base, role: 'MANAGER' })).not.toBe(fingerprint);
    expect(canonicalFieldCapabilityFingerprint({ ...base, capabilities: { ...base.capabilities, 'inventory.read': false } })).not.toBe(fingerprint);
    expect(canonicalFieldCapabilityFingerprint({ ...base, capabilities: {
      'work-orders.write': false,
      'work-orders.read': true,
      'maintenance.read': true,
    } })).toBe(fingerprint);
  });

  test('returns FORBIDDEN before transport, database lookup, or persistence', async () => {
    const database = new ProjectionDatabase();
    const getDatabase = jest.fn(() => database);
    const fetch = jest.fn(async () => ({ items: [] }));
    const cache = new FieldProjectionCache({ getDatabase });

    await expect(cache.resolve({
      authorized: false,
      mode: 'ONLINE',
      scope: scope(),
      kind: 'INBOX',
      query: { limit: 50 },
      fetch,
    })).resolves.toEqual({ state: 'FORBIDDEN', data: null });

    expect(fetch).not.toHaveBeenCalled();
    expect(getDatabase).not.toHaveBeenCalled();
    expect(database.calls).toEqual([]);
  });

  test('redacts requester inbox before SQLite and serves only the exact offline partition as STALE', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({
      getDatabase: () => database,
      wallNow: () => Date.parse('2026-08-26T12:00:00.000Z'),
    });

    const online = await cache.resolve({
      authorized: true,
      mode: 'ONLINE',
      scope: scope('REQUESTER'),
      kind: 'INBOX',
      query: { limit: 50 },
      fetch: async () => ({ items: [ownRequest] }),
    });

    expect(online).toEqual({ state: 'FRESH', data: { items: [{ ...ownRequest, allowedActions: [] }] } });
    expect(JSON.parse(database.row!.payload_json)).toEqual({ items: [{ ...ownRequest, allowedActions: [] }] });
    expect(database.row!.payload_json).not.toContain('WORK_ORDER');

    await expect(cache.resolve({
      authorized: true,
      mode: 'OFFLINE',
      scope: scope('REQUESTER'),
      kind: 'INBOX',
      query: { limit: 50 },
    })).resolves.toEqual({ state: 'STALE', data: { items: [{ ...ownRequest, allowedActions: [] }] } });

    await expect(cache.resolve({
      authorized: true,
      mode: 'OFFLINE',
      scope: { ...scope('REQUESTER'), authzVersion: 8 },
      kind: 'INBOX',
      query: { limit: 50 },
    })).resolves.toEqual({ state: 'NONE', data: null });
  });

  test('treats a requester WORK_ORDER inbox item as a breach and persists nothing', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({ getDatabase: () => database });
    await expect(cache.resolve({
      authorized: true,
      mode: 'ONLINE',
      scope: scope('REQUESTER'),
      kind: 'INBOX',
      query: { limit: 50 },
      fetch: async () => ({ items: [{
        ...ownRequest,
        kind: 'WORK_ORDER' as const,
        recordId: '00000000-0000-4000-8000-000000000006',
      }] }),
    })).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_FIELD_PROJECTION_FORBIDDEN' }));
    expect(database.row).toBeNull();
    expect(database.calls.some((call) => call.startsWith('run:'))).toBe(false);
  });

  test('falls back only for ordinary transport failures and invalidates corrupt rows monotonically', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({ getDatabase: () => database, wallNow: () => 1_777_000_000_000 });
    await cache.resolve({
      authorized: true, mode: 'ONLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      fetch: async () => ({ items: [ownRequest] }),
    });

    await expect(cache.resolve({
      authorized: true, mode: 'ONLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      fetch: async () => { throw new MobileTransportError(); },
    })).resolves.toEqual(expect.objectContaining({ state: 'STALE' }));

    await expect(cache.resolve({
      authorized: true, mode: 'ONLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      fetch: async () => { throw new MobileProtocolError(); },
    })).rejects.toBeInstanceOf(MobileProtocolError);

    database.row!.payload_json = '{corrupt';
    await expect(cache.resolve({
      authorized: true, mode: 'OFFLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
    })).resolves.toEqual({ state: 'NONE', data: null });
    const invalidatedAt = database.row!.invalidated_at;
    expect(invalidatedAt).not.toBeNull();
    await cache.resolve({
      authorized: true, mode: 'OFFLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
    });
    expect(database.row!.invalidated_at).toBe(invalidatedAt);
  });

  test('rejects unknown, cost, and assignee fields before any payload reaches SQLite', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({ getDatabase: () => database });

    await expect(cache.resolve({
      authorized: true,
      mode: 'ONLINE',
      scope: scope('VIEWER'),
      kind: 'INBOX',
      query: { limit: 50 },
      fetch: async () => ({ items: [{
        ...ownRequest,
        allowedActions: [],
        assignee: { id: PRINCIPAL_ID, name: 'Private assignee' },
        costs: { total: 500 },
        unknownServerField: 'must-never-persist',
      }] }),
    })).rejects.toBeDefined();

    expect(database.row).toBeNull();
    expect(database.calls.some((call) => call.startsWith('run:'))).toBe(false);
  });
});
