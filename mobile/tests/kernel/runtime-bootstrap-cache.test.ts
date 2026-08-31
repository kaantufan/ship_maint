import { DatabaseSync } from 'node:sqlite';
import type { MobileBootstrapV2Response } from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import { loadCachedAssignedWork } from '@/features/work-execution';
import { DeviceLeaseManager } from '@/runtime/deviceLeaseManager';
import {
  loadBootstrapCache,
  persistBootstrapCache,
  quarantineBootstrapCache,
} from '@/runtime/bootstrapCache';
import { loadOfflineAuthorizationContext } from '@/sync/authorization';

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
  deviceId: '00000000-0000-4000-8000-000000000004',
  leaseId: '00000000-0000-4000-8000-000000000005',
};
const ACCESS_REVISION = 'a'.repeat(64);
const AUTHORIZATION_REVISION_A = 'wire-revision-a';
const AUTHORIZATION_REVISION_B = 'wire-revision-b';
const fullAccess = {
  state: 'ACTIVE' as const,
  mode: 'FULL' as const,
  dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
  support: { email: null, url: null },
  checkoutEnabled: false as const,
};
const readOnlyAccess = {
  ...fullAccess,
  state: 'READ_ONLY_GRACE' as const,
  mode: 'READ_ONLY' as const,
  dates: { ...fullAccess.dates, readOnlyEndsAt: '2026-08-12T00:00:00.000Z' },
};

function bootstrap(
  accountAccess: typeof fullAccess | typeof readOnlyAccess = fullAccess,
  authorizationRevision = AUTHORIZATION_REVISION_A,
  leaseId = ids.leaseId,
): MobileBootstrapV2Response {
  const principal = {
    protocolVersion: 2,
    schemaVersion: 1,
    companyId: ids.companyId,
    principalId: ids.principalId,
    email: 'tech@example.com',
    displayName: 'Tech',
    role: 'TECHNICIAN' as const,
    assignedFacilityIds: [ids.facilityId],
    authzVersion: 7,
    issuedAt: '2026-08-05T00:00:00.000Z',
  };
  const base = {
    principal,
    facilities: [{
      id: ids.facilityId,
      name: 'Vessel A',
      manifest: {
        protocolVersion: 2,
        schemaVersion: 1,
        companyId: ids.companyId,
        facilityId: ids.facilityId,
        sector: 'MARITIME',
        capabilities: { WORK_ORDERS_READ: true },
        terminology: { asset: 'Equipment' },
        authzVersion: 7,
        issuedAt: '2026-08-05T00:00:00.000Z',
      },
    }],
    authorizationRevision,
    protocolSupport: { current: 2, minimum: 1, supported: [1, 2] },
    killSwitches: {
      mobileAccessDisabled: false,
      offlineWritesDisabled: accountAccess.mode !== 'FULL',
      pushRegistrationDisabled: false,
      pushDeliveryDisabled: false,
      fieldOperationsDisabled: false,
      realtimeDisabled: false,
    },
    deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
    offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
    accountAccess,
    accountAccessRevision: ACCESS_REVISION,
  };
  if (accountAccess.mode !== 'FULL') return { ...base, leases: [] };
  const lease = {
    protocolVersion: 2,
    schemaVersion: 1,
    leaseId,
    companyId: ids.companyId,
    principalId: ids.principalId,
    facilityId: ids.facilityId,
    deviceId: ids.deviceId,
    authzVersion: 7,
    issuedAt: '2026-08-05T00:00:00.000Z',
    expiresAt: '2026-08-12T00:00:00.000Z',
    allowedOperationTypes: ['WORK_ORDER_START'],
  };
  return {
    ...base,
    leases: [{
      lease,
      leaseToken: 'signed-lease',
      authorizationRevision: base.authorizationRevision,
      accountAccess,
      accountAccessRevision: ACCESS_REVISION,
    }],
  };
}

class BootstrapDatabase implements SqlDatabase {
  runs: { sql: string; params: unknown[]; transaction: boolean }[] = [];
  transactions = 0;
  failCacheWrite = false;
  row: unknown = null;
  snapshot: unknown = null;
  leases: unknown[] = [];

  constructor(private readonly transaction = false) {}

  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    if (this.failCacheWrite && sql.includes('INSERT INTO runtime_bootstrap_cache')) throw new Error('PROCESS_KILLED');
    this.runs.push({ sql, params, transaction: this.transaction });
    if (sql.includes('INSERT INTO authorization_snapshot')) {
      this.snapshot = {
        company_id: params[0], principal_id: params[1], authz_version: params[2], role: params[3],
        snapshot_json: params[4], trusted_issued_at: params[5], received_monotonic_ms: params[6],
        account_access_mode: params[7], account_access_revision: params[8],
      };
    }
    if (sql.includes('INSERT INTO runtime_bootstrap_cache')) {
      this.row = {
        company_id: params[0], principal_id: params[1], authz_version: params[2], bootstrap_json: params[3],
        received_monotonic_ms: params[4], cached_at: params[5], quarantined_at: null,
        quarantine_reason: null, account_access_mode: params[6], account_access_revision: params[7],
      };
    }
    if (sql.includes('INSERT INTO offline_lease')) {
      const next = {
        lease_id: params[0], company_id: params[1], principal_id: params[2], facility_id: params[3],
        device_id: params[4], authz_version: params[5], issued_at: params[6], expires_at: params[7],
        lease_token: params[8], allowed_operations_json: params[9], quarantined_at: null,
        account_access_revision: params[10],
      };
      this.leases = [
        ...this.leases.filter((lease) => (lease as { lease_id: string }).lease_id !== next.lease_id),
        next,
      ];
    }
    if (sql.includes('UPDATE runtime_bootstrap_cache SET quarantined_at=?,quarantine_reason=?')) {
      const current = this.row as { quarantined_at?: string | null; quarantine_reason?: string | null } | null;
      if (current) {
        current.quarantined_at = params[0];
        current.quarantine_reason = params[1];
      }
    }
    if (sql.includes('UPDATE offline_lease SET quarantined_at=?')) {
      this.leases = this.leases.map((lease) => ({
        ...(lease as Record<string, unknown>),
        quarantined_at: params[0],
      }));
    }
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string) {
    if (sql.includes('FROM runtime_bootstrap_cache')) return this.row as T | null;
    if (sql.includes('FROM authorization_snapshot')) return this.snapshot as T | null;
    if (sql.includes('SELECT count(*) AS count')) return { count: 0 } as T;
    if (sql.includes('FROM offline_lease')) return (this.leases[0] ?? null) as T | null;
    return this.row as T | null;
  }
  async getAllAsync<T>(sql: string) {
    if (sql.includes('FROM offline_lease')) {
      return this.leases.filter((lease) => (lease as { quarantined_at: string | null }).quarantined_at === null) as T[];
    }
    return [] as T[];
  }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    this.transactions += 1;
    const child = new BootstrapDatabase(true);
    child.row = this.row && typeof this.row === 'object' ? { ...(this.row as Record<string, unknown>) } : this.row;
    child.snapshot = this.snapshot && typeof this.snapshot === 'object'
      ? { ...(this.snapshot as Record<string, unknown>) } : this.snapshot;
    child.leases = this.leases.map((lease) => ({ ...(lease as Record<string, unknown>) }));
    child.failCacheWrite = this.failCacheWrite;
    await task(child);
    this.row = child.row;
    this.snapshot = child.snapshot;
    this.leases = child.leases;
    this.runs.push(...child.runs);
  }
  async closeAsync() {}
}

class RealSqliteDatabase implements SqlDatabase {
  private readonly connection = new DatabaseSync(':memory:');
  writesAreNoop = false;

  async execAsync(sql: string) { this.connection.exec(sql); }
  async runAsync(sql: string, ...params: any[]) {
    if (this.writesAreNoop) return { changes: 1, lastInsertRowId: 0 };
    const result = this.connection.prepare(sql).run(...params);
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
  async closeAsync() { this.connection.close(); }
}

async function seedCandidatePartition(database: RealSqliteDatabase): Promise<void> {
  const states = ['CACHED', 'APPLIED', 'REJECTED', 'CONFLICT', 'LOCAL_DRAFT', 'FROZEN'];
  for (const [index, syncState] of states.entries()) {
    const localId = `00000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`;
    await database.runAsync(
      `INSERT INTO work_item(
        company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
        tombstone,sync_state,quarantine_reason,payload_json,updated_at
      ) VALUES (?,?,?,?,?,?,?, ?,0,?,?,?,?)`,
      ids.companyId, ids.principalId, 7, ids.facilityId, localId, localId, '1', '1',
      syncState, syncState === 'FROZEN' ? 'AUTHORIZATION_MIGRATION_REQUIRED' : null,
      JSON.stringify({ status: syncState === 'LOCAL_DRAFT' ? 'LOCAL_DRAFT' : syncState }),
      '2026-08-05T00:00:00.000Z',
    );
  }
  await database.runAsync(
    `INSERT INTO work_item(
      company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
      tombstone,sync_state,quarantine_reason,payload_json,updated_at
    ) VALUES (?,?,?,?,?,?,?, ?,0,'QUARANTINED','WORK_TERMINAL',?,?)`,
    ids.companyId, ids.principalId, 7, ids.facilityId,
    '00000000-0000-4000-8000-000000000099', '00000000-0000-4000-8000-000000000099', '1', '1',
    JSON.stringify({ status: 'QUARANTINED' }), '2026-08-05T00:00:00.000Z',
  );
  await database.runAsync(
    `INSERT INTO work_item(
      company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
      tombstone,sync_state,quarantine_reason,payload_json,updated_at
    ) VALUES (?,?,?,?,?,?,?, ?,0,'QUARANTINED','WORK_TERMINAL',?,?)`,
    ids.companyId, ids.principalId, 7, ids.facilityId,
    '00000000-0000-4000-8000-000000000098', '00000000-0000-4000-8000-000000000098', '1', '1',
    JSON.stringify({ status: 'LOCAL_DRAFT' }), '2026-08-05T00:00:00.000Z',
  );
  await database.runAsync(
    `INSERT INTO my_work_cursor(company_id,principal_id,authz_version,facility_id,cursor,updated_at)
     VALUES (?,?,?,?,?,?)`,
    ids.companyId, ids.principalId, 7, ids.facilityId, 'cursor-before', '2026-08-05T00:00:00.000Z',
  );
  await database.runAsync(
    `INSERT INTO work_selection(company_id,principal_id,authz_version,facility_id,selected_work_local_id,revision,updated_at)
     VALUES (?,?,?,?,?,?,?)`,
    ids.companyId, ids.principalId, 7, ids.facilityId,
    '00000000-0000-4000-8000-000000000010', 1, '2026-08-05T00:00:00.000Z',
  );
  await database.runAsync(
    `INSERT INTO field_projection_cache(
      company_id,principal_id,authz_version,facility_id,device_id,role,
      capability_fingerprint,projection_kind,query_hash,schema_version,payload_json,payload_hash,cached_at,
      invalidated_at,invalidation_reason
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ids.companyId, ids.principalId, 7, ids.facilityId, ids.deviceId, 'TECHNICIAN',
    'a'.repeat(64), 'REQUESTS', 'b'.repeat(64), 1, '{"requests":[]}', 'c'.repeat(64),
    '2026-08-05T00:00:00.000Z', null, null,
  );
}

describe('runtime bootstrap authority cache', () => {
  it('anchors the trusted clock to the newest validated lease before assigned-work authorization', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    const refreshedIssuedAt = '2026-08-05T00:01:00.000Z';
    const value = bootstrap();
    value.principal = { ...value.principal, issuedAt: '2026-08-05T00:00:00.000Z' };
    value.leases = value.leases.map((entry) => ({
      ...entry,
      lease: {
        ...entry.lease,
        issuedAt: refreshedIssuedAt,
        expiresAt: '2026-08-05T00:10:00.000Z',
      },
    }));

    await persistBootstrapCache({ database, bootstrap: value, receivedMonotonicMs: 100 });
    await expect(database.getFirstAsync<{ trusted_issued_at: string }>(
      'SELECT trusted_issued_at FROM authorization_snapshot WHERE company_id=? AND principal_id=?',
      ids.companyId, ids.principalId,
    )).resolves.toEqual({ trusted_issued_at: refreshedIssuedAt });
    const authorization = await loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 100,
      wallNow: () => Date.parse(refreshedIssuedAt),
    });
    const manager = new DeviceLeaseManager();
    expect(manager.status({
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: value.principal.authzVersion,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
    }, authorization)).toBe('VALID');

    const skewedAuthorization = await loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 100,
      wallNow: () => Date.parse(refreshedIssuedAt) + 5 * 60_000 + 1,
    });
    expect(manager.status({
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: value.principal.authzVersion,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
    }, skewedAuthorization)).toBe('AMBIGUOUS');
    await database.closeAsync();
  });

  it('commits snapshot, leases and bootstrap cache in one exclusive transaction', async () => {
    const database = new BootstrapDatabase();
    await persistBootstrapCache({ database, bootstrap: bootstrap(), receivedMonotonicMs: 100 });
    expect(database.transactions).toBe(1);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO authorization_snapshot'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO runtime_bootstrap_cache'))).toBe(true);
    expect(database.runs.every(({ transaction }) => transaction)).toBe(true);
  });

  it('rolls the entire authority graph back when the cache write crashes', async () => {
    const database = new BootstrapDatabase();
    database.failCacheWrite = true;
    await expect(persistBootstrapCache({ database, bootstrap: bootstrap(), receivedMonotonicMs: 100 }))
      .rejects.toThrow('PROCESS_KILLED');
    expect(database.transactions).toBe(1);
    expect(database.runs).toHaveLength(0);
  });

  it('rejects a resolved no-op writer when the previous authority graph remains durable', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 100 });
    database.writesAreNoop = true;

    await expect(persistBootstrapCache({
      database,
      bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_B),
      receivedMonotonicMs: 200,
    })).rejects.toThrow('MOBILE_AUTHORITY_PERSISTENCE_FAILED');
    await expect(database.getFirstAsync<{ authorizationRevision: string }>(
      `SELECT json_extract(bootstrap_json,'$.authorizationRevision') AS authorizationRevision
       FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
      ids.companyId, ids.principalId,
    )).resolves.toEqual({ authorizationRevision: AUTHORIZATION_REVISION_A });
    await database.closeAsync();
  });

  it('rejects a resolved no-op writer when the candidate graph is missing entirely', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    database.writesAreNoop = true;

    await expect(persistBootstrapCache({
      database,
      bootstrap: bootstrap(),
      receivedMonotonicMs: 100,
    })).rejects.toThrow('MOBILE_AUTHORITY_PERSISTENCE_FAILED');
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT count(*) AS count FROM authorization_snapshot WHERE company_id=? AND principal_id=?',
      ids.companyId, ids.principalId,
    )).resolves.toEqual({ count: 0 });
    await database.closeAsync();
  });

  it('rejects a resolved no-op writer when an active lease token remains mismatched', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(), receivedMonotonicMs: 100 });
    await database.runAsync('UPDATE offline_lease SET lease_token=? WHERE lease_id=?', 'stale-token', ids.leaseId);
    database.writesAreNoop = true;

    await expect(persistBootstrapCache({
      database,
      bootstrap: bootstrap(),
      receivedMonotonicMs: 200,
    })).rejects.toThrow('MOBILE_AUTHORITY_PERSISTENCE_FAILED');
    await database.closeAsync();
  });

  it.each([fullAccess, readOnlyAccess])('loads a coherent strict v2 %s cache after relaunch', async (access) => {
    const value = bootstrap(access);
    const database = new BootstrapDatabase();
    database.row = {
      bootstrap_json: JSON.stringify(value),
      received_monotonic_ms: 100,
      cached_at: '2026-08-05T00:00:00.100Z',
      quarantined_at: null,
      account_access_mode: access.mode,
      account_access_revision: ACCESS_REVISION,
    };
    await expect(loadBootstrapCache({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      wallNow: () => Date.parse('2026-08-05T00:00:00.100Z'),
    })).resolves.toMatchObject({ bootstrap: { accountAccess: access, accountAccessRevision: ACCESS_REVISION } });
  });

  it('quarantines a cache whose durable authority revision disagrees with its body', async () => {
    const value = bootstrap();
    const database = new BootstrapDatabase();
    database.row = {
      bootstrap_json: JSON.stringify(value),
      received_monotonic_ms: 100,
      cached_at: '2026-08-05T00:00:00.100Z',
      quarantined_at: null,
      account_access_mode: 'FULL',
      account_access_revision: 'b'.repeat(64),
    };
    await expect(loadBootstrapCache({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      wallNow: () => Date.parse('2026-08-05T00:00:00.100Z'),
    })).resolves.toBeNull();
    expect(database.runs.some(({ sql, params }) => sql.includes('runtime_bootstrap_cache SET quarantined_at=')
      && params.includes('BOOTSTRAP_CACHE_AUTHORITY_MISMATCH'))).toBe(true);
  });

  it('quarantines writable state without deleting cached read projections', async () => {
    const database = new BootstrapDatabase();
    await quarantineBootstrapCache(database, ids.companyId, ids.principalId, 'AUTHORITY_INVALID');
    const sql = database.runs.map((entry) => entry.sql).join('\n');
    expect(sql).toContain("work_item SET sync_state='FROZEN'");
    expect(sql).toContain("sync_state<>'CACHED'");
    expect(sql).toContain('evidence_upload_attempt SET quarantined_at=');
    expect(sql).not.toContain('DELETE FROM');
  });

  it('retires a colliding candidate wire partition when only full authorizationRevision changes', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 100 });
    await seedCandidatePartition(database);

    await persistBootstrapCache({
      database,
      bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_B, '00000000-0000-4000-8000-000000000099'),
      receivedMonotonicMs: 200,
    });

    const rows = await database.getAllAsync<{
      sync_state: string;
      tombstone: number;
      quarantine_reason: string | null;
      payload_json: string;
    }>(
      'SELECT sync_state,tombstone,quarantine_reason,payload_json FROM work_item ORDER BY local_id',
    );
    expect(rows).toHaveLength(8);
    const loaderVisible = rows.filter((row) => row.sync_state !== 'FROZEN'
      && !(row.sync_state === 'QUARANTINED' && row.quarantine_reason === 'WORK_TERMINAL'
        && !['CONFLICT', 'REJECTED', 'QUARANTINED'].includes(
          (JSON.parse(row.payload_json) as { status?: string }).status ?? '',
        )));
    expect(loaderVisible.every((row) => row.tombstone === 1)).toBe(true);
    expect(loaderVisible
      .every((row) => row.quarantine_reason === 'AUTHORIZATION_REVISION_CHANGED')).toBe(true);
    expect(rows.find((row) => row.sync_state === 'FROZEN')).toMatchObject({
      tombstone: 0,
      quarantine_reason: 'AUTHORIZATION_MIGRATION_REQUIRED',
    });
    expect(rows.find((row) => row.payload_json.includes('LOCAL_DRAFT') && row.sync_state === 'QUARANTINED'))
      .toMatchObject({ tombstone: 0, quarantine_reason: 'WORK_TERMINAL' });
    await expect(loadCachedAssignedWork({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: 7,
      facilityId: ids.facilityId,
    })).resolves.toEqual([]);
    expect(rows.find((row) => row.sync_state === 'CACHED')?.sync_state).toBe('CACHED');
    await expect(database.getFirstAsync<{ cursor: string | null }>(
      'SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?',
      ids.companyId, ids.principalId, 7, ids.facilityId,
    )).resolves.toEqual({ cursor: null });
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT count(*) AS count FROM work_selection WHERE company_id=? AND principal_id=? AND authz_version=?',
      ids.companyId, ids.principalId, 7,
    )).resolves.toEqual({ count: 0 });
    await expect(database.getFirstAsync<{ invalidated_at: string | null; invalidation_reason: string | null }>(
      `SELECT invalidated_at,invalidation_reason FROM field_projection_cache
       WHERE company_id=? AND principal_id=? AND authz_version=?`,
      ids.companyId, ids.principalId, 7,
    )).resolves.toMatchObject({ invalidated_at: expect.any(String), invalidation_reason: 'AUTHORIZATION_REVISION_CHANGED' });
    await database.closeAsync();
  });

  it('fails closed when a full-revision bootstrap reuses a quarantined lease id', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 100 });

    await expect(persistBootstrapCache({
      database,
      bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_B),
      receivedMonotonicMs: 200,
    })).rejects.toThrow('OFFLINE_LEASE_MONOTONIC_QUARANTINE');
    await expect(database.getFirstAsync<{
      lease_token: string;
      quarantined_at: string | null;
    }>('SELECT lease_token,quarantined_at FROM offline_lease WHERE lease_id=?', ids.leaseId))
      .resolves.toMatchObject({ lease_token: 'signed-lease', quarantined_at: expect.any(String) });
    await expect(database.getFirstAsync<{ quarantine_reason: string | null }>(
      'SELECT quarantine_reason FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?',
      ids.companyId, ids.principalId,
    )).resolves.toEqual({ quarantine_reason: 'OFFLINE_LEASE_MONOTONIC_QUARANTINE' });
    await expect(loadBootstrapCache({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      wallNow: () => Date.parse('2026-08-05T00:00:00.200Z'),
    })).resolves.toBeNull();
    await database.closeAsync();
  });

  it('preserves loader-visible candidate rows, cursor, selection, and field cache for the exact same full revision', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 100 });
    await seedCandidatePartition(database);

    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 200 });

    const cached = await database.getAllAsync<{ tombstone: number }>('SELECT tombstone FROM work_item');
    expect(cached).toHaveLength(8);
    expect(cached.every((row) => row.tombstone === 0)).toBe(true);
    await expect(database.getFirstAsync<{ cursor: string | null }>(
      'SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?',
      ids.companyId, ids.principalId, 7, ids.facilityId,
    )).resolves.toEqual({ cursor: 'cursor-before' });
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT count(*) AS count FROM work_selection WHERE company_id=? AND principal_id=? AND authz_version=?',
      ids.companyId, ids.principalId, 7,
    )).resolves.toEqual({ count: 1 });
    await expect(database.getFirstAsync<{ invalidated_at: string | null }>(
      `SELECT invalidated_at FROM field_projection_cache
       WHERE company_id=? AND principal_id=? AND authz_version=?`,
      ids.companyId, ids.principalId, 7,
    )).resolves.toEqual({ invalidated_at: null });
    await database.closeAsync();
  });

  it.each([
    ['account access mode', 'account_access_mode', 'READ_ONLY'],
    ['account access revision', 'account_access_revision', 'b'.repeat(64)],
  ])('retires the candidate partition when durable %s disagrees with the cached bootstrap body', async (
    _label,
    column,
    value,
  ) => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 100 });
    await seedCandidatePartition(database);
    await database.runAsync(
      `UPDATE runtime_bootstrap_cache SET ${column}=? WHERE company_id=? AND principal_id=?`,
      value, ids.companyId, ids.principalId,
    );

    await persistBootstrapCache({
      database,
      bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A, '00000000-0000-4000-8000-000000000098'),
      receivedMonotonicMs: 200,
    });

    await expect(database.getFirstAsync<{ tombstone: number }>(
      'SELECT tombstone FROM work_item WHERE sync_state=?', 'CACHED',
    )).resolves.toEqual({ tombstone: 1 });
    await expect(database.getFirstAsync<{ cursor: string | null }>(
      'SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?',
      ids.companyId, ids.principalId, 7, ids.facilityId,
    )).resolves.toEqual({ cursor: null });
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT count(*) AS count FROM work_selection WHERE company_id=? AND principal_id=? AND authz_version=?',
      ids.companyId, ids.principalId, 7,
    )).resolves.toEqual({ count: 0 });
    await expect(loadCachedAssignedWork({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: 7,
      facilityId: ids.facilityId,
    })).resolves.toEqual([]);
    await database.closeAsync();
  });

  it.each([
    ['role', (value: MobileBootstrapV2Response) => ({
      ...value,
      principal: { ...value.principal, role: 'VIEWER' as const },
    })],
    ['mobile read kill-switch', (value: MobileBootstrapV2Response) => ({
      ...value,
      killSwitches: { ...value.killSwitches, mobileAccessDisabled: true },
    })],
    ['field read kill-switch', (value: MobileBootstrapV2Response) => ({
      ...value,
      killSwitches: { ...value.killSwitches, fieldOperationsDisabled: true },
    })],
  ])('retires the candidate partition when the same revision carries a changed %s graph', async (_label, mutate) => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(), receivedMonotonicMs: 100 });
    await seedCandidatePartition(database);

    const candidate = mutate(bootstrap());
    candidate.leases = candidate.leases.map((entry) => ({
      ...entry,
      lease: { ...entry.lease, leaseId: '00000000-0000-4000-8000-000000000098' },
    }));
    await persistBootstrapCache({ database, bootstrap: candidate, receivedMonotonicMs: 200 });

    const rows = await database.getAllAsync<{
      sync_state: string;
      tombstone: number;
      quarantine_reason: string | null;
      payload_json: string;
    }>('SELECT sync_state,tombstone,quarantine_reason,payload_json FROM work_item');
    expect(rows.filter((row) => row.sync_state !== 'FROZEN'
      && !(row.sync_state === 'QUARANTINED' && row.quarantine_reason === 'WORK_TERMINAL'
        && !['CONFLICT', 'REJECTED', 'QUARANTINED'].includes(
          (JSON.parse(row.payload_json) as { status?: string }).status ?? '',
        ))).every((row) => row.tombstone === 1)).toBe(true);
    expect(rows.find((row) => row.sync_state === 'FROZEN')?.tombstone).toBe(0);
    await database.closeAsync();
  });

  it('preserves the same revision when only non-authorizing bootstrap metadata changes', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(), receivedMonotonicMs: 100 });
    await seedCandidatePartition(database);

    const candidate = bootstrap();
    candidate.facilities = candidate.facilities.map((facility) => ({
      ...facility,
      name: 'Renamed vessel',
      manifest: { ...facility.manifest, terminology: { asset: 'Machine' } },
    }));
    candidate.protocolSupport = { current: 3, minimum: 1, supported: [1, 2, 3] };
    candidate.offlineLeasePolicy = { defaultDays: 3, maximumDays: 14, requiresCurrentAuthorization: false };
    const updatedAccountAccess = {
      ...candidate.accountAccess,
      support: { email: 'support@example.com', url: 'https://support.example.com/' },
    } as typeof candidate.leases[number]['accountAccess'];
    candidate.accountAccess = updatedAccountAccess;
    candidate.leases = candidate.leases.map((entry) => ({
      ...entry,
      accountAccess: updatedAccountAccess,
    }));

    await persistBootstrapCache({ database, bootstrap: candidate, receivedMonotonicMs: 200 });

    const rows = await database.getAllAsync<{ tombstone: number }>('SELECT tombstone FROM work_item');
    expect(rows.every((row) => row.tombstone === 0)).toBe(true);
    await expect(database.getFirstAsync<{ cursor: string | null }>(
      'SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?',
      ids.companyId, ids.principalId, 7, ids.facilityId,
    )).resolves.toEqual({ cursor: 'cursor-before' });
    await database.closeAsync();
  });

  it('quarantines writes without retiring cached reads when only account access becomes read-only', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 100 });
    await seedCandidatePartition(database);

    await persistBootstrapCache({ database, bootstrap: bootstrap(readOnlyAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 200 });

    await expect(database.getFirstAsync<{ tombstone: number }>(
      'SELECT tombstone FROM work_item WHERE sync_state=?', 'CACHED',
    )).resolves.toEqual({ tombstone: 0 });
    await expect(database.getFirstAsync<{ cursor: string | null }>(
      'SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?',
      ids.companyId, ids.principalId, 7, ids.facilityId,
    )).resolves.toEqual({ cursor: 'cursor-before' });
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT count(*) AS count FROM work_selection WHERE company_id=? AND principal_id=? AND authz_version=?',
      ids.companyId, ids.principalId, 7,
    )).resolves.toEqual({ count: 1 });
    await expect(database.getFirstAsync<{ invalidated_at: string | null }>(
      'SELECT invalidated_at FROM field_projection_cache WHERE company_id=? AND principal_id=? AND authz_version=?',
      ids.companyId, ids.principalId, 7,
    )).resolves.toEqual({ invalidated_at: null });
    await database.closeAsync();
  });

  it('rolls back candidate cleanup when a cleanup statement fails', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await persistBootstrapCache({ database, bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_A), receivedMonotonicMs: 100 });
    await seedCandidatePartition(database);
    await database.execAsync(`CREATE TRIGGER cleanup_failure BEFORE UPDATE OF invalidated_at ON field_projection_cache
      BEGIN SELECT RAISE(ABORT, 'CLEANUP_FAILED'); END`);

    await expect(persistBootstrapCache({
      database,
      bootstrap: bootstrap(fullAccess, AUTHORIZATION_REVISION_B, '00000000-0000-4000-8000-000000000099'),
      receivedMonotonicMs: 200,
    })).rejects.toThrow('CLEANUP_FAILED');
    await expect(database.getFirstAsync<{ tombstone: number }>(
      'SELECT tombstone FROM work_item WHERE sync_state=?', 'CACHED',
    )).resolves.toEqual({ tombstone: 0 });
    await expect(database.getFirstAsync<{ cursor: string | null }>(
      'SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?',
      ids.companyId, ids.principalId, 7, ids.facilityId,
    )).resolves.toEqual({ cursor: 'cursor-before' });
    await expect(database.getFirstAsync<{ authorizationRevision: string }>(
      `SELECT json_extract(bootstrap_json,'$.authorizationRevision') AS authorizationRevision
       FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`, ids.companyId, ids.principalId,
    )).resolves.toEqual({ authorizationRevision: AUTHORIZATION_REVISION_A });
    await database.closeAsync();
  });
});
