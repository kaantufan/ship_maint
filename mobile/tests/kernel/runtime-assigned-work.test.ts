import { DatabaseSync } from 'node:sqlite';
import type { MobileChangePage } from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import {
  loadCachedAssignedWork,
  loadDurableWorkDrafts,
  persistWorkDraft,
  restoreWorkDraft,
  startDraft,
} from '@/features/work-execution';
import { applyAssignedWorkPage, AssignedWorkPuller } from '@/runtime/assignedWork';

class AssignedWorkDatabase implements SqlDatabase {
  cursor: string | null = null;
  writes: { sql: string; params: unknown[] }[] = [];
  reads: { sql: string; params: unknown[] }[] = [];
  cachedPayload: Record<string, unknown> | null = null;
  blockQuarantinedWorkPersistence = false;
  cachedRows: {
    local_id: string;
    payload_json: string;
    sync_state?: string;
    quarantine_reason?: string | null;
  }[] = [];
  private transactionGate: { started: () => void; release: Promise<void> } | null = null;

  deferNextTransaction(): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.transactionGate = { started, release: releasePromise };
    return { started: startedPromise, release };
  }

  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    this.writes.push({ sql, params });
    if (sql.includes('INSERT INTO work_item') && this.blockQuarantinedWorkPersistence) {
      return { changes: 0, lastInsertRowId: 0 };
    }
    if (sql.includes('INSERT INTO work_item')) this.cachedPayload = JSON.parse(params[8]);
    if (sql.includes('INSERT INTO my_work_cursor')) this.cursor = params[4];
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string, ...params: any[]) {
    this.reads.push({ sql, params });
    if (sql.includes('FROM runtime_bootstrap_cache')) {
      return {
        company_id: ids.companyId,
        principal_id: ids.principalId,
        authz_version: ids.authzVersion,
        bootstrap_json: JSON.stringify(bootstrapAuthority()),
        quarantined_at: null,
        account_access_mode: 'FULL',
        account_access_revision: 'a'.repeat(64),
      } as T;
    }
    if (sql.includes('FROM my_work_cursor')) return (this.cursor === null ? null : { cursor: this.cursor }) as T | null;
    if (sql.includes('FROM work_item')) {
      const row = this.cachedRows.find(({ local_id }) => local_id === params[4]);
      if (row) {
        const terminalEvidence = row.sync_state === 'QUARANTINED'
          && row.quarantine_reason === 'WORK_TERMINAL'
          && ['CONFLICT', 'REJECTED', 'QUARANTINED'].includes(
            (JSON.parse(row.payload_json) as { status?: string }).status ?? '',
          );
        if (row.sync_state !== 'QUARANTINED' && row.sync_state !== 'FROZEN' || terminalEvidence) {
          return { payload_json: row.payload_json } as T;
        }
      }
    }
    return null;
  }
  async getAllAsync<T>(sql: string, ...params: any[]) {
    this.reads.push({ sql, params });
    if (sql.includes('FROM work_item')) {
      return this.cachedRows.filter((row) => {
        if (row.sync_state !== 'QUARANTINED' && row.sync_state !== 'FROZEN') return true;
        if (row.sync_state !== 'QUARANTINED' || row.quarantine_reason !== 'WORK_TERMINAL') return false;
        const status = (JSON.parse(row.payload_json) as { status?: string }).status;
        return status === 'CONFLICT' || status === 'REJECTED' || status === 'QUARANTINED';
      }) as T[];
    }
    return [] as T[];
  }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    const snapshot = {
      cursor: this.cursor,
      writes: this.writes.slice(),
      cachedPayload: this.cachedPayload,
    };
    try {
      if (this.transactionGate) {
        const gate = this.transactionGate;
        this.transactionGate = null;
        gate.started();
        await gate.release;
      }
      await task(this);
    } catch (error) {
      this.cursor = snapshot.cursor;
      this.writes = snapshot.writes;
      this.cachedPayload = snapshot.cachedPayload;
      throw error;
    }
  }
  async closeAsync() {}
}

class RealAssignedWorkDatabase implements SqlDatabase {
  private readonly connection = new DatabaseSync(':memory:');

  async execAsync(sql: string) { this.connection.exec(sql); }
  async runAsync(sql: string, ...params: any[]) {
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

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 9,
  facilityId: '00000000-0000-4000-8000-000000000003',
  workOrderId: '00000000-0000-4000-8000-000000000004',
  changeId: '00000000-0000-4000-8000-000000000005',
  checklistId: '00000000-0000-4000-8000-000000000006',
  partId: '00000000-0000-4000-8000-000000000007',
};
const AUTHORIZATION_REVISION = 'wire-revision-a';

function bootstrapAuthority() {
  return {
    principal: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId: ids.companyId,
      principalId: ids.principalId,
      email: 'tech@example.com',
      displayName: 'Tech',
      role: 'TECHNICIAN' as const,
      assignedFacilityIds: [ids.facilityId],
      authzVersion: ids.authzVersion,
      issuedAt: '2026-08-05T00:00:00.000Z',
    },
    facilities: [{
      id: ids.facilityId,
      name: 'Vessel A',
      manifest: {
        protocolVersion: 2,
        schemaVersion: 1,
        companyId: ids.companyId,
        facilityId: ids.facilityId,
        sector: 'MARITIME' as const,
        capabilities: { 'work-orders.read': true },
        terminology: { asset: 'Equipment' },
        authzVersion: ids.authzVersion,
        issuedAt: '2026-08-05T00:00:00.000Z',
      },
    }],
    authorizationRevision: AUTHORIZATION_REVISION,
    protocolSupport: { current: 2, minimum: 1, supported: [1, 2] },
    killSwitches: {
      mobileAccessDisabled: false,
      offlineWritesDisabled: false,
      pushRegistrationDisabled: false,
      pushDeliveryDisabled: false,
      fieldOperationsDisabled: false,
      realtimeDisabled: false,
    },
    deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
    offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
    accountAccess: {
      state: 'ACTIVE' as const,
      mode: 'FULL' as const,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
      checkoutEnabled: false as const,
    },
    accountAccessRevision: 'a'.repeat(64),
    leases: [],
  };
}

function page(overrides: Record<string, unknown> = {}): MobileChangePage {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    cursor: null,
    nextCursor: 'opaque-next-cursor',
    changes: [{
      sequence: '1',
      changeId: ids.changeId,
      companyId: ids.companyId,
      facilityId: ids.facilityId,
      entityType: 'WorkOrder',
      entityId: ids.workOrderId,
      serverVersion: '7',
      tombstone: false,
      changedAt: '2026-08-05T00:00:00.000Z',
      payload: {
        snapshot: true,
        projection: 'ASSIGNED_WORK',
        companyId: ids.companyId,
        principalId: ids.principalId,
        facilityId: ids.facilityId,
        workOrderId: ids.workOrderId,
        baseVersion: '7',
        title: 'Inspect server-projected pump',
        assetName: 'Pump P-01',
        checklistItems: [{
          id: ids.checklistId,
          description: 'Verify safety isolation',
          isCompleted: false,
          sortOrder: 10,
        }],
        meteredPartId: ids.partId,
        expectedVersion: 4,
        updatedAt: '2026-08-05T00:00:00.000Z',
        authzVersion: 9,
        ...overrides,
      },
    }],
  };
}

async function seedBootstrapCache(database: RealAssignedWorkDatabase): Promise<void> {
  await database.runAsync(
    `INSERT INTO runtime_bootstrap_cache(
      company_id,principal_id,authz_version,bootstrap_json,received_monotonic_ms,cached_at,
      quarantined_at,quarantine_reason,account_access_mode,account_access_revision
    ) VALUES (?,?,?,?,?,?,NULL,NULL,?,?)`,
    ids.companyId, ids.principalId, ids.authzVersion, JSON.stringify(bootstrapAuthority()), 100,
    '2026-08-05T00:00:00.000Z', 'FULL', 'a'.repeat(64),
  );
}

async function seedWorkRow(
  database: RealAssignedWorkDatabase,
  syncState: string,
  tombstone: number,
  payload: string,
): Promise<void> {
  await database.runAsync(
    `INSERT INTO work_item(
      company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
      tombstone,sync_state,quarantine_reason,payload_json,updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.workOrderId, ids.workOrderId,
    '1', '1', tombstone, syncState, null, payload, '2026-08-05T00:00:00.000Z',
  );
}

describe('assigned-work production projection cache', () => {
  it('rolls back a stale assigned-work page when authority changes inside the cache transaction', async () => {
    const database = new AssignedWorkDatabase();
    const gate = database.deferNextTransaction();
    let current = true;
    const flight = applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
      isRuntimeCurrent: () => current,
    });

    await gate.started;
    current = false;
    gate.release();

    await expect(flight).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(database.cachedPayload).toBeNull();
    expect(database.cursor).toBeNull();
    expect(database.writes).toEqual([]);
  });

  it('rejects a page from a different full authorization revision before any cache write', async () => {
    const database = new AssignedWorkDatabase();

    await expect(applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      authorizationRevision: 'wire-revision-b',
      page: page(),
    })).rejects.toThrow('MY_WORK_AUTHORIZATION_STALE');

    expect(database.cachedPayload).toBeNull();
    expect(database.cursor).toBeNull();
    expect(database.writes).toEqual([]);
  });

  it('accepts the transport pagination hint without weakening the strict wire-page schema', async () => {
    const database = new AssignedWorkDatabase();
    const api = {
      myWork: jest.fn(async () => ({ ...page(), hasMore: false })),
    };

    const outcome = await new AssignedWorkPuller(database, api).pull({
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
      authorizationRevision: AUTHORIZATION_REVISION,
    });

    expect(outcome).toEqual({ cached: 1, unavailable: 0, nextCursor: 'opaque-next-cursor' });
    expect(api.myWork).toHaveBeenCalledTimes(1);
    expect(database.cachedPayload).toMatchObject({ workOrderId: ids.workOrderId });
  });

  it('keeps priority, due date and the last meter reading offline through the cache and an active draft', async () => {
    const database = new RealAssignedWorkDatabase();
    await migrateVault(database);
    await seedBootstrapCache(database);
    const scope = {
      database, companyId: ids.companyId, principalId: ids.principalId,
      authzVersion: ids.authzVersion, facilityId: ids.facilityId,
    };
    await applyAssignedWorkPage({
      ...scope,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page({ priority: 'HIGH', dueDate: '2026-08-07T00:00:00.000Z', meterReading: 1250.5, meterUnit: 'HOURS' }),
    });
    const facts = { priority: 'HIGH', dueDate: '2026-08-07T00:00:00.000Z', meterReading: 1250.5, meterUnit: 'HOURS' };
    const [cached] = await loadCachedAssignedWork(scope);
    expect(cached).toMatchObject(facts);

    const draft = startDraft(cached!, '2026-08-05T01:00:00.000Z');
    expect(draft).toMatchObject(facts);
    await persistWorkDraft(database, draft, undefined, { syncState: 'CACHED', baseVersion: '7', updatedAt: cached!.updatedAt });
    const [fromDraft] = await loadCachedAssignedWork(scope);
    expect(fromDraft).toMatchObject(facts);
    await database.closeAsync();
  });

  it('still loads work cached before the snapshot carried priority, due date and meter facts', async () => {
    const database = new RealAssignedWorkDatabase();
    await migrateVault(database);
    await seedBootstrapCache(database);
    const scope = {
      database, companyId: ids.companyId, principalId: ids.principalId,
      authzVersion: ids.authzVersion, facilityId: ids.facilityId,
    };
    await applyAssignedWorkPage({ ...scope, authorizationRevision: AUTHORIZATION_REVISION, page: page() });
    const [cached] = await loadCachedAssignedWork(scope);
    expect(cached).toMatchObject({ workOrderId: ids.workOrderId });
    for (const key of ['priority', 'dueDate', 'meterReading', 'meterUnit']) expect(cached).not.toHaveProperty(key);
    await database.closeAsync();
  });

  it('reopens only CACHED tombstones and preserves active local drafts', async () => {
    const database = new RealAssignedWorkDatabase();
    await migrateVault(database);
    await seedBootstrapCache(database);
    await seedWorkRow(database, 'CACHED', 1, JSON.stringify({ old: 'cached' }));

    await expect(applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
    })).resolves.toMatchObject({ cached: 1 });
    await expect(database.getFirstAsync<{ tombstone: number; sync_state: string }>(
      'SELECT tombstone,sync_state FROM work_item WHERE local_id=?', ids.workOrderId,
    )).resolves.toEqual({ tombstone: 0, sync_state: 'CACHED' });

    await database.runAsync(
      `UPDATE work_item SET sync_state='LOCAL_DRAFT',tombstone=0,payload_json=?
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      '{"draft":"must-preserve"}', ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.workOrderId,
    );
    await database.runAsync(
      `UPDATE my_work_cursor SET cursor=NULL WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId,
    );
    await applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
    });
    await expect(database.getFirstAsync<{ tombstone: number; sync_state: string; payload_json: string }>(
      'SELECT tombstone,sync_state,payload_json FROM work_item WHERE local_id=?', ids.workOrderId,
    )).resolves.toEqual({ tombstone: 0, sync_state: 'LOCAL_DRAFT', payload_json: '{"draft":"must-preserve"}' });

    await database.runAsync(
      `UPDATE work_item SET tombstone=1
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.workOrderId,
    );
    await database.runAsync(
      `UPDATE my_work_cursor SET cursor=NULL WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId,
    );
    await applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
    });
    await expect(database.getFirstAsync<{ tombstone: number; sync_state: string }>(
      'SELECT tombstone,sync_state FROM work_item WHERE local_id=?', ids.workOrderId,
    )).resolves.toEqual({ tombstone: 1, sync_state: 'LOCAL_DRAFT' });
    await database.closeAsync();
  });

  it('preserves an active pending-evidence draft when a fresh non-tombstone page arrives', async () => {
    const database = new RealAssignedWorkDatabase();
    await migrateVault(database);
    await seedBootstrapCache(database);
    const pendingEvidence = {
      ...startDraft({
        companyId: ids.companyId,
        principalId: ids.principalId,
        authzVersion: ids.authzVersion,
        facilityId: ids.facilityId,
        localId: ids.workOrderId,
        workOrderId: ids.workOrderId,
        baseVersion: '7',
        title: 'Pending evidence work',
        assetName: 'Pump P-01',
        checklistItems: [{ id: ids.checklistId, description: 'Inspect', expectedCompleted: false }],
        meteredPartId: null,
        meterExpectedVersion: null,
        updatedAt: '2026-08-05T00:00:00.000Z',
      }, '2026-08-05T00:00:00.000Z'),
      status: 'PENDING_EVIDENCE' as const,
      evidenceItems: [{
        companyId: ids.companyId,
        principalId: ids.principalId,
        authzVersion: ids.authzVersion,
        facilityId: ids.facilityId,
        workOrderId: ids.workOrderId,
        localId: ids.changeId,
        clientEvidenceId: ids.changeId,
        idempotencyKey: ids.changeId,
        opaqueFileName: `${ids.changeId}.bin`,
        mimeType: 'image/jpeg' as const,
        plaintextSha256: 'a'.repeat(64),
        plaintextByteSize: 100,
        ciphertextByteSize: 128,
        state: 'READY' as const,
        createdAt: '2026-08-05T00:00:00.000Z',
      }],
    };
    await seedWorkRow(database, 'PENDING_EVIDENCE', 0, JSON.stringify(pendingEvidence));

    await expect(applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
    })).resolves.toMatchObject({ cached: 1 });

    await expect(database.getFirstAsync<{ tombstone: number; sync_state: string }>(
      'SELECT tombstone,sync_state FROM work_item WHERE local_id=?', ids.workOrderId,
    )).resolves.toEqual({ tombstone: 0, sync_state: 'PENDING_EVIDENCE' });
    await expect(loadDurableWorkDrafts({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
    })).resolves.toMatchObject([{
      localId: ids.workOrderId,
      status: 'PENDING_EVIDENCE',
    }]);
    await database.closeAsync();
  });

  it('preserves an applied work row until an explicit server tombstone arrives', async () => {
    const database = new RealAssignedWorkDatabase();
    await migrateVault(database);
    await seedBootstrapCache(database);
    const appliedDraft = {
      ...startDraft({
        companyId: ids.companyId,
        principalId: ids.principalId,
        authzVersion: ids.authzVersion,
        facilityId: ids.facilityId,
        localId: ids.workOrderId,
        workOrderId: ids.workOrderId,
        baseVersion: '7',
        title: 'Applied work that must retain a terminal receipt',
        assetName: 'Pump P-01',
        checklistItems: [{ id: ids.checklistId, description: 'Inspect', expectedCompleted: false }],
        meteredPartId: ids.partId,
        meterExpectedVersion: 4,
        updatedAt: '2026-08-05T00:00:00.000Z',
      }, '2026-08-05T00:00:00.000Z'),
      status: 'APPLIED' as const,
    };
    await seedWorkRow(database, 'APPLIED', 0, JSON.stringify(appliedDraft));

    await expect(applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
    })).resolves.toMatchObject({ cached: 1 });

    await expect(database.getFirstAsync<{ tombstone: number; sync_state: string }>(
      'SELECT tombstone,sync_state FROM work_item WHERE local_id=?', ids.workOrderId,
    )).resolves.toEqual({ tombstone: 0, sync_state: 'APPLIED' });

    await database.runAsync(
      `UPDATE work_item SET tombstone=0,sync_state='APPLIED',quarantine_reason=NULL
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.workOrderId,
    );
    await database.runAsync(
      `UPDATE my_work_cursor SET cursor=NULL
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId,
    );
    const tombstonePage: MobileChangePage = {
      ...page(),
      changes: [{ ...page().changes[0]!, tombstone: true }],
    };
    await expect(applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: ids.authzVersion,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: tombstonePage,
    })).resolves.toMatchObject({ cached: 0 });
    await expect(database.getFirstAsync<{ tombstone: number; sync_state: string }>(
      'SELECT tombstone,sync_state FROM work_item WHERE local_id=?', ids.workOrderId,
    )).resolves.toEqual({ tombstone: 1, sync_state: 'QUARANTINED' });
    await expect(loadCachedAssignedWork({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
    })).resolves.toEqual([]);
    await expect(loadDurableWorkDrafts({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
    })).resolves.toEqual([]);
    await database.closeAsync();
  });

  it('caches the exact shared projection with a stable work-order local identity', async () => {
    const database = new AssignedWorkDatabase();
    const outcome = await applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
    });
    expect(outcome).toEqual({ cached: 1, unavailable: 0, nextCursor: 'opaque-next-cursor' });
    expect(database.cachedPayload).toMatchObject({
      localId: ids.workOrderId,
      workOrderId: ids.workOrderId,
      title: 'Inspect server-projected pump',
      checklistItems: [{
        id: ids.checklistId,
        description: 'Verify safety isolation',
        expectedCompleted: false,
      }],
    });
    expect(JSON.stringify(database.cachedPayload)).not.toContain(ids.changeId);
  });

  it('caches an executable assigned work order with no checklist or meter requirement', async () => {
    const database = new AssignedWorkDatabase();
    const outcome = await applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page({ checklistItems: [], meteredPartId: null, expectedVersion: null }),
    });

    expect(outcome).toEqual({ cached: 1, unavailable: 0, nextCursor: 'opaque-next-cursor' });
    expect(database.cachedPayload).toMatchObject({
      workOrderId: ids.workOrderId,
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
    });
  });

  it('never overwrites an active local draft while reconciling the fresh server snapshot', async () => {
    const database = new AssignedWorkDatabase();
    await applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page(),
    });
    const upsert = database.writes.find(({ sql }) => sql.includes('INSERT INTO work_item'));
    expect(upsert?.sql).toContain("tombstone=CASE WHEN work_item.sync_state='CACHED' THEN 0 ELSE work_item.tombstone END");
    expect(upsert?.sql).not.toContain("tombstone=CASE WHEN work_item.sync_state='CACHED' THEN 0 ELSE 1 END");
    expect(upsert?.sql).toContain("CASE WHEN work_item.sync_state='CACHED' THEN excluded.payload_json ELSE work_item.payload_json END");
    expect(upsert?.sql).toContain("CASE WHEN work_item.sync_state='CACHED' THEN excluded.sync_state ELSE work_item.sync_state END");
    expect(upsert?.sql).not.toContain("sync_state='CACHED',payload_json=excluded.payload_json");
  });

  it('restores an evidence-terminal quarantined draft after a cold relaunch without exposing authz-quarantined work', async () => {
    const database = new AssignedWorkDatabase();
    const draft = {
      ...startDraft({
        companyId: ids.companyId,
        principalId: ids.principalId,
        authzVersion: ids.authzVersion,
        facilityId: ids.facilityId,
        localId: ids.workOrderId,
        workOrderId: ids.workOrderId,
        baseVersion: '7',
        title: 'Terminal evidence work',
        assetName: 'Pump',
        checklistItems: [{ id: ids.checklistId, description: 'Inspect', expectedCompleted: false }],
        meteredPartId: ids.partId,
        meterExpectedVersion: 4,
        updatedAt: '2026-08-05T00:00:00.000Z',
      }, '2026-08-05T00:00:00.000Z'),
      status: 'QUARANTINED' as const,
    };
    const authzQuarantinedId = '00000000-0000-4000-8000-000000000099';
    database.cachedRows = [
      {
        local_id: ids.workOrderId,
        payload_json: JSON.stringify(draft),
        sync_state: 'QUARANTINED',
        quarantine_reason: 'WORK_TERMINAL',
      },
      {
        local_id: authzQuarantinedId,
        payload_json: JSON.stringify({ ...draft, localId: authzQuarantinedId, workOrderId: authzQuarantinedId }),
        sync_state: 'QUARANTINED',
        quarantine_reason: 'AUTHORIZATION_REVOKED',
      },
    ];
    await expect(loadCachedAssignedWork({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
    })).resolves.toEqual([expect.objectContaining({ localId: ids.workOrderId })]);
    expect(database.reads.find(({ sql }) => sql.includes('ORDER BY updated_at'))?.sql)
      .toContain("quarantine_reason='WORK_TERMINAL'");
    await expect(restoreWorkDraft({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: ids.workOrderId,
    })).resolves.toMatchObject({ status: 'QUARANTINED', title: 'Terminal evidence work' });
    await expect(restoreWorkDraft({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: authzQuarantinedId,
    })).resolves.toBeNull();
    expect(database.writes.some(({ sql }) => sql.includes("sync_state='QUARANTINED'"))).toBe(false);
  });

  it('cannot revive an authorization-quarantined row with a stale mounted draft persist', async () => {
    const database = new AssignedWorkDatabase();
    const staleDraft = startDraft({
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: ids.workOrderId,
      workOrderId: ids.workOrderId,
      baseVersion: '7',
      title: 'Revoked work',
      assetName: 'Pump',
      checklistItems: [{ id: ids.checklistId, description: 'Inspect', expectedCompleted: false }],
      meteredPartId: ids.partId,
      meterExpectedVersion: 4,
      updatedAt: '2026-08-05T00:00:00.000Z',
    }, '2026-08-05T00:00:00.000Z');
    database.cachedRows = [{
      local_id: ids.workOrderId,
      payload_json: JSON.stringify(staleDraft),
      sync_state: 'QUARANTINED',
      quarantine_reason: 'AUTHORIZATION_REVOKED',
    }];
    database.blockQuarantinedWorkPersistence = true;

    await expect(persistWorkDraft(database, {
      ...staleDraft,
      updatedAt: '2026-08-05T00:00:01.000Z',
    })).rejects.toThrow('WORK_DRAFT_PERSISTENCE_BLOCKED');
    const attemptedUpsert = database.writes.find(({ sql }) => sql.includes('INSERT INTO work_item'));
    expect(attemptedUpsert?.sql).toContain('DO NOTHING');
    expect(attemptedUpsert?.sql).not.toContain('DO UPDATE SET');
    await expect(loadCachedAssignedWork({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
    })).resolves.toEqual([]);
    await expect(restoreWorkDraft({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
      localId: ids.workOrderId,
    })).resolves.toBeNull();
  });

  it('allows facility projections for authorized read UI but never turns own requests into executable work', async () => {
    const managerDatabase = new AssignedWorkDatabase();
    await expect(applyAssignedWorkPage({
      database: managerDatabase,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page({ projection: 'FACILITY_WORK' }),
    })).resolves.toMatchObject({ cached: 1, unavailable: 0 });

    const requesterDatabase = new AssignedWorkDatabase();
    await expect(applyAssignedWorkPage({
      database: requesterDatabase,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
      authorizationRevision: AUTHORIZATION_REVISION,
      page: page({ projection: 'OWN_REQUEST' }),
    })).resolves.toMatchObject({ cached: 0, unavailable: 1 });
    expect(requesterDatabase.cachedPayload).toBeNull();
  });

  it('rejects a foreign principal or stale authorization before advancing the cursor', async () => {
    for (const hostile of [
      { principalId: '00000000-0000-4000-8000-000000000099' },
      { authzVersion: 8 },
    ]) {
      const database = new AssignedWorkDatabase();
      await expect(applyAssignedWorkPage({
        database,
        companyId: ids.companyId,
        principalId: ids.principalId,
        facilityId: ids.facilityId,
        authzVersion: 9,
        authorizationRevision: AUTHORIZATION_REVISION,
        page: page(hostile),
      })).rejects.toThrow('MY_WORK_AUTHORIZATION_MISMATCH');
      expect(database.cursor).toBeNull();
    }
  });

  it.each([
    ['501 checklist items', 501, ''],
    ['a payload above one MiB', 1, 'x'.repeat((1024 * 1024) + 1)],
  ])('quarantines hostile local cache with %s', async (_name, checklistCount, padding) => {
    const database = new AssignedWorkDatabase();
    const uuid = (index: number) => `20000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
    database.cachedRows = [{
      local_id: ids.workOrderId,
      payload_json: JSON.stringify({
        companyId: ids.companyId,
        principalId: ids.principalId,
        facilityId: ids.facilityId,
        localId: ids.workOrderId,
        workOrderId: ids.workOrderId,
        baseVersion: '7',
        title: 'Hostile local row',
        assetName: 'Pump',
        checklistItems: Array.from({ length: checklistCount }, (_, index) => ({
          id: uuid(index + 1), description: 'Check', expectedCompleted: false,
        })),
        meteredPartId: ids.partId,
        meterExpectedVersion: 4,
        updatedAt: '2026-08-05T00:00:00.000Z',
        padding,
      }),
    }];
    await expect(loadCachedAssignedWork({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion: ids.authzVersion,
      facilityId: ids.facilityId,
    })).resolves.toEqual([]);
    expect(database.writes.some(({ sql, params }) => sql.includes("sync_state='QUARANTINED'")
      && params.includes(ids.workOrderId))).toBe(true);
  });
});
