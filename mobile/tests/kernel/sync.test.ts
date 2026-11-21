import { MobileOperationState, type MobileChangePage, type MobileOperationResult } from '@neryth/shared/mobile';
import { applyChangePageAtomically } from '@/sync/changeFeed';
import { applyReceiptsAtomically, sealQueuedBatch } from '@/sync/journal';
import { TrustedClock } from '@/sync/trustedClock';
import {
  assertOfflineAuthorized,
  loadOfflineAuthorizationContext,
  persistAuthorization,
  type MobileOfflineAuthorizationContext,
} from '@/sync/authorization';
import { MobileSyncEngine, fullJitterDelay } from '@/sync/engine';
import { MobileApiError, MobileProtocolError, MobileTransportError } from '@/api/client';
import { computeUtf8Sha256 } from '@/security/deviceSigning';
import type { SqlDatabase } from '@/db/types';

class RecordingDatabase implements SqlDatabase {
  runs: { sql: string; params: any[] }[] = [];
  first: ((sql: string, params: any[]) => unknown) = () => null;
  all: ((sql: string, params: any[]) => unknown[]) = () => [];
  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) { this.runs.push({ sql, params }); return { changes: 1, lastInsertRowId: 0 }; }
  async getFirstAsync<T>(sql: string, ...params: any[]) { return this.first(sql, params) as T | null; }
  async getAllAsync<T>(sql: string, ...params: any[]) { return this.all(sql, params) as T[]; }
  async withExclusiveTransactionAsync(task: (db: SqlDatabase) => Promise<void>) { await task(this); }
  async closeAsync() {}
}

class AtomicRecordingDatabase extends RecordingDatabase {
  override async withExclusiveTransactionAsync(task: (db: SqlDatabase) => Promise<void>) {
    const transaction = new RecordingDatabase();
    transaction.first = this.first;
    transaction.all = this.all;
    await task(transaction);
    this.runs.push(...transaction.runs);
  }
}

class ReceiptStateDatabase extends RecordingDatabase {
  receipts = new Map<string, { state: string; result_json: string; facts_hash: string | null }>();
  statuses = new Map<string, string>();

  override async runAsync(sql: string, ...params: any[]) {
    const result = await super.runAsync(sql, ...params);
    if (sql.includes('INSERT INTO operation_receipt')) {
      this.receipts.set(params[0], { state: params[2], result_json: params[4], facts_hash: params[6] });
    } else if (sql.includes('UPDATE operation_receipt SET')) {
      this.receipts.set(params[6], { state: params[1], result_json: params[3], facts_hash: params[5] });
    } else if (sql.includes('UPDATE operation_status SET state=?')) {
      this.statuses.set(params[3], params[0]);
    }
    return result;
  }

  override async getFirstAsync<T>(sql: string, ...params: any[]) {
    if (sql.includes('FROM operation_receipt')) return (this.receipts.get(params[0]) ?? null) as T | null;
    return super.getFirstAsync<T>(sql, ...params);
  }

  override async getAllAsync<T>(sql: string, ...params: any[]) {
    if (sql.includes('SELECT s.state FROM operation_status')) {
      return [...this.statuses.values()].map((state) => ({ state })) as T[];
    }
    return super.getAllAsync<T>(sql, ...params);
  }

  override async withExclusiveTransactionAsync(task: (db: SqlDatabase) => Promise<void>) { await task(this); }
}

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
  deviceId: '00000000-0000-4000-8000-000000000004',
  opId: '00000000-0000-4000-8000-000000000005',
  entityId: '00000000-0000-4000-8000-000000000006',
};

const principal = {
  protocolVersion: 2, schemaVersion: 1, companyId: ids.companyId, principalId: ids.principalId,
  email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN' as const,
  assignedFacilityIds: [ids.facilityId], authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z',
};
const FULL_ACCESS_REVISION = 'a'.repeat(64);
const NEXT_ACCESS_REVISION = 'b'.repeat(64);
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
const lease = {
  protocolVersion: 2, schemaVersion: 1, leaseId: ids.opId, companyId: ids.companyId,
  principalId: ids.principalId, facilityId: ids.facilityId, deviceId: ids.deviceId,
  authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-12T00:00:00.000Z',
  allowedOperationTypes: ['WORK_ORDER_START'],
};
const leaseV2 = (
  value = lease,
  accountAccessRevision = FULL_ACCESS_REVISION,
) => ({
  lease: value,
  leaseToken: 'signed-lease',
  authorizationRevision: 'fingerprint',
  accountAccess: fullAccess,
  accountAccessRevision,
});
const trustedClock = new TrustedClock(
  Date.parse('2026-08-05T00:00:00Z'), 100, () => 200,
  () => Date.parse('2026-08-05T00:00:00.100Z'),
);
const authorization = (overrides: Partial<MobileOfflineAuthorizationContext> = {}): MobileOfflineAuthorizationContext => ({
  principal, lease, leaseToken: 'signed-lease', deviceId: ids.deviceId, clock: trustedClock,
  killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false }, ...overrides,
});

describe('offline authorization and durable sync', () => {
  it('caps the first full-jitter retry window at two seconds', () => {
    expect(fullJitterDelay(1, () => 0.999)).toBe(1_998);
  });
  it('reads the earliest durable mutation or convergence retry deadline', async () => {
    const database = new RecordingDatabase();
    database.first = (sql) => {
      expect(sql).toContain("state IN ('QUEUED','RETRYABLE','ACCEPTED')");
      expect(sql).toContain("state='PENDING'");
      return { retry_at: '2026-08-05T00:00:02.000Z', updated_at: '2026-08-05T00:00:00.000Z' };
    };
    const engine = new MobileSyncEngine(database, {} as never, () => authorization(), () => Date.parse('2026-08-05T00:00:00.000Z'));
    await expect(engine.nextProgressAt()).resolves.toBe(Date.parse('2026-08-05T00:00:02.000Z'));
    database.first = () => ({ retry_at: null, updated_at: '2026-08-05T00:00:01.000Z' });
    await expect(engine.nextProgressAt()).resolves.toBe(Date.parse('2026-08-05T00:00:03.000Z'));
    database.first = () => null;
    await expect(engine.nextProgressAt()).resolves.toBeNull();
  });
  it('fails closed after reboot, clock skew, expiry and for VIEWER', () => {
    const good = new TrustedClock(Date.parse('2026-08-05T00:00:00Z'), 100, () => 200, () => Date.parse('2026-08-05T00:00:00.100Z'));
    expect(() => assertOfflineAuthorized({ principal, lease, clock: good, facilityId: ids.facilityId, operationType: 'WORK_ORDER_START' })).not.toThrow();
    const reboot = new TrustedClock(Date.parse('2026-08-05T00:00:00Z'), 500, () => 1, () => Date.parse('2026-08-05T00:00:00Z'));
    expect(() => assertOfflineAuthorized({ principal, lease, clock: reboot, facilityId: ids.facilityId, operationType: 'WORK_ORDER_START' })).toThrow('OFFLINE_AUTHORIZATION_STALE');
    expect(() => assertOfflineAuthorized({ principal: { ...principal, role: 'VIEWER' }, lease, clock: good, facilityId: ids.facilityId, operationType: 'WORK_ORDER_START' })).toThrow('OFFLINE_WRITE_FORBIDDEN');
  });

  it.each([
    ['legacy-to-v2 lower numeric projection', 2_000_000_000, 7],
    ['v2 authorization change with a higher numeric projection', 6, 7],
  ])('treats %s as an exact revision change without hash ordering', async (_case, previousVersion, nextVersion) => {
    const database = new AtomicRecordingDatabase();
    database.first = (sql) => sql.includes('FROM authorization_snapshot') ? {
      authz_version: previousVersion,
      account_access_mode: 'FULL',
      account_access_revision: FULL_ACCESS_REVISION,
    } : null;
    await expect(persistAuthorization({
      database,
      principal: { ...principal, authzVersion: nextVersion },
      accountAccess: fullAccess,
      accountAccessRevision: FULL_ACCESS_REVISION,
      leases: [],
      receivedMonotonicMs: 100,
    })).resolves.toBeUndefined();
    expect(database.runs.some(({ params }) => params.includes('AUTHORIZATION_VERSION_CHANGED'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes("operation_status SET state='QUARANTINED'"))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes("work_item SET sync_state='FROZEN'"))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO authorization_snapshot'))).toBe(true);
  });

  it('retains an unexpired same-authority lease across bootstrap rotation', async () => {
    const database = new AtomicRecordingDatabase();
    database.first = (sql) => sql.includes('FROM authorization_snapshot') ? {
      authz_version: principal.authzVersion,
      account_access_mode: 'FULL',
      account_access_revision: FULL_ACCESS_REVISION,
    } : null;
    await persistAuthorization({
      database,
      principal,
      accountAccess: fullAccess,
      accountAccessRevision: FULL_ACCESS_REVISION,
      leases: [{
        ...leaseV2({ ...lease, leaseId: '00000000-0000-4000-8000-000000000009' }),
        leaseToken: 'rotated-lease',
      }],
      receivedMonotonicMs: 100,
    });
    const quarantine = database.runs.find(({ sql }) => sql.includes('UPDATE offline_lease SET quarantined_at='));
    expect(quarantine?.sql).toContain('authz_version<>?');
    expect(quarantine?.sql).toContain('facility_id NOT IN');
    expect(quarantine?.sql).toContain('expires_at<=?');
    expect(quarantine?.params).toEqual(expect.arrayContaining([
      principal.companyId,
      principal.principalId,
      principal.authzVersion,
      FULL_ACCESS_REVISION,
      JSON.stringify(principal.assignedFacilityIds),
      principal.issuedAt,
    ]));
  });

  it.each([
    ['uppercase top-level revision', 'A'.repeat(64), FULL_ACCESS_REVISION, fullAccess],
    ['lease revision mismatch', FULL_ACCESS_REVISION, NEXT_ACCESS_REVISION, fullAccess],
    ['lease under READ_ONLY authority', FULL_ACCESS_REVISION, FULL_ACCESS_REVISION, readOnlyAccess],
  ])('rejects %s before opening an authority transaction', async (
    _case,
    snapshotRevision,
    leaseRevision,
    accountAccess,
  ) => {
    const database = new AtomicRecordingDatabase();
    await expect(persistAuthorization({
      database,
      principal,
      accountAccess,
      accountAccessRevision: snapshotRevision,
      leases: [leaseV2(lease, leaseRevision)],
      receivedMonotonicMs: 100,
    })).rejects.toThrow();
    expect(database.runs).toHaveLength(0);
  });

  it('uses the full account revision to quarantine a numeric authzVersion collision', async () => {
    const database = new AtomicRecordingDatabase();
    database.first = (sql) => sql.includes('FROM authorization_snapshot') ? {
      authz_version: principal.authzVersion,
      account_access_mode: 'FULL',
      account_access_revision: FULL_ACCESS_REVISION,
    } : null;

    await persistAuthorization({
      database,
      principal,
      accountAccess: fullAccess,
      accountAccessRevision: NEXT_ACCESS_REVISION,
      leases: [leaseV2(lease, NEXT_ACCESS_REVISION)],
      receivedMonotonicMs: 100,
    });

    const sql = database.runs.map((entry) => entry.sql).join('\n');
    expect(database.runs.some(({ params }) => params.includes('ACCOUNT_ACCESS_REVISION_CHANGED'))).toBe(true);
    expect(database.runs.some(({ params }) => params.includes('AUTHORIZATION_VERSION_CHANGED'))).toBe(false);
    expect(sql).toContain('UPDATE offline_lease SET quarantined_at=');
    expect(sql).toContain("operation_status SET state='QUARANTINED'");
    expect(sql).toContain("sync_batch_runtime SET state='QUARANTINED'");
    expect(sql).toContain("work_item SET sync_state='FROZEN'");
    expect(sql).toContain("work_submission_stage SET state='QUARANTINED'");
    expect(sql).toContain("evidence_metadata SET sync_state='FROZEN'");
    expect(sql).toContain('evidence_upload_attempt SET quarantined_at=');
    expect(sql).toContain('account_access_revision');
    expect(sql).not.toContain('DELETE FROM');
  });

  it('quarantines writes for READ_ONLY while preserving cached read projections', async () => {
    const database = new AtomicRecordingDatabase();
    database.first = (sql) => sql.includes('FROM authorization_snapshot') ? {
      authz_version: principal.authzVersion,
      account_access_mode: 'FULL',
      account_access_revision: FULL_ACCESS_REVISION,
    } : null;

    await persistAuthorization({
      database,
      principal,
      accountAccess: readOnlyAccess,
      accountAccessRevision: FULL_ACCESS_REVISION,
      leases: [],
      receivedMonotonicMs: 100,
    });

    const workFreeze = database.runs.find(({ sql }) => sql.includes("work_item SET sync_state='FROZEN'"));
    expect(workFreeze?.sql).toContain("sync_state<>'CACHED'");
    expect(database.runs.some(({ params }) => params.includes('ACCOUNT_ACCESS_NOT_FULL'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('DELETE FROM work_item'))).toBe(false);
  });

  it('never auto-unfreezes durable work when FULL authority returns', async () => {
    const database = new AtomicRecordingDatabase();
    database.first = (sql) => sql.includes('FROM authorization_snapshot') ? {
      authz_version: principal.authzVersion,
      account_access_mode: 'READ_ONLY',
      account_access_revision: FULL_ACCESS_REVISION,
    } : null;

    await persistAuthorization({
      database,
      principal,
      accountAccess: fullAccess,
      accountAccessRevision: FULL_ACCESS_REVISION,
      leases: [leaseV2()],
      receivedMonotonicMs: 100,
    });

    const sql = database.runs.map((entry) => entry.sql).join('\n');
    expect(sql).not.toMatch(/SET sync_state='(?:LOCAL_DRAFT|PENDING_EVIDENCE|QUEUED|RETRYABLE)'/);
    expect(sql).not.toMatch(/work_submission_stage SET state='(?:QUEUED|SEALED)'/);
    expect(sql).not.toMatch(/evidence_upload_attempt SET quarantined_at=NULL/);
  });

  it.each([
    ['non-full snapshot mode', FULL_ACCESS_REVISION, FULL_ACCESS_REVISION, 'READ_ONLY'],
    ['unknown snapshot revision', null, FULL_ACCESS_REVISION, 'FULL'],
    ['uppercase snapshot revision', 'A'.repeat(64), FULL_ACCESS_REVISION, 'FULL'],
    ['lease revision mismatch', FULL_ACCESS_REVISION, NEXT_ACCESS_REVISION, 'FULL'],
  ])('fails stale for %s', async (_case, snapshotRevision, leaseRevision, snapshotMode) => {
    const database = new RecordingDatabase();
    database.first = (sql) => {
      if (sql.includes('FROM authorization_snapshot')) return {
        snapshot_json: JSON.stringify(principal),
        trusted_issued_at: principal.issuedAt,
        received_monotonic_ms: 100,
        account_access_mode: snapshotMode,
        account_access_revision: snapshotRevision,
      };
      if (sql.includes('FROM offline_lease')) return {
        lease_id: lease.leaseId,
        company_id: lease.companyId,
        principal_id: lease.principalId,
        facility_id: lease.facilityId,
        device_id: lease.deviceId,
        authz_version: lease.authzVersion,
        issued_at: lease.issuedAt,
        expires_at: lease.expiresAt,
        lease_token: 'signed-lease',
        account_access_revision: leaseRevision,
        allowed_operations_json: JSON.stringify(lease.allowedOperationTypes),
      };
      return null;
    };

    await expect(loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 200,
      wallNow: () => Date.parse('2026-08-05T00:00:00.100Z'),
    })).rejects.toThrow('OFFLINE_AUTHORIZATION_STALE');
  });

  it('loads the exact still-valid lease token carried by a sealed batch after rotation', async () => {
    const database = new RecordingDatabase();
    database.first = (sql, params) => {
      if (sql.includes('FROM authorization_snapshot')) {
        return {
          snapshot_json: JSON.stringify(principal),
          trusted_issued_at: principal.issuedAt,
          received_monotonic_ms: 100,
          account_access_mode: 'FULL',
          account_access_revision: FULL_ACCESS_REVISION,
        };
      }
      if (sql.includes('FROM offline_lease')) {
        expect(sql).toContain('lease_token=?');
        expect(params).toContain('sealed-batch-lease');
        return {
          lease_id: lease.leaseId,
          company_id: lease.companyId,
          principal_id: lease.principalId,
          facility_id: lease.facilityId,
          device_id: lease.deviceId,
          authz_version: lease.authzVersion,
          issued_at: lease.issuedAt,
          expires_at: lease.expiresAt,
          lease_token: 'sealed-batch-lease',
          account_access_revision: FULL_ACCESS_REVISION,
          quarantined_at: null,
          allowed_operations_json: JSON.stringify(lease.allowedOperationTypes),
        };
      }
      return null;
    };
    await expect(loadOfflineAuthorizationContext({
      database,
      companyId: ids.companyId,
      principalId: ids.principalId,
      facilityId: ids.facilityId,
      deviceId: ids.deviceId,
      leaseToken: 'sealed-batch-lease',
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
      monotonicNow: () => 200,
      wallNow: () => Date.parse('2026-08-05T00:00:00.100Z'),
    })).resolves.toMatchObject({ leaseToken: 'sealed-batch-lease' });
  });

  it.each(['VIEWER', 'REQUESTER'] as const)('quarantines active work and queued operations after a %s role downgrade', async (role) => {
    const database = new AtomicRecordingDatabase();
    database.first = () => null;
    await persistAuthorization({
      database,
      principal: { ...principal, role, authzVersion: 8 },
      accountAccess: fullAccess,
      accountAccessRevision: NEXT_ACCESS_REVISION,
      leases: [],
      receivedMonotonicMs: 100,
    });
    const operationUpdate = database.runs.find(({ sql }) => sql.includes("operation_status SET state='QUARANTINED'")
      && sql.includes("NOT IN ('TECHNICIAN','MANAGER','ADMIN','SUPER_ADMIN')"));
    const workUpdate = database.runs.find(({ sql }) => sql.includes("work_item SET sync_state='FROZEN'")
      && sql.includes("NOT IN ('TECHNICIAN','MANAGER','ADMIN','SUPER_ADMIN')"));
    expect(operationUpdate?.params).toContain(role);
    expect(workUpdate?.params).toContain(role);
  });

  it('seals immutable QUEUED envelopes durably before any HTTP exists', async () => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database,
      signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    expect(batch.operations[0]!.state).toBe('QUEUED');
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO operation_envelope'))).toBe(true);
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO sync_batch'))).toBe(true);
  });

  it('refuses to create or sign a new drain-only protocol-v1 journal batch', async () => {
    const database = new RecordingDatabase();
    const signOperation = jest.fn(() => 'A'.repeat(86));
    const signer = { signOperation } as never;
    await expect(sealQueuedBatch({
      database,
      signer,
      protocolVersion: 1,
      schemaVersion: 1,
      ...ids,
      authzVersion: 7,
      offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{
        opId: ids.opId,
        operationType: 'WORK_ORDER_START',
        entityType: 'WorkOrder',
        entityId: ids.entityId,
        baseVersion: '1',
        payload: {},
        dependencyIds: [],
        clientTimestamp: '2026-08-05T00:00:00.000Z',
      }],
    })).rejects.toThrow('MOBILE_PROTOCOL_DRAIN_ONLY');
    expect(signOperation).not.toHaveBeenCalled();
    expect(database.runs).toHaveLength(0);
  });

  it('orders a dependency parent before its child even when drafts arrive reversed', async () => {
    const database = new RecordingDatabase();
    const parent = ids.opId;
    const child = '00000000-0000-4000-8000-000000000007';
    const common = { operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, clientTimestamp: '2026-08-05T00:00:00.000Z' };
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ ...common, opId: child, dependencyIds: [parent] }, { ...common, opId: parent, dependencyIds: [] }],
    });
    expect(batch.operations.map((operation) => operation.opId)).toEqual([parent, child]);
  });

  it.each([
    ['viewer', authorization({ principal: { ...principal, role: 'VIEWER' } })],
    ['foreign device', authorization({ deviceId: '00000000-0000-4000-8000-000000000099' })],
    ['offline kill switch', authorization({ killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: true } })],
  ])('rejects %s authorization before any journal write', async (_name, deniedAuthorization) => {
    const database = new RecordingDatabase();
    await expect(sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: deniedAuthorization,
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    })).rejects.toThrow();
    expect(database.runs).toHaveLength(0);
  });

  it.each([
    ['mismatched entity', 'WORK_ORDER_START', 'Part'],
    ['unknown operation', 'WORK_ORDER_APPROVE', 'WorkOrder'],
  ])('rejects a %s before any journal write', async (_case, operationType, entityType) => {
    const database = new RecordingDatabase();
    await expect(sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType, entityType, entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    })).rejects.toThrow('OFFLINE_OPERATION_ENTITY_MISMATCH');
    expect(database.runs).toHaveLength(0);
  });

  it('accepts reordered receipts but quarantines duplicates before status application', async () => {
    const database = new RecordingDatabase();
    const other = '00000000-0000-4000-8000-000000000007';
    const result = (opId: string): MobileOperationResult => ({ protocolVersion: 2, schemaVersion: 1, opId, state: MobileOperationState.ACCEPTED, processedAt: '2026-08-05T00:00:00.000Z' });
    database.all = () => [{ state: 'ACCEPTED' }, { state: 'ACCEPTED' }];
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

  it('advances ACCEPTED to APPLIED, no-ops exact replay, and rejects terminal regression', async () => {
    const database = new ReceiptStateDatabase();
    database.statuses.set(ids.opId, 'QUEUED');
    const result = (state: MobileOperationResult['state'], serverVersion?: string): MobileOperationResult => ({
      protocolVersion: 2, schemaVersion: 1, opId: ids.opId, state,
      receiptId: '00000000-0000-4000-8000-000000000008', ...(serverVersion ? { serverVersion } : {}),
      processedAt: '2026-08-05T00:00:00.000Z',
    });
    await expect(applyReceiptsAtomically({
      database, batchId: ids.opId, expectedOperationIds: [ids.opId], results: [result(MobileOperationState.ACCEPTED)],
    })).resolves.toEqual({ terminal: false, state: 'ACCEPTED' });
    await expect(applyReceiptsAtomically({
      database, batchId: ids.opId, expectedOperationIds: [ids.opId], results: [result(MobileOperationState.APPLIED, '2')],
    })).resolves.toEqual({ terminal: true, state: 'TERMINAL' });
    expect(database.runs.some(({ sql }) => sql.includes('sync_change_convergence'))).toBe(true);
    const writesBeforeReplay = database.runs.length;
    await expect(applyReceiptsAtomically({
      database, batchId: ids.opId, expectedOperationIds: [ids.opId], results: [result(MobileOperationState.APPLIED, '2')],
    })).resolves.toEqual({ terminal: true, state: 'TERMINAL' });
    expect(database.statuses.get(ids.opId)).toBe('APPLIED');
    expect(database.runs.length).toBeGreaterThanOrEqual(writesBeforeReplay);
    await expect(applyReceiptsAtomically({
      database, batchId: ids.opId, expectedOperationIds: [ids.opId], results: [result(MobileOperationState.ACCEPTED)],
    })).rejects.toThrow('RECEIPT_CONFLICT');
    expect(database.statuses.get(ids.opId)).toBe('APPLIED');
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
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const error = new MobileApiError(429, 'MOBILE_RATE_LIMITED', 'Retry later', '7');
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
      client_timestamp: wire.params[1], state: 'QUEUED', attempt_count: 2, retry_at: null,
    } : null;
    const api = { submitBatchWire: jest.fn().mockRejectedValue(error) };
    await expect(new MobileSyncEngine(database, api as never, async () => authorization()).kick(batch.batchId)).rejects.toBe(error);
    expect(api.submitBatchWire).toHaveBeenCalledWith(wire.params[3]);
    const retry = database.runs.find(({ sql }) => sql.includes('UPDATE sync_batch_runtime SET state=?,attempt_count=?'));
    expect(retry?.params[0]).toBe('RETRYABLE');
    expect(retry?.params[1]).toBe(3);
    expect(retry?.params[3]).toBe('MOBILE_RATE_LIMITED');
  });

  it('does not collapse different ready batches into one global flight', async () => {
    const database = new RecordingDatabase();
    const batches = [];
    for (const opId of [ids.opId, '00000000-0000-4000-8000-000000000007']) {
      batches.push(await sealQueuedBatch({
        database, signer: { signOperation: () => 'A'.repeat(86) } as never,
        protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
        authorization: authorization(),
        operations: [{ opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
      }));
    }
    const wireRows = database.runs.filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'));
    const byBatch = new Map(wireRows.map(({ params }) => [params[0], {
      wire_batch_json: params[3], wire_sha256: params[4], operation_order_json: params[2],
      client_timestamp: params[1], state: 'QUEUED', attempt_count: 0, retry_at: null,
    }]));
    database.first = (sql, params) => sql.includes('FROM sync_batch_wire') ? byBatch.get(params[0]) : null;
    const api = { submitBatchWire: jest.fn(async (_wire: string) => { throw new Error('offline'); }) };
    const engine = new MobileSyncEngine(database, api as never, () => authorization());
    await Promise.allSettled(batches.map((batch) => engine.kick(batch.batchId)));
    expect(api.submitBatchWire).toHaveBeenCalledTimes(2);
    expect(new Set(api.submitBatchWire.mock.calls.map(([wire]) => wire))).toEqual(new Set(wireRows.map(({ params }) => params[3])));
  });

  it('submits the exact persisted protocol-v1 wire without mutation or resealing', async () => {
    const database = new RecordingDatabase();
    await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    const exactV1Wire = `  ${(wire.params[3] as string).replaceAll('"protocolVersion":2', '"protocolVersion":1')}\n`;
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: exactV1Wire,
      wire_sha256: computeUtf8Sha256(exactV1Wire),
      operation_order_json: wire.params[2],
      client_timestamp: wire.params[1],
      state: 'QUEUED',
      attempt_count: 0,
      retry_at: null,
    } : null;
    const transportLoss = new MobileTransportError();
    const api = { submitBatchWire: jest.fn().mockRejectedValue(transportLoss) };
    const v1Authorization = authorization({
      principal: { ...principal, protocolVersion: 1 },
      lease: { ...lease, protocolVersion: 1 },
    });

    await expect(new MobileSyncEngine(database, api as never, () => v1Authorization).kick(wire.params[0]))
      .rejects.toBe(transportLoss);
    expect(api.submitBatchWire).toHaveBeenCalledWith(exactV1Wire);
  });

  it('polls an accepted protocol-v1 durable batch using its stored version without resubmission', async () => {
    const database = new RecordingDatabase();
    await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    const exactV1Wire = (wire.params[3] as string).replaceAll('"protocolVersion":2', '"protocolVersion":1');
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: exactV1Wire,
      wire_sha256: computeUtf8Sha256(exactV1Wire),
      operation_order_json: wire.params[2],
      client_timestamp: wire.params[1],
      state: 'ACCEPTED',
      attempt_count: 1,
      retry_at: null,
    } : null;
    const transportLoss = new MobileTransportError();
    const api = { pollBatch: jest.fn().mockRejectedValue(transportLoss), submitBatchWire: jest.fn() };

    await expect(new MobileSyncEngine(database, api as never, () => authorization()).kick(wire.params[0]))
      .rejects.toBe(transportLoss);
    expect(api.pollBatch).toHaveBeenCalledWith(wire.params[0], undefined, 1);
    expect(api.submitBatchWire).not.toHaveBeenCalled();
  });

  it('rechecks authorization at send time and quarantines a revoked batch before HTTP', async () => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
      client_timestamp: wire.params[1], state: 'QUEUED', attempt_count: 0, retry_at: null,
    } : null;
    const api = { submitBatchWire: jest.fn() };
    const engine = new MobileSyncEngine(database, api as never, () =>
      authorization({ principal: { ...principal, role: 'VIEWER' } }));
    await expect(engine.kick(batch.batchId)).rejects.toThrow('OFFLINE_WRITE_FORBIDDEN');
    expect(api.submitBatchWire).not.toHaveBeenCalled();
    expect(database.runs.some(({ sql, params }) => sql.includes("state='QUARANTINED'") && params.includes('AUTHORIZATION_REVOKED'))).toBe(true);
  });

  it('polls an accepted batch durably and never resubmits its mutation body', async () => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
      client_timestamp: wire.params[1], state: 'ACCEPTED', attempt_count: 1, retry_at: null,
    } : null;
    const error = new MobileApiError(503, 'MOBILE_TEMPORARY_FAILURE', 'retry', null);
    const api = { pollBatch: jest.fn().mockRejectedValue(error), submitBatchWire: jest.fn() };
    await expect(new MobileSyncEngine(database, api as never, () => authorization(), () => 1_000, () => 0.5)
      .kick(batch.batchId)).rejects.toBe(error);
    expect(api.pollBatch).toHaveBeenCalledWith(batch.batchId, undefined, 2);
    expect(api.submitBatchWire).not.toHaveBeenCalled();
    const runtime = database.runs.find(({ sql }) => sql.includes('UPDATE sync_batch_runtime SET state=?,attempt_count=?'));
    expect(runtime?.params.slice(0, 2)).toEqual(['ACCEPTED', 2]);
  });

  it('quarantines a success-response protocol violation instead of retrying forever', async () => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
      client_timestamp: wire.params[1], state: 'QUEUED', attempt_count: 0, retry_at: null,
      change_state: null, change_attempt_count: null, change_retry_at: null,
    } : null;
    const api = { submitBatchWire: jest.fn().mockRejectedValue(new MobileProtocolError()) };
    await expect(new MobileSyncEngine(database, api as never, () => authorization()).kick(batch.batchId))
      .rejects.toThrow('supported protocol');
    const runtime = database.runs.find(({ sql }) => sql.includes('UPDATE sync_batch_runtime SET state=?,attempt_count=?'));
    expect(runtime?.params.slice(0, 4)).toEqual(['QUARANTINED', 1, null, 'MOBILE_PROTOCOL_INVALID']);
  });

  it('quarantines a corrupt durable wire row instead of tight-looping it', async () => {
    const database = new RecordingDatabase();
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: '{"hostile":true}', wire_sha256: 'not-the-real-hash', operation_order_json: '[]',
      client_timestamp: '2026-08-05T00:00:00.000Z', state: 'QUEUED', attempt_count: 0, retry_at: null,
      change_state: null, change_attempt_count: null, change_retry_at: null,
    } : null;
    await expect(new MobileSyncEngine(database, {} as never, () => authorization()).kick(ids.opId))
      .rejects.toThrow('DURABLE_BATCH_HASH_MISMATCH');
    expect(database.runs.some(({ sql }) => sql.includes("state='QUARANTINED'"))).toBe(true);
  });

  it('lets a healthy ready batch progress when a neighboring durable row is corrupt', async () => {
    const database = new RecordingDatabase();
    const healthy = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const corruptBatchId = '00000000-0000-4000-8000-000000000099';
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    database.first = (sql, params) => {
      if (!sql.includes('FROM sync_batch_wire')) return null;
      if (params[0] === corruptBatchId) return {
        wire_batch_json: '{"hostile":true}', wire_sha256: 'bad', operation_order_json: '[]',
        client_timestamp: '2026-08-05T00:00:00.000Z', state: 'QUEUED', attempt_count: 0, retry_at: null,
      };
      return {
        wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
        client_timestamp: wire.params[1], state: 'QUEUED', attempt_count: 0, retry_at: null,
      };
    };
    database.all = (sql) => sql.includes('SELECT batch_id FROM')
      ? [{ batch_id: corruptBatchId }, { batch_id: healthy.batchId }]
      : [];
    const transportLoss = new MobileTransportError();
    const api = { submitBatchWire: jest.fn().mockRejectedValue(transportLoss) };
    const settled = await new MobileSyncEngine(database, api as never, () => authorization()).drainReady();
    expect(settled.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(api.submitBatchWire).toHaveBeenCalledTimes(1);
    expect(database.runs.some(({ sql, params }) => sql.includes("state='QUARANTINED'") && params.includes(corruptBatchId))).toBe(true);
    expect(database.runs.some(({ sql, params }) => sql.includes('UPDATE sync_batch_runtime SET state=?')
      && params[0] === 'RETRYABLE' && params.includes(healthy.batchId))).toBe(true);
  });

  it('keeps an acknowledged receipt across SQLITE_FULL and retries local persistence without resubmission', async () => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
      client_timestamp: wire.params[1], state: 'QUEUED', attempt_count: 0, retry_at: null,
    } : null;
    database.all = (sql) => sql.includes('SELECT s.state FROM operation_status') ? [{ state: 'ACCEPTED' }] : [];
    const originalTransaction = database.withExclusiveTransactionAsync.bind(database);
    let storageFull = true;
    database.withExclusiveTransactionAsync = async (task) => {
      if (storageFull) {
        storageFull = false;
        throw new Error('SQLITE_FULL');
      }
      await originalTransaction(task);
    };
    const receipt = {
      protocolVersion: 2, schemaVersion: 1, batchId: batch.batchId, status: 'ACCEPTED',
      operations: [{
        protocolVersion: 2, schemaVersion: 1, opId: ids.opId,
        state: MobileOperationState.ACCEPTED, processedAt: '2026-08-05T00:00:00.000Z',
      }],
    };
    let now = 1_000;
    const api = { submitBatchWire: jest.fn().mockResolvedValue(receipt), pollBatch: jest.fn() };
    const engine = new MobileSyncEngine(database, api as never, () => authorization(), () => now, () => 0.5);
    await expect(engine.kick(batch.batchId)).rejects.toThrow('SQLITE_FULL');
    expect(database.runs.some(({ sql }) => sql.includes("state='ACCEPTED'")
      && sql.includes('MOBILE_RECEIPT_PERSIST_RETRY'))).toBe(true);
    now = 2_001;
    await expect(engine.kick(batch.batchId)).resolves.toBeUndefined();
    expect(api.submitBatchWire).toHaveBeenCalledTimes(1);
    expect(api.pollBatch).not.toHaveBeenCalled();
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO operation_receipt'))).toBe(true);
  });

  it('restarts terminal change convergence and follows every cursor page until hasMore is false', async () => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    let cursor: string | null = null;
    database.first = (sql) => {
      if (sql.includes('FROM sync_batch_wire')) return {
        wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
        client_timestamp: wire.params[1], state: 'TERMINAL', attempt_count: 0, retry_at: null,
        change_state: 'PENDING', change_attempt_count: 0, change_retry_at: null,
      };
      if (sql.includes('SELECT cursor FROM change_cursor')) return cursor === null ? null : { cursor };
      return null;
    };
    const originalRun = database.runAsync.bind(database);
    database.runAsync = async (sql: string, ...params: any[]) => {
      if (sql.includes('INSERT INTO change_cursor')) cursor = params[3];
      return originalRun(sql, ...params);
    };
    const firstPage = {
      protocolVersion: 2, schemaVersion: 1, cursor: null, nextCursor: 'cursor-1', hasMore: true, changes: [],
    };
    const finalPage = {
      protocolVersion: 2, schemaVersion: 1, cursor: 'cursor-1', nextCursor: 'cursor-2', hasMore: false, changes: [],
    };
    const api = { changes: jest.fn().mockResolvedValueOnce(firstPage).mockResolvedValueOnce(finalPage) };
    await new MobileSyncEngine(database, api as never, () => authorization()).kick(batch.batchId);
    expect(api.changes.mock.calls).toEqual([[ids.facilityId, null], [ids.facilityId, 'cursor-1']]);
    expect(database.runs.some(({ sql, params }) => sql.includes("state='CONVERGED'") && params.includes(batch.batchId))).toBe(true);
  });

  it.each([
    ['fetch', new MobileTransportError(), false, 'MOBILE_TRANSPORT_UNAVAILABLE'],
    ['local apply', new Error('SQLITE_FULL'), true, 'MOBILE_LOCAL_CHANGE_APPLY_RETRY'],
  ])('keeps terminal receipts immutable and durably retries a %s convergence failure', async (
    _name, failure, failApply, expectedCode,
  ) => {
    const database = new RecordingDatabase();
    const batch = await sealQueuedBatch({
      database, signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2, schemaVersion: 1, ...ids, authzVersion: 7, offlineLeaseToken: 'signed-lease',
      authorization: authorization(),
      operations: [{ opId: ids.opId, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder', entityId: ids.entityId, baseVersion: '1', payload: {}, dependencyIds: [], clientTimestamp: '2026-08-05T00:00:00.000Z' }],
    });
    const wire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!;
    database.first = (sql) => sql.includes('FROM sync_batch_wire') ? {
      wire_batch_json: wire.params[3], wire_sha256: wire.params[4], operation_order_json: wire.params[2],
      client_timestamp: wire.params[1], state: 'TERMINAL', attempt_count: 0, retry_at: null,
      change_state: 'PENDING', change_attempt_count: 0, change_retry_at: null,
    } : null;
    const originalRun = database.runAsync.bind(database);
    let applyFailed = false;
    if (failApply) {
      database.runAsync = async (sql: string, ...params: any[]) => {
        if (!applyFailed && sql.includes('INSERT INTO change_cursor')) {
          applyFailed = true;
          throw failure;
        }
        return originalRun(sql, ...params);
      };
    }
    const api = failApply ? {
      changes: jest.fn().mockResolvedValue({
        protocolVersion: 2, schemaVersion: 1, cursor: null, nextCursor: 'cursor-1', hasMore: false, changes: [],
      }),
    } : { changes: jest.fn().mockRejectedValue(failure) };
    await expect(new MobileSyncEngine(database, api as never, () => authorization(), () => 1_000, () => 0.5)
      .kick(batch.batchId)).rejects.toBe(failure);
    const convergence = database.runs.find(({ sql }) => sql.includes('UPDATE sync_change_convergence SET state=?'));
    expect(convergence?.params[0]).toBe('PENDING');
    expect(convergence?.params[3]).toBe(expectedCode);
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE sync_batch_runtime'))).toBe(false);
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE operation_status'))).toBe(false);
  });
});
