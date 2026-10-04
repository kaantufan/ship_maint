import { DatabaseSync } from 'node:sqlite';
import {
  MobileOperationState,
  type MobileLeaseV2Response,
  type MobileOperationResult,
} from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import {
  loadOfflineAuthorizationContext,
  persistAuthorization,
  type MobileOfflineAuthorizationContext,
} from '@/sync/authorization';
import { sealQueuedBatch } from '@/sync/journal';
import { MobileSyncEngine } from '@/sync/engine';
import { TrustedClock } from '@/sync/trustedClock';
import { MobileTransportError } from '@/api/client';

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
  deviceId: '00000000-0000-4000-8000-000000000004',
  leaseId: '00000000-0000-4000-8000-000000000005',
  operationId: '00000000-0000-4000-8000-000000000006',
  entityId: '00000000-0000-4000-8000-000000000007',
};
const REVISION_A = 'a'.repeat(64);
const REVISION_B = 'b'.repeat(64);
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

function leaseResponse(input: {
  leaseId?: string;
  revision?: string;
  token?: string;
} = {}): MobileLeaseV2Response {
  const revision = input.revision ?? REVISION_A;
  return {
    lease: {
      protocolVersion: 2,
      schemaVersion: 1,
      leaseId: input.leaseId ?? ids.leaseId,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      authzVersion: principal.authzVersion,
      issuedAt: principal.issuedAt,
      expiresAt: '2026-08-12T00:00:00.000Z',
      allowedOperationTypes: ['WORK_ORDER_START'],
    },
    leaseToken: input.token ?? `lease-${revision[0]}`,
    authorizationRevision: 'fingerprint',
    accountAccess: fullAccess,
    accountAccessRevision: revision,
  };
}

async function persistFull(
  database: SqlDatabase,
  revision: string,
  lease = leaseResponse({ revision }),
) {
  return persistFullLeases(database, revision, [lease]);
}

async function persistFullLeases(
  database: SqlDatabase,
  revision: string,
  leases: readonly MobileLeaseV2Response[],
) {
  return persistAuthorization({
    database,
    principal,
    accountAccess: fullAccess,
    accountAccessRevision: revision,
    leases,
    receivedMonotonicMs: 100,
  });
}

async function persistReadOnly(database: SqlDatabase, revision: string) {
  return persistAuthorization({
    database,
    principal,
    accountAccess: readOnlyAccess,
    accountAccessRevision: revision,
    leases: [],
    receivedMonotonicMs: 200,
  });
}

function authorization(): MobileOfflineAuthorizationContext {
  const response = leaseResponse();
  return {
    principal,
    lease: response.lease,
    leaseToken: response.leaseToken,
    deviceId: ids.deviceId,
    clock: new TrustedClock(
      Date.parse(principal.issuedAt),
      100,
      () => 200,
      () => Date.parse('2026-08-05T00:00:00.100Z'),
    ),
    killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
  };
}

async function sealOneOperation(database: SqlDatabase) {
  return sealQueuedBatch({
    database,
    signer: { signOperation: () => 'A'.repeat(86) } as never,
    protocolVersion: 2,
    schemaVersion: 1,
    companyId: ids.companyId,
    principalId: ids.principalId,
    facilityId: ids.facilityId,
    deviceId: ids.deviceId,
    authzVersion: principal.authzVersion,
    offlineLeaseToken: leaseResponse().leaseToken,
    authorization: authorization(),
    operations: [{
      opId: ids.operationId,
      operationType: 'WORK_ORDER_START',
      entityType: 'WorkOrder',
      entityId: ids.entityId,
      baseVersion: '1',
      payload: {},
      dependencyIds: [],
      clientTimestamp: principal.issuedAt,
    }],
  });
}

function acceptedResult(): MobileOperationResult {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    opId: ids.operationId,
    state: MobileOperationState.ACCEPTED,
    processedAt: '2026-08-05T00:00:01.000Z',
  };
}

describe('monotonic mobile authority quarantine on real SQLite', () => {
  let database: RealSqliteDatabase;

  beforeEach(async () => {
    database = new RealSqliteDatabase();
    await migrateVault(database);
  });

  afterEach(async () => {
    await database.closeAsync();
  });

  it.each([
    ['revision change', async () => undefined, REVISION_B],
    ['READ_ONLY to FULL', async (db: SqlDatabase) => persistReadOnly(db, REVISION_A), REVISION_A],
  ])('never revives the same lease id after a %s quarantine', async (_case, transition, nextRevision) => {
    await persistFull(database, REVISION_A);
    await transition(database);

    await expect(persistFull(database, nextRevision, leaseResponse({
      revision: nextRevision,
      token: 'rotated-same-id',
    }))).rejects.toThrow('OFFLINE_LEASE_MONOTONIC_QUARANTINE');

    await expect(database.getFirstAsync<{
      account_access_revision: string;
      lease_token: string;
      quarantined_at: string | null;
    }>('SELECT account_access_revision,lease_token,quarantined_at FROM offline_lease WHERE lease_id=?', ids.leaseId))
      .resolves.toMatchObject({
        account_access_revision: REVISION_A,
        lease_token: 'lease-a',
        quarantined_at: expect.any(String),
      });
    await expect(loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 300,
      wallNow: () => Date.parse('2026-08-05T00:00:00.200Z'),
    })).rejects.toThrow('OFFLINE_AUTHORIZATION_STALE');
  });

  it('accepts a new unique exact-revision lease without reviving the quarantined credential', async () => {
    await persistFull(database, REVISION_A);
    await expect(persistFull(database, REVISION_B)).rejects.toThrow('OFFLINE_LEASE_MONOTONIC_QUARANTINE');
    const nextLeaseId = '00000000-0000-4000-8000-000000000099';
    await persistFull(database, REVISION_B, leaseResponse({
      leaseId: nextLeaseId,
      revision: REVISION_B,
      token: 'lease-b-new-id',
    }));

    await expect(loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      leaseToken: 'lease-b-new-id',
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 300,
      wallNow: () => Date.parse('2026-08-05T00:00:00.200Z'),
    })).resolves.toMatchObject({ lease: { leaseId: nextLeaseId }, leaseToken: 'lease-b-new-id' });
  });

  it('quarantines active leases missing from the candidate lease set while retaining same-id rotation', async () => {
    const retainedLease = leaseResponse({ token: 'lease-a-initial' });
    const retiredLease = leaseResponse({
      leaseId: '00000000-0000-4000-8000-000000000008',
      revision: REVISION_A,
      token: 'lease-b-initial',
    });
    await persistFullLeases(database, REVISION_A, [retainedLease, retiredLease]);

    await persistFullLeases(database, REVISION_A, [{ ...retainedLease, leaseToken: 'lease-a-rotated' }]);

    await expect(database.getAllAsync<{
      lease_id: string;
      lease_token: string;
      quarantined_at: string | null;
    }>('SELECT lease_id,lease_token,quarantined_at FROM offline_lease ORDER BY lease_id'))
      .resolves.toEqual([
        { lease_id: ids.leaseId, lease_token: 'lease-a-rotated', quarantined_at: null },
        { lease_id: retiredLease.lease.leaseId, lease_token: 'lease-b-initial', quarantined_at: expect.any(String) },
      ]);

    await expect(loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      leaseToken: 'lease-a-rotated',
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 300,
      wallNow: () => Date.parse('2026-08-05T00:00:00.200Z'),
    })).resolves.toMatchObject({ leaseToken: 'lease-a-rotated' });
    await expect(loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      leaseToken: 'lease-b-initial',
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 300,
      wallNow: () => Date.parse('2026-08-05T00:00:00.200Z'),
    })).rejects.toThrow('OFFLINE_AUTHORIZATION_STALE');
  });

  it('quarantines every active lease when the candidate lease set is empty', async () => {
    await persistFullLeases(database, REVISION_A, [
      leaseResponse({ token: 'lease-a-initial' }),
      leaseResponse({ leaseId: '00000000-0000-4000-8000-000000000008', token: 'lease-b-initial' }),
    ]);

    await persistFullLeases(database, REVISION_A, []);

    await expect(database.getAllAsync<{ quarantined_at: string | null }>(
      'SELECT quarantined_at FROM offline_lease ORDER BY lease_id',
    )).resolves.toEqual([
      { quarantined_at: expect.any(String) },
      { quarantined_at: expect.any(String) },
    ]);
  });

  it('fails closed without resurrecting an active cross-scope lease-id collision', async () => {
    const crossScopeLeaseId = '00000000-0000-4000-8000-000000000009';
    await database.runAsync(
      `INSERT INTO offline_lease(lease_id,company_id,principal_id,facility_id,device_id,authz_version,
        issued_at,expires_at,lease_token,allowed_operations_json,quarantined_at,account_access_revision)
       VALUES (?,?,?,?,?,?,?,?,?,?,NULL,?)`,
      crossScopeLeaseId,
      '00000000-0000-4000-8000-000000000099', ids.principalId, ids.facilityId, ids.deviceId,
      principal.authzVersion, principal.issuedAt, '2026-08-12T00:00:00.000Z',
      'cross-scope-token', JSON.stringify(['WORK_ORDER_START']), REVISION_A,
    );

    await expect(persistFull(database, REVISION_A, leaseResponse({
      leaseId: crossScopeLeaseId,
      token: 'candidate-token',
    }))).rejects.toThrow('OFFLINE_LEASE_MONOTONIC_QUARANTINE');

    await expect(database.getFirstAsync<{
      company_id: string;
      lease_token: string;
      quarantined_at: string | null;
    }>('SELECT company_id,lease_token,quarantined_at FROM offline_lease WHERE lease_id=?', crossScopeLeaseId))
      .resolves.toEqual({
        company_id: '00000000-0000-4000-8000-000000000099',
        lease_token: 'cross-scope-token',
        quarantined_at: null,
      });
  });

  it('rejects direct SQL resurrection attempts through migration 8 guards', async () => {
    await persistFull(database, REVISION_A);
    const batch = await sealOneOperation(database);
    await persistReadOnly(database, REVISION_A);

    await expect(database.runAsync(
      'UPDATE offline_lease SET quarantined_at=NULL WHERE lease_id=?', ids.leaseId,
    )).rejects.toThrow('offline lease authority quarantined');
    await expect(database.runAsync(
      "UPDATE operation_status SET state='ACCEPTED' WHERE op_id=?", ids.operationId,
    )).rejects.toThrow('operation authority quarantined');
    await expect(database.runAsync(
      "UPDATE sync_batch_runtime SET state='ACCEPTED' WHERE batch_id=?", batch.batchId,
    )).rejects.toThrow('sync batch authority quarantined');
  });

  it('keeps a submitted operation and batch quarantined when its receipt resolves after READ_ONLY', async () => {
    await persistFull(database, REVISION_A);
    const batch = await sealOneOperation(database);
    const response = deferred<{
      protocolVersion: 2;
      schemaVersion: 1;
      batchId: string;
      status: 'ACCEPTED';
      operations: MobileOperationResult[];
    }>();
    const started = deferred<void>();
    const api = {
      submitBatchWire: jest.fn(() => {
        started.resolve();
        return response.promise;
      }),
      pollBatch: jest.fn(),
    };
    const flight = new MobileSyncEngine(database, api as never, () => authorization()).kick(batch.batchId);
    await started.promise;
    expect(api.submitBatchWire).toHaveBeenCalledTimes(1);

    await persistReadOnly(database, REVISION_A);
    response.resolve({
      protocolVersion: 2,
      schemaVersion: 1,
      batchId: batch.batchId,
      status: 'ACCEPTED',
      operations: [acceptedResult()],
    });
    await expect(flight).rejects.toThrow('RECEIPT_AUTHORITY_QUARANTINED');

    await expect(database.getFirstAsync<{ state: string }>(
      'SELECT state FROM operation_status WHERE op_id=?', ids.operationId,
    )).resolves.toEqual({ state: 'QUARANTINED' });
    await expect(database.getFirstAsync<{ state: string }>(
      'SELECT state FROM sync_batch_runtime WHERE batch_id=?', batch.batchId,
    )).resolves.toEqual({ state: 'QUARANTINED' });
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT count(*) AS count FROM sync_change_convergence WHERE batch_id=?', batch.batchId,
    )).resolves.toEqual({ count: 0 });
  });

  it('keeps an accepted poll quarantined when its network error arrives after a revision change', async () => {
    await persistFull(database, REVISION_A);
    const batch = await sealOneOperation(database);
    await database.runAsync("UPDATE operation_status SET state='ACCEPTED' WHERE op_id=?", ids.operationId);
    await database.runAsync("UPDATE sync_batch_runtime SET state='ACCEPTED' WHERE batch_id=?", batch.batchId);
    const response = deferred<never>();
    const started = deferred<void>();
    const api = {
      pollBatch: jest.fn(() => {
        started.resolve();
        return response.promise;
      }),
      submitBatchWire: jest.fn(),
    };
    const failure = new MobileTransportError();
    const flight = new MobileSyncEngine(database, api as never, () => authorization()).kick(batch.batchId);
    await started.promise;
    expect(api.pollBatch).toHaveBeenCalledTimes(1);

    await expect(persistFull(database, REVISION_B)).rejects.toThrow('OFFLINE_LEASE_MONOTONIC_QUARANTINE');
    response.reject(failure);
    await expect(flight).rejects.toBe(failure);

    await expect(database.getFirstAsync<{ state: string }>(
      'SELECT state FROM operation_status WHERE op_id=?', ids.operationId,
    )).resolves.toEqual({ state: 'QUARANTINED' });
    await expect(database.getFirstAsync<{ state: string }>(
      'SELECT state FROM sync_batch_runtime WHERE batch_id=?', batch.batchId,
    )).resolves.toEqual({ state: 'QUARANTINED' });
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT count(*) AS count FROM sync_change_convergence WHERE batch_id=?', batch.batchId,
    )).resolves.toEqual({ count: 0 });
  });
});
