import { DatabaseSync } from 'node:sqlite';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import { sealQueuedBatch } from '@/sync/journal';
import { TrustedClock } from '@/sync/trustedClock';
import {
  assertTerminalWorkReceiptBindingInTransaction,
  bindTerminalWorkReceipt,
  loadTerminalWorkReceipt,
} from '@/sync/terminalWorkReceipt';

class RealSqliteDatabase implements SqlDatabase {
  readonly connection = new DatabaseSync(':memory:');
  failReceiptReadback = false;
  private terminalReceiptReads = 0;

  async execAsync(sql: string): Promise<void> {
    this.connection.exec(sql);
  }

  async runAsync(sql: string, ...params: any[]): Promise<{ changes: number; lastInsertRowId: number }> {
    const result = this.connection.prepare(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  }

  async getFirstAsync<T>(sql: string, ...params: any[]): Promise<T | null> {
    if (this.failReceiptReadback && sql.includes('FROM terminal_work_receipt')) {
      this.terminalReceiptReads += 1;
      if (this.terminalReceiptReads > 1) return null;
    }
    return (this.connection.prepare(sql).get(...params) ?? null) as T | null;
  }

  async getAllAsync<T>(sql: string, ...params: any[]): Promise<T[]> {
    return this.connection.prepare(sql).all(...params) as T[];
  }

  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>): Promise<void> {
    this.connection.exec('BEGIN IMMEDIATE');
    try {
      await task(this);
      this.connection.exec('COMMIT');
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }

  async closeAsync(): Promise<void> {
    this.connection.close();
  }
}

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
  localId: '00000000-0000-4000-8000-000000000004',
  workOrderId: '00000000-0000-4000-8000-000000000005',
  batchId: '00000000-0000-4000-8000-000000000006',
  startOpId: '00000000-0000-4000-8000-000000000007',
  completionOpId: '00000000-0000-4000-8000-000000000008',
  correctionSourceOpId: '00000000-0000-4000-8000-000000000010',
  checklistId: '00000000-0000-4000-8000-000000000011',
};
const authzVersion = 7;
const authorizationRevision = 'authorization-revision-a';
const createdAt = '2026-08-30T12:00:00.000Z';
const wallNow = Date.parse('2026-08-31T12:00:00.000Z');

function producerAuthorization() {
  const now = Date.now();
  const issuedAt = new Date(now - 1_000).toISOString();
  const expiresAt = new Date(now + 24 * 60 * 60 * 1_000).toISOString();
  const principal = {
    protocolVersion: 2,
    schemaVersion: 1,
    companyId: ids.companyId,
    principalId: ids.principalId,
    email: 'tech@example.com',
    displayName: 'Tech',
    role: 'TECHNICIAN' as const,
    assignedFacilityIds: [ids.facilityId],
    authzVersion,
    issuedAt,
  };
  const lease = {
    protocolVersion: 2,
    schemaVersion: 1,
    leaseId: '00000000-0000-4000-8000-000000000012',
    companyId: ids.companyId,
    principalId: ids.principalId,
    facilityId: ids.facilityId,
    deviceId: '00000000-0000-4000-8000-000000000009',
    authzVersion,
    issuedAt,
    expiresAt,
    allowedOperationTypes: ['WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS'],
  };
  return {
    principal,
    lease,
    leaseToken: 'lease-token',
    deviceId: lease.deviceId,
    clock: new TrustedClock(
      now - 1_000,
      0,
      () => 1,
      () => now,
    ),
    killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
  };
}

async function seedProducerWorkItem(database: RealSqliteDatabase): Promise<void> {
  await database.runAsync(
    `INSERT INTO work_item(
      company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,
      server_version,tombstone,sync_state,quarantine_reason,payload_json,updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ids.companyId, ids.principalId, authzVersion, ids.facilityId, ids.localId, ids.workOrderId,
    '1', '1', 0, 'CACHED', null,
    JSON.stringify({ localId: ids.localId, workOrderId: ids.workOrderId }), createdAt,
  );
}

async function seedTerminalBatch(
  database: RealSqliteDatabase,
  options: {
    tombstone?: number;
    correctionOnly?: boolean;
    authorizationRevision?: string | null;
    operationState?: string;
    operationScope?: Partial<{
      companyId: string;
      principalId: string;
      authzVersion: number;
      facilityId: string;
    }>;
  } = {},
): Promise<void> {
  await migrateVault(database);
  const completionOnly = options.correctionOnly ?? false;
  const operationIds = completionOnly ? [ids.completionOpId] : [ids.startOpId, ids.completionOpId];
  const scope = { ...ids, authzVersion, ...options.operationScope };
  await database.runAsync(
    `INSERT INTO sync_batch(
      batch_id,company_id,principal_id,facility_id,authz_version,authorization_revision,
      offline_lease_token,envelope_digest,operation_count,sealed_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ids.batchId, ids.companyId, ids.principalId, ids.facilityId,
    authzVersion,
    options.authorizationRevision === undefined ? authorizationRevision : options.authorizationRevision,
    'lease-token', 'digest', operationIds.length, createdAt,
  );
  await database.runAsync(
    `INSERT INTO sync_batch_runtime(batch_id,state,attempt_count,updated_at)
     VALUES (?,'TERMINAL',0,?)`, ids.batchId, createdAt,
  );
  await database.runAsync(
    `INSERT INTO sync_change_convergence(batch_id,state,attempt_count,updated_at)
     VALUES (?,'CONVERGED',0,?)`, ids.batchId, createdAt,
  );
  if (completionOnly) {
    await database.runAsync(
      `INSERT INTO operation_envelope(
        op_id,batch_id,device_id,principal_id,company_id,facility_id,authz_version,
        protocol_version,schema_version,operation_type,entity_type,entity_id,correction_for_operation_id,
        base_version,client_timestamp,payload_hash,idempotency_key,device_signature,payload_json,sealed_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ids.correctionSourceOpId, 'source-batch', '00000000-0000-4000-8000-000000000009',
      ids.principalId, ids.companyId, ids.facilityId, authzVersion,
      2, 1, 'CHECKLIST_ITEM_CAS', 'WorkOrderChecklist', ids.checklistId, null,
      '1', createdAt, 'source-payload-hash', ids.correctionSourceOpId,
      'device-signature', '{}', createdAt,
    );
    await database.runAsync(
      `INSERT INTO operation_status(op_id,state,updated_at) VALUES (?,?,?)`,
      ids.correctionSourceOpId, 'CONFLICT', createdAt,
    );
  }
  for (const opId of operationIds) {
    const completion = !completionOnly && opId === ids.completionOpId;
    const operationType = completionOnly ? 'CHECKLIST_ITEM_CAS' : completion ? 'WORK_ORDER_COMPLETION_SUBMIT' : 'WORK_ORDER_START';
    const entityType = completionOnly ? 'WorkOrderChecklist' : 'WorkOrder';
    const entityId = completionOnly ? ids.checklistId : ids.workOrderId;
    const correctionForOperationId = completionOnly ? ids.correctionSourceOpId : null;
    await database.runAsync(
      `INSERT INTO operation_envelope(
        op_id,batch_id,device_id,principal_id,company_id,facility_id,authz_version,
        protocol_version,schema_version,operation_type,entity_type,entity_id,correction_for_operation_id,base_version,
        client_timestamp,payload_hash,idempotency_key,device_signature,payload_json,sealed_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      opId, ids.batchId, '00000000-0000-4000-8000-000000000009',
      scope.principalId, scope.companyId, scope.facilityId, scope.authzVersion,
      2, 1,
      operationType, entityType, entityId, correctionForOperationId, '1', createdAt, 'payload-hash', opId,
      'device-signature', '{}', createdAt,
    );
    await database.runAsync(
      `INSERT INTO operation_status(op_id,state,updated_at) VALUES (?,?,?)`,
      opId, completion ? (options.operationState ?? 'APPLIED') : 'APPLIED', createdAt,
    );
  }
  await database.runAsync(
    `INSERT INTO work_item(
      company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,
      server_version,tombstone,sync_state,quarantine_reason,payload_json,updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ids.companyId, ids.principalId, authzVersion, ids.facilityId, ids.localId, ids.workOrderId,
    '1', '1', options.tombstone ?? 0, 'APPLIED', null,
    JSON.stringify({ localId: ids.localId, workOrderId: ids.workOrderId }), createdAt,
  );
  await database.runAsync(
    `INSERT INTO work_submission_stage(
      company_id,principal_id,authz_version,facility_id,local_id,stage_index,state,
      operation_ids_json,batch_id,updated_at
    ) VALUES (?,?,?,?,?,0,'APPLIED',?,?,?)`,
    ids.companyId, ids.principalId, authzVersion, ids.facilityId, ids.localId,
    JSON.stringify(operationIds), ids.batchId, createdAt,
  );
}

function bindingInput(database: SqlDatabase, overrides: Record<string, unknown> = {}) {
  return {
    database,
    scope: {
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion,
      authorizationRevision,
      facilityId: ids.facilityId,
    },
    batchId: ids.batchId,
    localId: ids.localId,
    workOrderId: ids.workOrderId,
    correctionForOperationId: null,
    schemaVersion: 1,
    createdAt,
    wallNow: () => wallNow,
    ...overrides,
  } as const;
}

describe('durable terminal work receipt binding', () => {
  it('seals the explicit final binding in the journal transaction and reads it back exactly', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await seedProducerWorkItem(database);
    const batch = await sealQueuedBatch({
      database,
      signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2,
      schemaVersion: 1,
      deviceId: '00000000-0000-4000-8000-000000000009',
      principalId: ids.principalId,
      companyId: ids.companyId,
      facilityId: ids.facilityId,
      authzVersion,
      authorizationRevision,
      offlineLeaseToken: 'lease-token',
      authorization: producerAuthorization() as never,
      operations: [{
        opId: '00000000-0000-4000-8000-000000000013',
        operationType: 'WORK_ORDER_COMPLETION_SUBMIT',
        entityType: 'WorkOrder',
        entityId: ids.workOrderId,
        baseVersion: '2',
        payload: { expectedVersion: 2 },
        dependencyIds: [],
        clientTimestamp: createdAt,
      }],
      terminalWorkReceiptBinding: {
        localId: ids.localId,
        workOrderId: ids.workOrderId,
        correctionForOperationId: null,
      },
    });
    expect(batch.operations).toHaveLength(1);
    await expect(database.getFirstAsync<Record<string, unknown>>(
      `SELECT company_id,principal_id,authz_version,authorization_revision,facility_id,
          local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
       FROM terminal_work_receipt WHERE batch_id=?`,
      batch.batchId,
    )).resolves.toEqual(expect.objectContaining({
      company_id: ids.companyId,
      principal_id: ids.principalId,
      authz_version: authzVersion,
      authorization_revision: authorizationRevision,
      facility_id: ids.facilityId,
      local_id: ids.localId,
      work_order_id: ids.workOrderId,
      correction_for_operation_id: null,
      batch_id: batch.batchId,
      schema_version: 1,
    }));
    const atomicRows = [
      ['operation_envelope', `SELECT COUNT(*) AS count FROM operation_envelope WHERE batch_id=?`],
      ['operation_status', `SELECT COUNT(*) AS count FROM operation_status
        WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE batch_id=?)`],
      ['sync_batch', `SELECT COUNT(*) AS count FROM sync_batch WHERE batch_id=?`],
      ['sync_batch_wire', `SELECT COUNT(*) AS count FROM sync_batch_wire WHERE batch_id=?`],
      ['sync_batch_runtime', `SELECT COUNT(*) AS count FROM sync_batch_runtime WHERE batch_id=?`],
      ['terminal_work_receipt', `SELECT COUNT(*) AS count FROM terminal_work_receipt WHERE batch_id=?`],
    ] as const;
    for (const [, query] of atomicRows) {
      await expect(database.getFirstAsync<{ count: number }>(
        query, batch.batchId,
      )).resolves.toEqual({ count: 1 });
    }
    await database.closeAsync();
  });

  it('rolls back the sealed batch when the explicit binding readback fails', async () => {
    const database = new RealSqliteDatabase();
    await migrateVault(database);
    await seedProducerWorkItem(database);
    database.failReceiptReadback = true;
    await expect(sealQueuedBatch({
      database,
      signer: { signOperation: () => 'A'.repeat(86) } as never,
      protocolVersion: 2,
      schemaVersion: 1,
      deviceId: '00000000-0000-4000-8000-000000000009',
      principalId: ids.principalId,
      companyId: ids.companyId,
      facilityId: ids.facilityId,
      authzVersion,
      authorizationRevision,
      offlineLeaseToken: 'lease-token',
      authorization: producerAuthorization() as never,
      operations: [{
        opId: '00000000-0000-4000-8000-000000000014',
        operationType: 'WORK_ORDER_COMPLETION_SUBMIT',
        entityType: 'WorkOrder',
        entityId: ids.workOrderId,
        baseVersion: '2',
        payload: { expectedVersion: 2 },
        dependencyIds: [],
        clientTimestamp: createdAt,
      }],
      terminalWorkReceiptBinding: {
        localId: ids.localId,
        workOrderId: ids.workOrderId,
        correctionForOperationId: null,
      },
    })).rejects.toThrow('MOBILE_TERMINAL_WORK_RECEIPT_PERSISTENCE_FAILED');
    database.failReceiptReadback = false;
    await expect(database.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM sync_batch'))
      .resolves.toEqual({ count: 0 });
    await expect(database.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM operation_envelope'))
      .resolves.toEqual({ count: 0 });
    await expect(database.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM operation_status'))
      .resolves.toEqual({ count: 0 });
    await expect(database.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM sync_batch_wire'))
      .resolves.toEqual({ count: 0 });
    await expect(database.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM sync_batch_runtime'))
      .resolves.toEqual({ count: 0 });
    await expect(database.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM terminal_work_receipt'))
      .resolves.toEqual({ count: 0 });
    await database.closeAsync();
  });

  it.each([0, 1])('binds a terminal work receipt even when the assigned row is tombstone=%s', async (tombstone) => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database, { tombstone });
    await expect(bindTerminalWorkReceipt(bindingInput(database))).resolves.toMatchObject({
      companyId: ids.companyId,
      principalId: ids.principalId,
      authzVersion,
      authorizationRevision,
      facilityId: ids.facilityId,
      localId: ids.localId,
      workOrderId: ids.workOrderId,
      batchId: ids.batchId,
      schemaVersion: 1,
      createdAt,
    });
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: expect.objectContaining({ batchId: ids.batchId, localId: ids.localId }),
      bindingRequired: false,
    });
    await database.runAsync(
      `UPDATE work_item SET tombstone=1 WHERE company_id=? AND principal_id=? AND authz_version=?
       AND facility_id=? AND local_id=?`,
      ids.companyId, ids.principalId, authzVersion, ids.facilityId, ids.localId,
    );
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: expect.objectContaining({ batchId: ids.batchId, workOrderId: ids.workOrderId }),
      bindingRequired: false,
    });
    await database.closeAsync();
  });

  it('validates an already sealed terminal binding before local retirement', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await expect(bindTerminalWorkReceipt(bindingInput(database))).resolves.toMatchObject({ batchId: ids.batchId });
    const { database: _database, ...retirement } = bindingInput(database);
    await database.withExclusiveTransactionAsync(async (transaction) => {
      await expect(assertTerminalWorkReceiptBindingInTransaction(transaction, retirement)).resolves.toBe(true);
    });
    await database.closeAsync();
  });

  it.each([
    ['missing binding', async (_database: RealSqliteDatabase): Promise<void> => undefined],
    ['binding local identity mismatch', async (database: RealSqliteDatabase) => {
      await bindTerminalWorkReceipt(bindingInput(database));
    }],
    ['binding work-order identity mismatch', async (database: RealSqliteDatabase) => {
      await bindTerminalWorkReceipt(bindingInput(database));
    }],
    ['non-converged batch', async (database: RealSqliteDatabase) => {
      await bindTerminalWorkReceipt(bindingInput(database));
      await database.runAsync(
        `UPDATE sync_change_convergence SET state='PENDING' WHERE batch_id=?`, ids.batchId,
      );
    }],
  ] as const)('rejects local retirement when the terminal proof is %s', async (label, prepare) => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await prepare(database);
    const { database: _database, ...retirement } = bindingInput(database, {
      ...(label === 'binding local identity mismatch' ? { localId: ids.workOrderId + '-wrong' } : {}),
      ...(label === 'binding work-order identity mismatch' ? { workOrderId: ids.localId } : {}),
    });
    await expect(database.withExclusiveTransactionAsync(async (transaction) => {
      await assertTerminalWorkReceiptBindingInTransaction(transaction, retirement);
    })).rejects.toThrow('MOBILE_TERMINAL_WORK_RECEIPT_BINDING_INVALID');
    await database.closeAsync();
  });

  it('loads the immutable receipt after a crash before the mutable stage update', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await expect(bindTerminalWorkReceipt(bindingInput(database))).resolves.toMatchObject({
      batchId: ids.batchId,
      localId: ids.localId,
    });
    await database.runAsync(
      `DELETE FROM work_submission_stage WHERE batch_id=? AND company_id=? AND principal_id=?
       AND authz_version=? AND facility_id=? AND local_id=?`,
      ids.batchId, ids.companyId, ids.principalId, authzVersion, ids.facilityId, ids.localId,
    );
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: expect.objectContaining({ batchId: ids.batchId, workOrderId: ids.workOrderId }),
      bindingRequired: false,
    });
    await database.closeAsync();
  });

  it.each([
    ['queued', 'QUEUED', null],
    ['accepted', 'ACCEPTED', null],
    ['retryable', 'RETRYABLE', null],
    ['terminal pending', 'TERMINAL', 'PENDING'],
  ] as const)('does not project a binding while batch state is %s', async (_label, runtimeState, convergenceState) => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await expect(bindTerminalWorkReceipt(bindingInput(database))).resolves.toBeTruthy();
    await database.runAsync(
      `UPDATE sync_batch_runtime SET state=? WHERE batch_id=?`, runtimeState, ids.batchId,
    );
    if (convergenceState === null) {
      await database.runAsync(
        `DELETE FROM sync_change_convergence WHERE batch_id=?`, ids.batchId,
      );
    } else {
      await database.runAsync(
        `UPDATE sync_change_convergence SET state=? WHERE batch_id=?`, convergenceState, ids.batchId,
      );
    }
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: null,
      bindingRequired: false,
    });
    await database.closeAsync();
  });

  it.each([
    ['terminal needs action', 'TERMINAL', 'NEEDS_ACTION'],
    ['quarantined', 'QUARANTINED', 'CONVERGED'],
    ['frozen', 'FROZEN', null],
  ] as const)('suppresses a receipt for %s without treating it as authority', async (_label, runtimeState, convergenceState) => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await expect(bindTerminalWorkReceipt(bindingInput(database))).resolves.toBeTruthy();
    await database.runAsync(
      `UPDATE sync_batch_runtime SET state=? WHERE batch_id=?`, runtimeState, ids.batchId,
    );
    if (convergenceState === null) {
      await database.runAsync(
        `DELETE FROM sync_change_convergence WHERE batch_id=?`, ids.batchId,
      );
    } else {
      await database.runAsync(
        `UPDATE sync_change_convergence SET state=? WHERE batch_id=?`, convergenceState, ids.batchId,
      );
    }
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: null,
      bindingRequired: false,
    });
    await database.closeAsync();
  });

  it.each([
    'missing runtime row',
    'queued with converged convergence',
  ] as const)('fails closed on an impossible terminal state: %s', async (caseName) => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await expect(bindTerminalWorkReceipt(bindingInput(database))).resolves.toBeTruthy();
    if (caseName === 'missing runtime row') {
      await database.runAsync(
        `DELETE FROM sync_batch_runtime WHERE batch_id=?`, ids.batchId,
      );
    } else {
      await database.runAsync(
        `UPDATE sync_batch_runtime SET state='QUEUED' WHERE batch_id=?`, ids.batchId,
      );
    }
    await expect(loadTerminalWorkReceipt(bindingInput(database))).rejects.toThrow(
      'MOBILE_TERMINAL_WORK_RECEIPT_READ_FAILED',
    );
    await database.closeAsync();
  });

  it('binds a correction-only completion batch without copying APPLIED payload truth', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database, { correctionOnly: true });
    await expect(bindTerminalWorkReceipt(bindingInput(database, {
      correctionForOperationId: ids.correctionSourceOpId,
    }))).resolves.toMatchObject({
      localId: ids.localId,
      workOrderId: ids.workOrderId,
      correctionForOperationId: ids.correctionSourceOpId,
    });
    const stored = await database.getFirstAsync<Record<string, unknown>>(
      `SELECT * FROM terminal_work_receipt WHERE batch_id=?`, ids.batchId,
    );
    expect(stored).toEqual(expect.objectContaining({
      local_id: ids.localId,
      work_order_id: ids.workOrderId,
      schema_version: 1,
    }));
    expect(stored).not.toHaveProperty('state');
    expect(stored).not.toHaveProperty('payload_json');
    await database.closeAsync();
  });

  it.each([
    ['company', { companyId: '00000000-0000-4000-8000-000000000101' }],
    ['principal', { principalId: '00000000-0000-4000-8000-000000000102' }],
    ['authz', { authzVersion: 8 }],
    ['facility', { facilityId: '00000000-0000-4000-8000-000000000103' }],
    ['authorization revision', { authorizationRevision: 'authorization-revision-b' }],
  ] as const)('returns no receipt for a %s scope mismatch', async (_label, mismatch) => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await expect(loadTerminalWorkReceipt(bindingInput(database, {
      scope: { ...bindingInput(database).scope, ...mismatch },
    }))).resolves.toEqual({ receipt: null, bindingRequired: false });
    await database.closeAsync();
  });

  it('treats a future receipt timestamp as absent and requiring no authority', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await database.runAsync(
      `INSERT INTO terminal_work_receipt(
        company_id,principal_id,authz_version,authorization_revision,facility_id,
        local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      ids.companyId, ids.principalId, authzVersion, authorizationRevision, ids.facilityId,
      ids.localId, ids.workOrderId, null, ids.batchId, 1, '2027-01-01T00:00:00.000Z',
    );
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: null,
      bindingRequired: true,
    });
    await database.closeAsync();
  });

  it('fails closed when the batch authorization revision is legacy-null', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database, { authorizationRevision: null });
    await expect(bindTerminalWorkReceipt(bindingInput(database))).rejects.toThrow(
      'MOBILE_TERMINAL_WORK_RECEIPT_BINDING_INVALID',
    );
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: null,
      bindingRequired: false,
    });
    await database.closeAsync();
  });

  it('rejects a non-APPLIED operation status and never creates a receipt', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database, { operationState: 'CONFLICT' });
    await expect(bindTerminalWorkReceipt(bindingInput(database))).rejects.toThrow(
      'MOBILE_TERMINAL_WORK_RECEIPT_BINDING_INVALID',
    );
    await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
      receipt: null,
      bindingRequired: false,
    });
    await database.closeAsync();
  });

  it.each(['CONFLICT', 'REJECTED', 'QUARANTINED'] as const)(
    'suppresses a sealed receipt after a legitimate terminal %s result', async (state) => {
      const database = new RealSqliteDatabase();
      try {
        await seedTerminalBatch(database);
        await bindTerminalWorkReceipt(bindingInput(database));
        await database.runAsync('UPDATE operation_status SET state=? WHERE op_id=?', state, ids.completionOpId);
        await expect(loadTerminalWorkReceipt(bindingInput(database))).resolves.toEqual({
          receipt: null, bindingRequired: false,
        });
        await expect(database.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) AS count FROM terminal_work_receipt',
        )).resolves.toEqual({ count: 1 });
      } finally { await database.closeAsync(); }
    },
  );

  it.each(['UNKNOWN', 'ACCEPTED', 'missing'] as const)(
    'keeps malformed terminal operations fail-closed: %s', async (caseName) => {
      const database = new RealSqliteDatabase();
      try {
        await seedTerminalBatch(database);
        await bindTerminalWorkReceipt(bindingInput(database));
        if (caseName === 'missing') {
          await database.runAsync('DELETE FROM operation_status WHERE op_id=?', ids.completionOpId);
        } else {
          await database.runAsync('PRAGMA ignore_check_constraints=ON');
          await database.runAsync('UPDATE operation_status SET state=? WHERE op_id=?', caseName, ids.completionOpId);
        }
        await expect(loadTerminalWorkReceipt(bindingInput(database))).rejects.toThrow(
          'MOBILE_TERMINAL_WORK_RECEIPT_BINDING_INVALID',
        );
      } finally { await database.closeAsync(); }
    },
  );

  it('fails persistence and rolls back when exact readback is unavailable', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    database.failReceiptReadback = true;
    await expect(bindTerminalWorkReceipt(bindingInput(database))).rejects.toThrow(
      'MOBILE_TERMINAL_WORK_RECEIPT_PERSISTENCE_FAILED',
    );
    database.failReceiptReadback = false;
    await expect(database.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM terminal_work_receipt',
    )).resolves.toEqual({ count: 0 });
    await database.closeAsync();
  });

  it('rejects a stale owner after an awaited exact-scope read', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await bindTerminalWorkReceipt(bindingInput(database));
    let checks = 0;
    await expect(loadTerminalWorkReceipt(bindingInput(database, {
      isCurrent: () => {
        checks += 1;
        return checks < 3;
      },
    }))).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await database.closeAsync();
  });

  it('does not publish when authority switches after the binding snapshot starts', async () => {
    const database = new RealSqliteDatabase();
    await seedTerminalBatch(database);
    await bindTerminalWorkReceipt(bindingInput(database));
    let checks = 0;
    await expect(loadTerminalWorkReceipt(bindingInput(database, {
      isCurrent: () => {
        checks += 1;
        if (checks === 3) {
          database.connection.prepare(
            `UPDATE operation_status SET state='CONFLICT' WHERE op_id=?`,
          ).run(ids.completionOpId);
          return false;
        }
        return true;
      },
    }))).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(database.getFirstAsync<{ state: string }>(
      `SELECT state FROM operation_status WHERE op_id=?`, ids.completionOpId,
    )).resolves.toEqual({ state: 'APPLIED' });
    await database.closeAsync();
  });
});
