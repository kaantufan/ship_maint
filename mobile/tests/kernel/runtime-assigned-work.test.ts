import type { MobileChangePage } from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import { loadCachedAssignedWork, persistWorkDraft, restoreWorkDraft, startDraft } from '@/features/work-execution';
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
    });

    expect(outcome).toEqual({ cached: 1, unavailable: 0, nextCursor: 'opaque-next-cursor' });
    expect(api.myWork).toHaveBeenCalledTimes(1);
    expect(database.cachedPayload).toMatchObject({ workOrderId: ids.workOrderId });
  });

  it('caches the exact shared projection with a stable work-order local identity', async () => {
    const database = new AssignedWorkDatabase();
    const outcome = await applyAssignedWorkPage({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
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
      page: page(),
    });
    const upsert = database.writes.find(({ sql }) => sql.includes('INSERT INTO work_item'));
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
      page: page({ projection: 'FACILITY_WORK' }),
    })).resolves.toMatchObject({ cached: 1, unavailable: 0 });

    const requesterDatabase = new AssignedWorkDatabase();
    await expect(applyAssignedWorkPage({
      database: requesterDatabase,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      authzVersion: 9,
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
