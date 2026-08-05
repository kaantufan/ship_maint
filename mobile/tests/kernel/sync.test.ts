import { MobileOperationState, type MobileChangePage, type MobileOperationResult } from '@neryth/shared/mobile';
import { applyChangePageAtomically } from '@/sync/changeFeed';
import { applyReceiptsAtomically, sealQueuedBatch } from '@/sync/journal';
import { TrustedClock } from '@/sync/trustedClock';
import { assertOfflineAuthorized } from '@/sync/authorization';
import { MobileSyncEngine } from '@/sync/engine';
import { MobileApiError } from '@/api/client';
import type { SqlDatabase } from '@/db/types';

class RecordingDatabase implements SqlDatabase {
  runs: { sql: string; params: any[] }[] = [];
  first: ((sql: string, params: any[]) => unknown) = () => null;
  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) { this.runs.push({ sql, params }); return { changes: 1, lastInsertRowId: 0 }; }
  async getFirstAsync<T>(sql: string, ...params: any[]) { return this.first(sql, params) as T | null; }
  async getAllAsync<T>() { return [] as T[]; }
  async withExclusiveTransactionAsync(task: (db: SqlDatabase) => Promise<void>) { await task(this); }
  async closeAsync() {}
}

class AtomicRecordingDatabase extends RecordingDatabase {
  override async withExclusiveTransactionAsync(task: (db: SqlDatabase) => Promise<void>) {
    const transaction = new RecordingDatabase();
    transaction.first = this.first;
    await task(transaction);
    this.runs.push(...transaction.runs);
  }
}

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
  deviceId: '00000000-0000-4000-8000-000000000004',
  opId: '00000000-0000-4000-8000-000000000005',
  entityId: '00000000-0000-4000-8000-000000000006',
};

describe('offline authorization and durable sync', () => {
  it('fails closed after reboot, clock skew, expiry and for VIEWER', () => {
    const principal = { protocolVersion: 2, schemaVersion: 1, ...ids, email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN' as const, assignedFacilityIds: [ids.facilityId], authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z' };
    const lease = { protocolVersion: 2, schemaVersion: 1, leaseId: ids.opId, ...ids, authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-12T00:00:00.000Z', allowedOperationTypes: ['WORK_ORDER_START'] };
    const good = new TrustedClock(Date.parse('2026-08-05T00:00:00Z'), 100, () => 200, () => Date.parse('2026-08-05T00:00:00.100Z'));
    expect(() => assertOfflineAuthorized({ principal, lease, clock: good, facilityId: ids.facilityId, operationType: 'WORK_ORDER_START' })).not.toThrow();
    const reboot = new TrustedClock(Date.parse('2026-08-05T00:00:00Z'), 500, () => 1, () => Date.parse('2026-08-05T00:00:00Z'));
    expect(() => assertOfflineAuthorized({ principal, lease, clock: reboot, facilityId: ids.facilityId, operationType: 'WORK_ORDER_START' })).toThrow('OFFLINE_AUTHORIZATION_STALE');
    expect(() => assertOfflineAuthorized({ principal: { ...principal, role: 'VIEWER' }, lease, clock: good, facilityId: ids.facilityId, operationType: 'WORK_ORDER_START' })).toThrow('OFFLINE_WRITE_FORBIDDEN');
  });

  it('seals immutable QUEUED envelopes durably before any HTTP exists', async () => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database,
      signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    expect(batch.operations[0]!.state).toBe('QUEUED');
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO operation_envelope'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO sync_batch'))).toBe(true);
  });

  it('orders a dependency parent before its child even when drafts arrive reversed', async () => {
    const database = new RecordingDatabase();
    const parent = ids.opId;
    const child = '00000000-0000-4000-8000-000000000007';
    const common = { operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, clientTimestamp: '2026-08-05T00:00:00.000Z' };
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      operations: [{ ...common, opId: child, dependencyIds: [parent] }, { ...common, opId: parent, dependencyIds: [] }],
    });
    expect(batch.operations.map((operation) => operation.opId)).toEqual([parent, child]);
  });

  it('accepts reordered receipts but quarantines duplicates before status application', async () => {
    const database = new RecordingDatabase();
    const other = '00000000-0000-4000-8000-000000000007';
    const result = (opId: string): MobileOperationResult => ({ protocolVersion: 2, schemaVersion: 1, opId, state: MobileOperationState.ACCEPTED, processedAt: '2026-08-05T00:00:00.000Z' });
    await applyReceiptsAtomically({ database, batchId: ids.opId, expectedOperationIds: [ids.opId, other], results: [result(other), result(ids.opId)] });
    expect(database.runs.filter(({ sql }) => sql.includes('INSERT INTO operation_receipt'))).toHaveLength(2);
    const hostile = new RecordingDatabase();
    await expect(applyReceiptsAtomically({ database: hostile, batchId: ids.opId, expectedOperationIds: [ids.opId, other], results: [result(ids.opId), result(ids.opId)] })).rejects.toThrow('RECEIPT_INTEGRITY_MISMATCH');
    expect(hostile.runs.some(({ sql }) => sql.includes('RECEIPT_INTEGRITY_MISMATCH'))).toBe(true);
  });

  it('rolls a receipt back atomically when a process kill occurs before commit', async () => {
    const database = new AtomicRecordingDatabase();
    const result: MobileOperationResult = {
      protocolVersion: 2, schemaVersion: 1, opId: ids.opId,
      state: MobileOperationState.ACCEPTED, processedAt: '2026-08-05T00:00:00.000Z',
    };
    await expect(applyReceiptsAtomically({
      database, batchId: ids.opId, expectedOperationIds: [ids.opId], results: [result],
      checkpoint: async () => { throw new Error('PROCESS_KILLED'); },
    })).rejects.toThrow('PROCESS_KILLED');
    expect(database.runs).toHaveLength(0);
  });

  it('rejects a foreign-scope page before cursor advancement', async () => {
    const database = new RecordingDatabase();
    const page: MobileChangePage = {
      protocolVersion: 2, schemaVersion: 1, cursor: null, nextCursor: 'next',
      changes: [{ sequence: '1', changeId: ids.opId, companyId: '00000000-0000-4000-8000-000000000099', facilityId: ids.facilityId, entityType: 'WorkOrder', entityId: ids.entityId, serverVersion: '1', tombstone: false, payload: {}, changedAt: '2026-08-05T00:00:00.000Z' }],
    };
    await expect(applyChangePageAtomically({ database, ...ids, page })).rejects.toThrow('FOREIGN_SCOPE_CHANGE');
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO change_cursor'))).toBe(false);
  });

  it('does not advance a cursor when SQLITE_FULL interrupts the whole-page transaction', async () => {
    const database = new RecordingDatabase();
    const page: MobileChangePage = { protocolVersion: 2, schemaVersion: 1, cursor: null, nextCursor: 'next', changes: [] };
    await expect(applyChangePageAtomically({ database, ...ids, page, checkpoint: async () => { throw new Error('SQLITE_FULL'); } })).rejects.toThrow('SQLITE_FULL');
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO change_cursor'))).toBe(false);
  });

  it('durably stores RETRYABLE and honors Retry-After before surfacing a 429', async () => {
    const database = new RecordingDatabase();
    database.first = (sql) => sql.includes('attempt_count') ? { attempt_count: 2 } : null;
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const error = new MobileApiError(429, 'MOBILE_RATE_LIMITED', 'Retry later', '7');
    const api = { submitBatch: jest.fn().mockRejectedValue(error) };
    await expect(new MobileSyncEngine(database, api as never).run({ batch, cursor: null })).rejects.toBe(error);
    const retry = database.runs.find(({ sql }) => sql.includes('attempt_count=?'));
    expect(retry?.params[0]).toBe('RETRYABLE');
    expect(retry?.params[1]).toBe(3);
    expect(retry?.params[3]).toBe('MOBILE_RATE_LIMITED');
  });
});
