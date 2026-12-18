import { DatabaseSync } from 'node:sqlite';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import { loadUnsentWork, restoreWorkDraft, startDraft } from '@/features/work-execution';

class RealSqliteDatabase implements SqlDatabase {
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

const companyId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const facilityId = '00000000-0000-4000-8000-000000000003';

async function row(database: SqlDatabase, input: {
  localId: string; authzVersion?: number; syncState: string; tombstone?: number; reason?: string | null;
  payload: Record<string, unknown> | null; updatedAt: string;
}) {
  await database.runAsync(
    `INSERT INTO work_item(company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
      tombstone,sync_state,quarantine_reason,payload_json,updated_at) VALUES (?,?,?,?,?,?,'1',NULL,?,?,?,?,?)`,
    companyId, principalId, input.authzVersion ?? 7, facilityId, input.localId, `wo-${input.localId}`,
    input.tombstone ?? 0, input.syncState, input.reason ?? null,
    JSON.stringify(input.payload ?? { title: 'cached only' }), input.updatedAt,
  );
}

const draft = (title: string, status: string, extra: Record<string, unknown> = {}) => ({
  title, assetName: 'Main engine', status, comment: ' Seal worn ',
  checklist: [{ id: 'c1', description: 'Check seal', expectedCompleted: false, answer: 'NO' }],
  meter: { partId: 'p1', expectedVersion: 1, value: '1200' }, evidenceItems: [{}, {}],
  completedAt: '2026-08-05T10:00:00.000Z', ...extra,
});

describe('unsent work listing on real SQLite', () => {
  let database: RealSqliteDatabase;
  beforeEach(async () => {
    database = new RealSqliteDatabase();
    await migrateVault(database);
  });
  afterEach(async () => { await database.closeAsync(); });

  it('names every unconfirmed draft and says why it is not sent, skipping cached and confirmed work', async () => {
    await row(database, { localId: 'cached', syncState: 'CACHED', payload: null, updatedAt: '2026-08-05T01:00:00.000Z' });
    await row(database, { localId: 'done', syncState: 'APPLIED', tombstone: 1, payload: draft('Done', 'APPLIED'), updatedAt: '2026-08-05T02:00:00.000Z' });
    await row(database, { localId: 'done-then-removed', syncState: 'QUARANTINED', tombstone: 1, reason: 'SERVER_TOMBSTONE', payload: draft('Done', 'APPLIED'), updatedAt: '2026-08-05T03:00:00.000Z' });
    await row(database, { localId: 'open', syncState: 'LOCAL_DRAFT', payload: draft('Open', 'LOCAL_DRAFT'), updatedAt: '2026-08-05T04:00:00.000Z' });
    await row(database, { localId: 'queued', syncState: 'QUEUED', payload: draft('Queued', 'QUEUED'), updatedAt: '2026-08-05T05:00:00.000Z' });
    await row(database, { localId: 'conflict', syncState: 'CONFLICT', payload: draft('Conflict', 'CONFLICT'), updatedAt: '2026-08-05T06:00:00.000Z' });
    await row(database, { localId: 'removed', syncState: 'QUARANTINED', tombstone: 1, reason: 'SERVER_TOMBSTONE', payload: draft('Removed', 'QUEUED'), updatedAt: '2026-08-05T07:00:00.000Z' });
    await row(database, { localId: 'frozen', syncState: 'FROZEN', payload: draft('Frozen', 'QUEUED'), updatedAt: '2026-08-05T08:00:00.000Z' });
    await row(database, { localId: 'old-epoch', authzVersion: 6, syncState: 'PENDING_EVIDENCE', payload: draft('Old epoch', 'PENDING_EVIDENCE'), updatedAt: '2026-08-05T09:00:00.000Z' });

    const listed = await loadUnsentWork({ database, companyId, principalId, authzVersion: 7 });
    expect(listed.map(({ localId, reason }) => [localId, reason])).toEqual([
      ['old-epoch', 'FROZEN'],
      ['frozen', 'FROZEN'],
      ['removed', 'REMOVED'],
      ['conflict', 'FAILED'],
      ['queued', 'WAITING'],
      ['open', 'NOT_SUBMITTED'],
    ]);
    expect(listed.find((work) => work.localId === 'removed')).toMatchObject({
      title: 'Removed', workOrderId: 'wo-removed', assetName: 'Main engine', status: 'QUEUED',
      completedAt: '2026-08-05T10:00:00.000Z', checklist: [{ description: 'Check seal', answer: 'NO' }],
      meterValue: '1200', comment: 'Seal worn', evidenceCount: 2,
    });
  });
});

describe('drafts written by a newer build', () => {
  let database: RealSqliteDatabase;
  beforeEach(async () => {
    database = new RealSqliteDatabase();
    await migrateVault(database);
  });
  afterEach(async () => { await database.closeAsync(); });

  it('are read with unknown fields kept instead of being set aside', async () => {
    const localId = '00000000-0000-4000-8000-000000000010';
    const draft = startDraft({
      companyId, principalId, authzVersion: 7, facilityId, localId,
      workOrderId: '00000000-0000-4000-8000-000000000011', baseVersion: '3', title: 'Bilge pump', assetName: 'Pump',
      checklistItems: [{ id: '00000000-0000-4000-8000-000000000012', description: 'Seal', expectedCompleted: false }],
      meteredPartId: null, meterExpectedVersion: null, updatedAt: '2026-08-05T00:00:00.000Z',
    }, '2026-08-05T00:00:00.000Z');
    const future = {
      ...draft,
      futureField: { kept: true },
      checklist: draft.checklist.map((item) => ({ ...item, futureNote: 'n' })),
    };
    await database.runAsync(
      `INSERT INTO work_item(company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
        tombstone,sync_state,quarantine_reason,payload_json,updated_at) VALUES (?,?,?,?,?,?,'3',NULL,0,'LOCAL_DRAFT',NULL,?,?)`,
      companyId, principalId, 7, facilityId, localId, draft.workOrderId, JSON.stringify(future), draft.updatedAt,
    );
    const restored = await restoreWorkDraft({ database, companyId, principalId, authzVersion: 7, facilityId, localId });
    expect(restored).toMatchObject({ localId, title: 'Bilge pump', futureField: { kept: true } });
    await expect(database.getFirstAsync<{ sync_state: string }>('SELECT sync_state FROM work_item WHERE local_id=?', localId))
      .resolves.toEqual({ sync_state: 'LOCAL_DRAFT' });
  });
});
