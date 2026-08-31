import { MobileProtocolError, MobileTransportError } from '@/api/client';
import { VAULT_MIGRATIONS } from '@/db/migrations';
import type { SqlDatabase, SqlValue } from '@/db/types';
import { DatabaseSync } from 'node:sqlite';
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
    if (sql.includes('SET invalidated_at=') && params[1] === 'FIELD_PROJECTION_CACHE_INVALID') {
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

class RealProjectionDatabase implements SqlDatabase {
  readonly connection = new DatabaseSync(':memory:');
  writes = 0;
  afterRun: ((sql: string) => Promise<void> | void) | null = null;

  constructor() {
    for (const migrationId of [14, 15]) {
      const migration = VAULT_MIGRATIONS.find(({ id }) => id === migrationId);
      if (!migration) throw new Error(`MISSING_FIELD_PROJECTION_MIGRATION_${migrationId}`);
      for (const statement of migration.statements) this.connection.exec(statement);
    }
  }

  async execAsync(sql: string) { this.connection.exec(sql); }
  async runAsync(sql: string, ...params: any[]) {
    const result = this.connection.prepare(sql).run(...params);
    if (sql.includes('INSERT INTO field_projection_cache')) this.writes += 1;
    await this.afterRun?.(sql);
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  }
  async getFirstAsync<T>(sql: string, ...params: any[]) {
    return (this.connection.prepare(sql).get(...params) ?? null) as T | null;
  }
  async getAllAsync<T>(sql: string, ...params: any[]) {
    return this.connection.prepare(sql).all(...params) as T[];
  }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    this.connection.exec('BEGIN IMMEDIATE');
    try {
      await task(this);
      this.connection.exec('COMMIT');
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }
  rowCount(): number {
    return Number((this.connection.prepare('SELECT count(*) AS count FROM field_projection_cache').get() as { count: number }).count);
  }
  activeRowCount(): number {
    return Number((this.connection.prepare(
      'SELECT count(*) AS count FROM field_projection_cache WHERE invalidated_at IS NULL',
    ).get() as { count: number }).count);
  }
  async closeAsync() { this.connection.close(); }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function scope(role: FieldProjectionScope['role'] = 'REQUESTER'): FieldProjectionScope {
  return {
    companyId: COMPANY_ID,
    principalId: PRINCIPAL_ID,
    authzVersion: 7,
    authorizationRevision: 'wire-revision-a',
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
    expect(canonicalFieldCapabilityFingerprint({ ...base, authorizationRevision: 'wire-revision-b' })).not.toBe(fingerprint);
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
    const captureStorage = jest.fn(() => ({ database, identity: database }));
    const fetch = jest.fn(async () => ({ items: [] }));
    const cache = new FieldProjectionCache({ captureStorage });

    await expect(cache.resolve({
      authorized: false,
      mode: 'ONLINE',
      scope: scope(),
      kind: 'INBOX',
      query: { limit: 50 },
      fetch,
      isCurrent: () => false,
    })).resolves.toEqual({ state: 'FORBIDDEN', data: null, cachedAt: null });

    expect(fetch).not.toHaveBeenCalled();
    expect(captureStorage).not.toHaveBeenCalled();
    expect(database.calls).toEqual([]);
  });

  test('redacts requester inbox before SQLite and serves only the exact offline partition as STALE', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({
      captureStorage: () => ({ database, identity: database }),
      wallNow: () => Date.parse('2026-08-26T12:00:00.000Z'),
    });

    const online = await cache.resolve({
      authorized: true,
      mode: 'ONLINE',
      scope: scope('REQUESTER'),
      kind: 'INBOX',
      query: { limit: 50 },
      fetch: async () => ({ items: [ownRequest] }),
      isCurrent: (identity) => identity === database,
    });

    expect(online).toEqual({
      state: 'FRESH',
      data: { items: [{ ...ownRequest, allowedActions: [] }] },
      cachedAt: '2026-08-26T12:00:00.000Z',
    });
    expect(JSON.parse(database.row!.payload_json)).toEqual({ items: [{ ...ownRequest, allowedActions: [] }] });
    expect(database.row!.payload_json).not.toContain('WORK_ORDER');

    await expect(cache.resolve({
      authorized: true,
      mode: 'OFFLINE',
      scope: scope('REQUESTER'),
      kind: 'INBOX',
      query: { limit: 50 },
      isCurrent: (identity) => identity === database,
    })).resolves.toEqual({
      state: 'STALE',
      data: { items: [{ ...ownRequest, allowedActions: [] }] },
      cachedAt: '2026-08-26T12:00:00.000Z',
    });

    await expect(cache.resolve({
      authorized: true,
      mode: 'OFFLINE',
      scope: { ...scope('REQUESTER'), authzVersion: 8 },
      kind: 'INBOX',
      query: { limit: 50 },
      isCurrent: (identity) => identity === database,
    })).resolves.toEqual({ state: 'NONE', data: null, cachedAt: null });
  });

  test('treats a requester WORK_ORDER inbox item as a breach and persists nothing', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({ captureStorage: () => ({ database, identity: database }) });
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
      isCurrent: (identity) => identity === database,
    })).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_FIELD_PROJECTION_FORBIDDEN' }));
    expect(database.row).toBeNull();
    expect(database.calls.some((call) => call.startsWith('run:'))).toBe(false);
  });

  test('falls back only for ordinary transport failures and invalidates corrupt rows monotonically', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({
      captureStorage: () => ({ database, identity: database }),
      wallNow: () => 1_777_000_000_000,
    });
    await cache.resolve({
      authorized: true, mode: 'ONLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      fetch: async () => ({ items: [ownRequest] }),
      isCurrent: (identity) => identity === database,
    });

    await expect(cache.resolve({
      authorized: true, mode: 'ONLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      fetch: async () => { throw new MobileTransportError(); },
      isCurrent: (identity) => identity === database,
    })).resolves.toEqual(expect.objectContaining({ state: 'STALE' }));

    await expect(cache.resolve({
      authorized: true, mode: 'ONLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      fetch: async () => { throw new MobileProtocolError(); },
      isCurrent: (identity) => identity === database,
    })).rejects.toBeInstanceOf(MobileProtocolError);

    database.row!.payload_json = '{corrupt';
    await expect(cache.resolve({
      authorized: true, mode: 'OFFLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      isCurrent: (identity) => identity === database,
    })).resolves.toEqual({ state: 'NONE', data: null, cachedAt: null });
    const invalidatedAt = database.row!.invalidated_at;
    expect(invalidatedAt).not.toBeNull();
    await cache.resolve({
      authorized: true, mode: 'OFFLINE', scope: scope(), kind: 'INBOX', query: { limit: 50 },
      isCurrent: (identity) => identity === database,
    });
    expect(database.row!.invalidated_at).toBe(invalidatedAt);
  });

  test('rejects unknown, cost, and assignee fields before any payload reaches SQLite', async () => {
    const database = new ProjectionDatabase();
    const cache = new FieldProjectionCache({ captureStorage: () => ({ database, identity: database }) });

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
      isCurrent: (identity) => identity === database,
    })).rejects.toBeDefined();

    expect(database.row).toBeNull();
    expect(database.calls.some((call) => call.startsWith('run:'))).toBe(false);
  });

  test('rechecks exact authorization and captured vault identity in the post-redaction pre-persist gap', async () => {
    const oldVault = new ProjectionDatabase();
    const newVault = new ProjectionDatabase();
    const seamEntered = deferred();
    const releasePersistence = deferred();
    let persistenceCheckReached = false;
    let currentVault: ProjectionDatabase = oldVault;
    let currentScope = scope('TECHNICIAN');
    const cache = new FieldProjectionCache({
      captureStorage: () => ({ database: currentVault, identity: currentVault }),
      beforePersistenceCheck: async () => {
        persistenceCheckReached = true;
        seamEntered.resolve();
        await releasePersistence.promise;
      },
    } as never);

    const fetchReturned = deferred();
    const pending = cache.resolve({
      authorized: true,
      mode: 'ONLINE',
      scope: currentScope,
      kind: 'ASSETS',
      query: { limit: 20, search: 'pump' },
      fetch: async () => {
        fetchReturned.resolve();
        return { assets: [] };
      },
      isCurrent: (identity: unknown) => identity === currentVault
        && currentScope.authzVersion === 7,
    } as never);

    await fetchReturned.promise;
    await Promise.resolve();
    expect(persistenceCheckReached).toBe(true);
    await seamEntered.promise;
    currentVault = newVault;
    currentScope = { ...currentScope, authzVersion: 8 };
    releasePersistence.resolve();

    await expect(pending).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_AUTHORIZATION_CHANGED' }));
    expect(oldVault.calls.some((call) => call.includes('INSERT INTO field_projection_cache'))).toBe(false);
    expect(newVault.calls.some((call) => call.includes('INSERT INTO field_projection_cache'))).toBe(false);
  });

  test('rolls back a queued INSERT when scope and vault change before the mutation resolves', async () => {
    const oldVault = new RealProjectionDatabase();
    const newVault = new RealProjectionDatabase();
    let currentVault = oldVault;
    let currentScope = scope('TECHNICIAN');
    oldVault.afterRun = async (sql) => {
      if (!sql.includes('INSERT INTO field_projection_cache')) return;
      currentVault = newVault;
      currentScope = { ...currentScope, authzVersion: 8 };
    };
    const cache = new FieldProjectionCache({
      captureStorage: () => ({ database: currentVault, identity: currentVault }),
    });

    await expect(cache.resolve({
      authorized: true,
      mode: 'ONLINE',
      scope: currentScope,
      kind: 'ASSETS',
      query: { limit: 20, search: 'pump' },
      fetch: async () => ({ assets: [] }),
      isCurrent: (identity) => identity === currentVault && currentScope.authzVersion === 7,
    })).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_AUTHORIZATION_CHANGED' }));

    expect(oldVault.rowCount()).toBe(0);
    expect(newVault.rowCount()).toBe(0);
    await oldVault.closeAsync();
    await newVault.closeAsync();
  });

  test('rolls back authority retirement when scope and vault change before the UPDATE resolves', async () => {
    const oldVault = new RealProjectionDatabase();
    const newVault = new RealProjectionDatabase();
    let currentVault = oldVault;
    let currentScope = scope('TECHNICIAN');
    const cache = new FieldProjectionCache({
      captureStorage: () => ({ database: currentVault, identity: currentVault }),
    });
    await cache.resolve({
      authorized: true,
      mode: 'ONLINE',
      scope: currentScope,
      kind: 'ASSETS',
      query: { limit: 20, search: 'pump' },
      fetch: async () => ({ assets: [] }),
      isCurrent: (identity) => identity === currentVault && currentScope.authzVersion === 7,
    });
    currentScope = { ...currentScope, authzVersion: 8 };
    oldVault.afterRun = async (sql) => {
      if (!sql.includes('company_id<>? OR principal_id<>?')) return;
      currentVault = newVault;
      currentScope = { ...currentScope, authzVersion: 9 };
    };

    await expect(cache.resolve({
      authorized: true,
      mode: 'OFFLINE',
      scope: { ...currentScope, authzVersion: 8 },
      kind: 'ASSETS',
      query: { limit: 20, search: 'pump' },
      isCurrent: (identity) => identity === currentVault && currentScope.authzVersion === 8,
    })).rejects.toEqual(expect.objectContaining({ code: 'MOBILE_AUTHORIZATION_CHANGED' }));

    expect(oldVault.rowCount()).toBe(1);
    expect(oldVault.activeRowCount()).toBe(1);
    expect(newVault.rowCount()).toBe(0);
    await oldVault.closeAsync();
    await newVault.closeAsync();
  });

  test.each([
    ['authzVersion', (value: FieldProjectionScope) => ({ ...value, authzVersion: 8 })],
    ['authorization revision', (value: FieldProjectionScope) => ({ ...value, authorizationRevision: 'wire-revision-b' })],
    ['role', (value: FieldProjectionScope) => ({ ...value, role: 'MANAGER' as const })],
    ['device', (value: FieldProjectionScope) => ({ ...value, deviceId: `${DEVICE_ID}-replacement` })],
    ['capabilities', (value: FieldProjectionScope) => ({
      ...value,
      capabilities: { ...value.capabilities, 'inventory.read': true },
    })],
  ] as const)('durably retires prior %s authority partitions across cache relaunches', async (_dimension, transition) => {
    const database = new RealProjectionDatabase();
    const original = scope('TECHNICIAN');
    const firstCache = new FieldProjectionCache({ captureStorage: () => ({ database, identity: database }) });
    await firstCache.resolve({
      authorized: true, mode: 'ONLINE', scope: original, kind: 'ASSETS', query: { limit: 20, search: '' },
      fetch: async () => ({ assets: [] }),
      isCurrent: (identity) => identity === database,
    });

    const relaunchedCache = new FieldProjectionCache({ captureStorage: () => ({ database, identity: database }) });
    await relaunchedCache.resolve({
      authorized: true, mode: 'OFFLINE', scope: transition(original), kind: 'ASSETS', query: { limit: 20, search: '' },
      isCurrent: (identity) => identity === database,
    });

    await expect(relaunchedCache.resolve({
      authorized: true, mode: 'OFFLINE', scope: original, kind: 'ASSETS', query: { limit: 20, search: '' },
      isCurrent: (identity) => identity === database,
    })).resolves.toEqual({ state: 'NONE', data: null, cachedAt: null });
    await database.closeAsync();
  });

  test('preserves old facility rows across a pure same-authority facility switch', async () => {
    const database = new RealProjectionDatabase();
    const facilityA = scope('TECHNICIAN');
    const facilityB = { ...facilityA, facilityId: '00000000-0000-4000-8000-000000000099' };
    const firstCache = new FieldProjectionCache({ captureStorage: () => ({ database, identity: database }) });
    await firstCache.resolve({
      authorized: true, mode: 'ONLINE', scope: facilityA, kind: 'ASSETS', query: { limit: 20, search: '' },
      fetch: async () => ({ assets: [] }),
      isCurrent: (identity) => identity === database,
    });

    const relaunchedCache = new FieldProjectionCache({ captureStorage: () => ({ database, identity: database }) });
    await relaunchedCache.resolve({
      authorized: true, mode: 'OFFLINE', scope: facilityB, kind: 'ASSETS', query: { limit: 20, search: '' },
      isCurrent: (identity) => identity === database,
    });
    await expect(relaunchedCache.resolve({
      authorized: true, mode: 'OFFLINE', scope: facilityA, kind: 'ASSETS', query: { limit: 20, search: '' },
      isCurrent: (identity) => identity === database,
    })).resolves.toEqual(expect.objectContaining({ state: 'STALE' }));
    await database.closeAsync();
  });
});
