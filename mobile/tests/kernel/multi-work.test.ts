import { DatabaseSync } from 'node:sqlite';
import type { SqlDatabase } from '@/db/types';
import { migrateVault, VAULT_MIGRATIONS } from '@/db/migrations';
import { commitWorkSelection, readWorkSelection, resolveWorkSelection } from '@/runtime/assignedWork';
import {
  loadCachedAssignedWork,
  persistWorkDraft,
  queueWorkDraftOffline,
  restoreWorkDraft,
  startDraft,
  type CachedAssignedWork,
  type WorkExecutionDraft,
} from '@/features/work-execution';

class RealSqliteDatabase implements SqlDatabase {
  readonly connection = new DatabaseSync(':memory:');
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
    try { await task(this); this.connection.exec('COMMIT'); } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }
  async closeAsync() { this.connection.close(); }
}

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
};
const facilityA = '00000000-0000-4000-8000-000000000003';
const facilityB = '00000000-0000-4000-8000-000000000004';
const localA = '00000000-0000-4000-8000-000000000011';
const localB = '00000000-0000-4000-8000-000000000012';

function work(localId: string, facilityId = facilityA, authzVersion = 7): CachedAssignedWork {
  return {
    ...scope, authzVersion, facilityId, localId, workOrderId: localId, baseVersion: '1',
    title: `Work ${localId.slice(-2)}`, assetName: `Asset ${facilityId.slice(-2)}`,
    checklistItems: [], meteredPartId: null, meterExpectedVersion: null,
    updatedAt: '2026-08-27T10:00:00.000Z',
  };
}

async function seedAuthority(database: SqlDatabase) {
  await database.runAsync(
    `INSERT INTO authorization_snapshot(
      company_id,principal_id,authz_version,role,snapshot_json,trusted_issued_at,received_monotonic_ms,
      account_access_mode,account_access_revision
    ) VALUES (?,?,?,?,?,?,?,?,?)`,
    scope.companyId, scope.principalId, scope.authzVersion, 'TECHNICIAN',
    JSON.stringify({ ...scope, assignedFacilityIds: [facilityA, facilityB] }),
    '2026-08-27T10:00:00.000Z', 1, 'FULL', 'a'.repeat(64),
  );
}

async function insertCached(database: SqlDatabase, value: CachedAssignedWork) {
  await database.runAsync(
    `INSERT INTO work_item(company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,
      server_version,tombstone,sync_state,quarantine_reason,payload_json,updated_at)
     VALUES (?,?,?,?,?,?,?,?,0,'CACHED',NULL,?,?)`,
    value.companyId, value.principalId, value.authzVersion, value.facilityId, value.localId,
    value.workOrderId, value.baseVersion, value.baseVersion, JSON.stringify(value), value.updatedAt,
  );
}

describe('multi-work authority and draft isolation on real SQLite', () => {
  let database: RealSqliteDatabase;
  beforeEach(async () => {
    database = new RealSqliteDatabase();
    await migrateVault(database);
    await seedAuthority(database);
  });
  afterEach(async () => database.closeAsync());

  it('keeps selections and drafts exact to authorization, facility and local work identity', async () => {
    await insertCached(database, work(localA, facilityA));
    await insertCached(database, work(localB, facilityA));
    await insertCached(database, work(localA, facilityB));
    const itemsA = await loadCachedAssignedWork({ database, ...scope, facilityId: facilityA });
    expect(itemsA.map(({ localId }) => localId)).toEqual([localA, localB]);
    await expect(resolveWorkSelection({ database, ...scope, facilityId: facilityA, workItems: itemsA }))
      .resolves.toMatchObject({ selectedWorkLocalId: null });
    await commitWorkSelection({ database, ...scope, facilityId: facilityA, selectedWorkLocalId: localB, expectedRevision: null });
    await commitWorkSelection({ database, ...scope, facilityId: facilityB, selectedWorkLocalId: localA, expectedRevision: null });
    const draftA = startDraft(work(localB, facilityA), '2026-08-27T10:01:00.000Z');
    const draftB = startDraft(work(localA, facilityB), '2026-08-27T10:02:00.000Z');
    await persistWorkDraft(database, { ...draftA, comment: 'Facility A draft' }, undefined, {
      syncState: 'CACHED', baseVersion: draftA.baseVersion, updatedAt: work(localB, facilityA).updatedAt,
    });
    await persistWorkDraft(database, { ...draftB, comment: 'Facility B draft' }, undefined, {
      syncState: 'CACHED', baseVersion: draftB.baseVersion, updatedAt: work(localA, facilityB).updatedAt,
    });
    await expect(restoreWorkDraft({ database, ...scope, facilityId: facilityA, localId: localB }))
      .resolves.toMatchObject({ comment: 'Facility A draft' });
    await expect(restoreWorkDraft({ database, ...scope, facilityId: facilityB, localId: localA }))
      .resolves.toMatchObject({ comment: 'Facility B draft' });
  });

  it('rejects stale LOCAL_DRAFT writers after a newer local edit or queue transition', async () => {
    const cached = work(localA);
    await insertCached(database, cached);
    const first = {
      ...startDraft(cached, '2026-08-27T10:01:00.000Z'),
      comment: 'First edit',
    };
    await persistWorkDraft(database, first, undefined, {
      syncState: 'CACHED', baseVersion: cached.baseVersion, updatedAt: cached.updatedAt,
    });
    const second = {
      ...first,
      comment: 'Second edit',
      updatedAt: '2026-08-27T10:02:00.000Z',
    };
    await persistWorkDraft(database, second, undefined, {
      syncState: 'LOCAL_DRAFT', baseVersion: first.baseVersion, updatedAt: first.updatedAt,
    });

    await expect(persistWorkDraft(database, {
      ...first,
      comment: 'Stale same-status edit',
      updatedAt: '2026-08-27T10:03:00.000Z',
    }, undefined, {
      syncState: 'LOCAL_DRAFT', baseVersion: first.baseVersion, updatedAt: first.updatedAt,
    })).rejects.toThrow('WORK_DRAFT_PERSISTENCE_STALE');

    const pending = {
      ...second,
      status: 'PENDING_EVIDENCE' as const,
      updatedAt: '2026-08-27T10:04:00.000Z',
    };
    await persistWorkDraft(database, pending);
    await expect(persistWorkDraft(database, {
      ...second,
      comment: 'Late local overwrite',
      updatedAt: '2026-08-27T10:05:00.000Z',
    }, undefined, {
      syncState: 'LOCAL_DRAFT', baseVersion: second.baseVersion, updatedAt: second.updatedAt,
    })).rejects.toThrow('WORK_DRAFT_PERSISTENCE_STALE');
    await expect(restoreWorkDraft({ database, ...scope, facilityId: facilityA, localId: localA }))
      .resolves.toMatchObject({ status: 'PENDING_EVIDENCE', comment: 'Second edit' });
    await expect(database.getFirstAsync<{ sync_state: string }>(
      `SELECT sync_state FROM work_item
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      scope.companyId, scope.principalId, scope.authzVersion, facilityA, localA,
    )).resolves.toEqual({ sync_state: 'PENDING_EVIDENCE' });
  });

  it('keeps the winning queue payload and submission plan immutable against a stale remount', async () => {
    const cached = work(localA);
    await insertCached(database, cached);
    const evidenceLocalId = '00000000-0000-4000-8000-000000000021';
    const local: WorkExecutionDraft = {
      ...startDraft(cached, '2026-08-27T10:01:00.000Z'),
      evidenceItems: [{
        companyId: cached.companyId,
        principalId: cached.principalId,
        authzVersion: cached.authzVersion,
        facilityId: cached.facilityId,
        workOrderId: cached.workOrderId,
        localId: evidenceLocalId,
        clientEvidenceId: evidenceLocalId,
        idempotencyKey: evidenceLocalId,
        opaqueFileName: `${evidenceLocalId}.bin`,
        mimeType: 'image/jpeg',
        plaintextSha256: 'a'.repeat(64),
        plaintextByteSize: 4,
        ciphertextByteSize: 32,
        state: 'READY',
        createdAt: '2026-08-27T10:01:00.000Z',
      }],
    };
    await persistWorkDraft(database, local, undefined, {
      syncState: 'CACHED', baseVersion: cached.baseVersion, updatedAt: cached.updatedAt,
    });
    let nextId = 100;
    const randomId = () => `40000000-0000-4000-8000-${(nextId++).toString(16).padStart(12, '0')}`;
    await queueWorkDraftOffline(database, local, new Date('2026-08-27T10:02:00.000Z'), randomId);
    const winningRow = await database.getFirstAsync<{ payload_json: string; sync_state: string }>(
      `SELECT payload_json,sync_state FROM work_item
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      cached.companyId, cached.principalId, cached.authzVersion, cached.facilityId, cached.localId,
    );
    const winningPlan = await database.getAllAsync<{ stage_index: number; operation_ids_json: string }>(
      `SELECT stage_index,operation_ids_json FROM work_submission_stage
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
       ORDER BY stage_index`,
      cached.companyId, cached.principalId, cached.authzVersion, cached.facilityId, cached.localId,
    );

    await expect(queueWorkDraftOffline(
      database, local, new Date('2026-08-27T10:03:00.000Z'), randomId,
    )).rejects.toThrow('WORK_DRAFT_PERSISTENCE_STALE');
    await expect(database.getFirstAsync<{ payload_json: string; sync_state: string }>(
      `SELECT payload_json,sync_state FROM work_item
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      cached.companyId, cached.principalId, cached.authzVersion, cached.facilityId, cached.localId,
    )).resolves.toEqual(winningRow);
    await expect(database.getAllAsync<{ stage_index: number; operation_ids_json: string }>(
      `SELECT stage_index,operation_ids_json FROM work_submission_stage
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
       ORDER BY stage_index`,
      cached.companyId, cached.principalId, cached.authzVersion, cached.facilityId, cached.localId,
    )).resolves.toEqual(winningPlan);
    expect(winningRow).toMatchObject({ sync_state: 'PENDING_EVIDENCE' });

    const batchId = '00000000-0000-4000-8000-000000000022';
    const queued: WorkExecutionDraft = {
      ...(JSON.parse(winningRow!.payload_json) as WorkExecutionDraft),
      status: 'QUEUED',
      batchId,
      submissionBatchIds: [batchId],
      updatedAt: '2026-08-27T10:04:00.000Z',
    };
    await persistWorkDraft(database, queued);
    const queuedRow = await database.getFirstAsync<{ payload_json: string; sync_state: string }>(
      `SELECT payload_json,sync_state FROM work_item
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      cached.companyId, cached.principalId, cached.authzVersion, cached.facilityId, cached.localId,
    );
    await expect(queueWorkDraftOffline(
      database, local, new Date('2026-08-27T10:05:00.000Z'), randomId,
    )).rejects.toThrow('WORK_DRAFT_PERSISTENCE_STALE');
    await expect(database.getFirstAsync<{ payload_json: string; sync_state: string }>(
      `SELECT payload_json,sync_state FROM work_item
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      cached.companyId, cached.principalId, cached.authzVersion, cached.facilityId, cached.localId,
    )).resolves.toEqual(queuedRow);
    await expect(database.getAllAsync<{ stage_index: number; operation_ids_json: string }>(
      `SELECT stage_index,operation_ids_json FROM work_submission_stage
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
       ORDER BY stage_index`,
      cached.companyId, cached.principalId, cached.authzVersion, cached.facilityId, cached.localId,
    )).resolves.toEqual(winningPlan);
    expect(queuedRow).toMatchObject({ sync_state: 'QUEUED' });
  });

  it('clears a tombstoned persisted selection without authorizing a replacement', async () => {
    await insertCached(database, work(localA));
    await insertCached(database, work(localB));
    const items = await loadCachedAssignedWork({ database, ...scope, facilityId: facilityA });
    await commitWorkSelection({ database, ...scope, facilityId: facilityA, selectedWorkLocalId: localA, expectedRevision: null });
    await database.runAsync(
      `UPDATE work_item SET tombstone=1,sync_state='QUARANTINED',quarantine_reason='SERVER_TOMBSTONE'
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
      scope.companyId, scope.principalId, scope.authzVersion, facilityA, localA,
    );
    await expect(resolveWorkSelection({
      database, ...scope, facilityId: facilityA, workItems: items.filter(({ localId }) => localId !== localA),
    })).resolves.toEqual({ selectedWorkLocalId: null, revision: 2, clearedInvalidSelection: true });
  });

  it('keeps a terminal work item explicitly selectable for local recovery without reopening frozen authority', async () => {
    await insertCached(database, work(localA));
    const terminal = {
      ...startDraft(work(localA), '2026-08-27T10:01:00.000Z'),
      status: 'QUARANTINED' as const,
    };
    await persistWorkDraft(database, terminal);
    await expect(loadCachedAssignedWork({ database, ...scope, facilityId: facilityA }))
      .resolves.toEqual([expect.objectContaining({ localId: localA })]);
    await expect(commitWorkSelection({
      database, ...scope, facilityId: facilityA, selectedWorkLocalId: localA, expectedRevision: null,
    })).resolves.toEqual({ selectedWorkLocalId: localA, revision: 1 });
  });

  it('rejects a stale SQLite selection writer and retains the newer exact revision', async () => {
    await insertCached(database, work(localA));
    await insertCached(database, work(localB));
    await commitWorkSelection({
      database, ...scope, facilityId: facilityA, selectedWorkLocalId: localA, expectedRevision: null,
    });
    const stale = await readWorkSelection({ database, ...scope, facilityId: facilityA });
    await commitWorkSelection({
      database, ...scope, facilityId: facilityA, selectedWorkLocalId: localB, expectedRevision: stale!.revision,
    });
    await expect(commitWorkSelection({
      database, ...scope, facilityId: facilityA, selectedWorkLocalId: localA, expectedRevision: stale!.revision,
    })).rejects.toThrow('MOBILE_WORK_SELECTION_CAS_CONFLICT');
    await expect(readWorkSelection({ database, ...scope, facilityId: facilityA })).resolves.toMatchObject({
      selected_work_local_id: localB,
      revision: 2,
    });
  });
});

test('migration 10 preserves unknown-authority drafts frozen while permitting a fresh authorization epoch', async () => {
  const database = new RealSqliteDatabase();
  try {
    for (const migration of VAULT_MIGRATIONS.slice(0, 9)) {
      for (const statement of migration.statements) await database.execAsync(statement);
    }
    await seedAuthority(database);
    const legacy = work(localA);
    await database.runAsync(
      `INSERT INTO work_item(company_id,principal_id,facility_id,local_id,server_id,base_version,server_version,
        tombstone,sync_state,quarantine_reason,payload_json,updated_at) VALUES (?,?,?,?,?,?,?,0,'LOCAL_DRAFT',NULL,?,?)`,
      legacy.companyId, legacy.principalId, legacy.facilityId, legacy.localId, legacy.workOrderId,
      legacy.baseVersion, legacy.baseVersion, JSON.stringify({ ...startDraft(legacy, legacy.updatedAt), authzVersion: undefined }),
      legacy.updatedAt,
    );
    await database.runAsync(
      `INSERT INTO my_work_cursor(company_id,principal_id,facility_id,cursor,updated_at) VALUES (?,?,?,?,?)`,
      scope.companyId, scope.principalId, facilityA, 'legacy-opaque-cursor', legacy.updatedAt,
    );
    await database.runAsync(
      `INSERT INTO work_submission_stage(company_id,principal_id,facility_id,local_id,stage_index,state,
        operation_ids_json,batch_id,updated_at) VALUES (?,?,?,?,0,'QUEUED','[]',NULL,?)`,
      scope.companyId, scope.principalId, facilityA, localA, legacy.updatedAt,
    );
    await database.runAsync(
      `INSERT INTO work_item(company_id,principal_id,facility_id,local_id,server_id,base_version,server_version,
        tombstone,sync_state,quarantine_reason,payload_json,updated_at) VALUES (?,?,?,?,?,?,?,0,'CACHED',NULL,?,?)`,
      scope.companyId, scope.principalId, facilityA, localB, localB, '1', '1', '{corrupt-json', legacy.updatedAt,
    );
    for (const statement of VAULT_MIGRATIONS[9]!.statements) await database.execAsync(statement);
    await expect(database.getFirstAsync<{ authz_version: number; sync_state: string; quarantine_reason: string }>(
      'SELECT authz_version,sync_state,quarantine_reason FROM work_item WHERE local_id=?', localA,
    )).resolves.toEqual({ authz_version: 0, sync_state: 'FROZEN', quarantine_reason: 'AUTHORIZATION_MIGRATION_REQUIRED' });
    await expect(database.getFirstAsync<{ authz_version: number; sync_state: string; quarantine_reason: string }>(
      'SELECT authz_version,sync_state,quarantine_reason FROM work_item WHERE local_id=?', localB,
    )).resolves.toEqual({ authz_version: 0, sync_state: 'FROZEN', quarantine_reason: 'AUTHORIZATION_MIGRATION_REQUIRED' });
    await expect(database.getFirstAsync<{ authz_version: number; state: string }>(
      'SELECT authz_version,state FROM work_submission_stage WHERE local_id=?', localA,
    )).resolves.toEqual({ authz_version: 0, state: 'QUARANTINED' });
    await expect(database.runAsync(
      'DELETE FROM work_submission_stage WHERE authz_version=0 AND local_id=?', localA,
    )).rejects.toThrow('work submission authority is immutable');
    await expect(database.runAsync(
      'DELETE FROM work_item WHERE authz_version=0 AND local_id=?', localA,
    )).rejects.toThrow('work authority is immutable');
    await insertCached(database, work(localA, facilityA, 7));
    await database.runAsync(
      `INSERT INTO my_work_cursor(company_id,principal_id,authz_version,facility_id,cursor,updated_at)
       VALUES (?,?,?,?,?,?)`,
      scope.companyId, scope.principalId, scope.authzVersion, facilityA, null, legacy.updatedAt,
    );
    await expect(database.getAllAsync<{ authz_version: number }>(
      'SELECT authz_version FROM work_item WHERE local_id=? ORDER BY authz_version', localA,
    )).resolves.toEqual([{ authz_version: 0 }, { authz_version: 7 }]);
    await expect(database.getAllAsync<{ authz_version: number; cursor: string | null }>(
      'SELECT authz_version,cursor FROM my_work_cursor ORDER BY authz_version',
    )).resolves.toEqual([
      { authz_version: 0, cursor: 'legacy-opaque-cursor' },
      { authz_version: 7, cursor: null },
    ]);
  } finally {
    await database.closeAsync();
  }
});
