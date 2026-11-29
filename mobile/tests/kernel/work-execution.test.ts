import { DatabaseSync } from 'node:sqlite';
import type { SqlDatabase } from '@/db/types';
import { migrateVault } from '@/db/migrations';
import {
  advanceQueuedWorkForSync,
  MAX_WORK_SUBMISSION_OPERATION_IDS,
  pauseOrResumeDraft,
  persistWorkDraft,
  queueWorkDraftOffline,
  readWorkReceiptState,
  restoreWorkDraft,
  sealQueuedWorkForSync,
  startDraft,
  prepareConflictCorrectionDraft,
  type CachedAssignedWork,
  type WorkExecutionDraft,
  validateCompletionDraft,
} from '@/features/work-execution';
import { isAvailableAttachmentReceipt, parseAttachmentCompletionReceipt } from '@/evidence/upload';
import { TrustedClock } from '@/sync/trustedClock';

class WorkDatabase implements SqlDatabase {
  runs: { sql: string; params: any[] }[] = [];
  evidenceReads: { sql: string; params: any[] }[] = [];
  storedPayload: string | null = null;
  receipt: { state: string; change_state: string | null; operation_count?: number; operation_states?: string } | null = null;
  committed = false;
  operationRows: {
    op_id: string; batch_id: string; company_id: string; principal_id: string; authz_version: number;
    facility_id: string; schema_version: number; operation_type: string; entity_type: string; entity_id: string;
    base_version: string | null; payload_json: string; correction_for_operation_id: string | null;
    state: string; status: string;
  }[] = [];
  batchRows = new Map<string, {
    company_id: string;
    principal_id: string;
    authz_version: number;
    facility_id: string;
    authorization_revision: string | null;
    operation_count: number;
    runtime_state: string | null;
    convergence_state: string | null;
  }>();
  terminalReceiptRows = new Map<string, Record<string, unknown>>();
  preserveRemoteBatchStateOnApplied = false;
  workItem: {
    companyId: string;
    principalId: string;
    authzVersion: number;
    facilityId: string;
    localId: string;
    serverId: string;
    syncState: string;
    tombstone: number;
    payload: string;
  } | null = null;
  stages = new Map<number, { state: string; operation_ids_json: string; batch_id: string | null }>();
  durableEvidence: { server_id: string | null; sync_state: string; payload_json: string } | null = {
    server_id: ids.attachmentId,
    sync_state: 'REMOTE_AVAILABLE',
    payload_json: JSON.stringify({ ...ids, attachmentReceipt: {
      attachmentId: ids.attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
    } }),
  };
  durableEvidenceByLocalId = new Map<string, { server_id: string | null; sync_state: string; payload_json: string }>();
  private deferredRun: {
    pattern: RegExp;
    started: () => void;
    release: Promise<void>;
  } | null = null;
  deferNextRun(pattern: RegExp): { started: Promise<void>; release: () => void } {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    this.deferredRun = { pattern, started, release: releasePromise };
    return { started: startedPromise, release };
  }
  async execAsync() {}
  async runAsync(sql: string, ...params: any[]) {
    if (this.deferredRun?.pattern.test(sql)) {
      const deferred = this.deferredRun;
      this.deferredRun = null;
      deferred.started();
      await deferred.release;
    }
    this.runs.push({ sql, params });
    if (sql.includes('UPDATE work_item SET tombstone=1')) {
      if (this.workItem
        && this.workItem.companyId === params[1]
        && this.workItem.principalId === params[2]
        && this.workItem.authzVersion === params[3]
        && this.workItem.facilityId === params[4]
        && this.workItem.localId === params[5]
        && this.workItem.serverId === params[6]
        && this.workItem.syncState === 'APPLIED'
        && this.workItem.tombstone === 0) {
        this.workItem.tombstone = 1;
      }
    }
    if (sql.includes('UPDATE work_item SET base_version=?') && sql.includes('sync_state=?')) {
      this.storedPayload = params[3];
      if (this.workItem) {
        this.workItem.syncState = params[1];
        this.workItem.payload = params[3];
      }
    }
    if (sql.includes('INSERT INTO work_item')) {
      this.storedPayload = params[9];
      this.workItem = {
        companyId: params[0], principalId: params[1], authzVersion: params[2], facilityId: params[3],
        localId: params[4], serverId: params[5], syncState: params[7], tombstone: 0, payload: params[9],
      };
    }
    if (sql.includes('INSERT INTO operation_envelope')) {
      this.operationRows.push({
        op_id: params[0], batch_id: params[1], principal_id: params[3], company_id: params[4],
        facility_id: params[5], authz_version: params[6], schema_version: params[8],
        operation_type: params[9], entity_type: params[10],
        entity_id: params[11], base_version: params[12], payload_json: params[17],
        correction_for_operation_id: params[19] ?? null, state: 'QUEUED', status: 'QUEUED',
      });
    }
    if (sql.includes('INSERT INTO sync_batch(')) {
      this.batchRows.set(params[0], {
        company_id: params[1], principal_id: params[2], facility_id: params[3],
        authz_version: params[4], authorization_revision: params[5],
        operation_count: params[8], runtime_state: null, convergence_state: null,
      });
    }
    if (sql.includes('INSERT INTO terminal_work_receipt(')) {
      this.terminalReceiptRows.set(params[8], {
        company_id: params[0], principal_id: params[1], authz_version: params[2],
        authorization_revision: params[3], facility_id: params[4], local_id: params[5],
        work_order_id: params[6], correction_for_operation_id: params[7], batch_id: params[8],
        schema_version: params[9], created_at: params[10],
      });
    }
    if (sql.includes('DELETE FROM work_submission_stage')) this.stages.clear();
    if (sql.includes('INSERT INTO work_submission_stage')) {
      this.stages.set(params[5], { state: 'QUEUED', operation_ids_json: params[6], batch_id: null });
    }
    if (sql.includes("UPDATE work_submission_stage SET state='SEALED'")) {
      const stage = this.stages.get(params[7]);
      if (stage) this.stages.set(params[7], { ...stage, state: 'SEALED', batch_id: params[0] });
    }
    if (sql.includes("UPDATE work_submission_stage SET state='APPLIED'")) {
      const stage = this.stages.get(params[6]);
      if (stage) this.stages.set(params[6], { ...stage, state: 'APPLIED' });
      const batchId = params[7];
      if (!this.preserveRemoteBatchStateOnApplied) {
        this.operationRows = this.operationRows.map((row) => row.batch_id === batchId
          ? { ...row, state: 'APPLIED', status: 'APPLIED' }
          : row);
        const batch = this.batchRows.get(batchId);
        if (batch) this.batchRows.set(batchId, {
          ...batch, runtime_state: 'TERMINAL', convergence_state: 'CONVERGED',
        });
      }
    }
    return { changes: 1, lastInsertRowId: 0 };
  }
  async getFirstAsync<T>(sql: string, ...params: any[]) {
    if (sql.includes('FROM evidence_metadata')) {
      this.evidenceReads.push({ sql, params });
      return (this.durableEvidenceByLocalId.get(params.at(-1)) ?? this.durableEvidence) as T;
    }
    if (sql.includes('FROM sync_batch b')) {
      return (this.batchRows.get(params[0]) ?? null) as T | null;
    }
    if (sql.includes('FROM terminal_work_receipt')) {
      return (this.terminalReceiptRows.get(params.at(-1)) ?? null) as T | null;
    }
    if (sql.includes('FROM sync_batch_runtime')) return this.receipt as T;
    if (sql.includes('FROM work_submission_stage')) {
      return (this.stages.get(params[5]) ?? null) as T | null;
    }
    if (sql.includes('FROM operation_envelope e') && sql.includes('JOIN operation_status')) {
      const source = this.operationRows.find((row) => row.op_id === params[0]
        && row.company_id === params[1] && row.principal_id === params[2]
        && row.authz_version === params[3] && row.facility_id === params[4]) ?? null;
      return (source ? { ...source, status: source.state } : null) as T | null;
    }
    if (sql.includes('SELECT payload_json FROM work_item') && this.storedPayload) {
      return { payload_json: this.storedPayload } as T;
    }
    if (sql.includes('FROM work_item') && this.workItem
      && this.workItem.companyId === params[0]
      && this.workItem.principalId === params[1]
      && this.workItem.authzVersion === params[2]
      && this.workItem.facilityId === params[3]
      && this.workItem.localId === params[4]) {
      return {
        company_id: this.workItem.companyId,
        principal_id: this.workItem.principalId,
        authz_version: this.workItem.authzVersion,
        facility_id: this.workItem.facilityId,
        local_id: this.workItem.localId,
        server_id: this.workItem.serverId,
        sync_state: this.workItem.syncState,
        tombstone: this.workItem.tombstone,
        payload_json: this.workItem.payload,
      } as T;
    }
    if (sql.includes('FROM work_item') && this.storedPayload) return { payload_json: this.storedPayload } as T;
    return null;
  }
  async getAllAsync<T>(sql: string, ...params: any[]) {
    if (sql.includes('FROM operation_envelope') && sql.includes('WHERE e.batch_id=?')) {
      return this.operationRows.filter((row) => row.batch_id === params[0])
        .map((row) => ({ ...row, status: row.state })) as T[];
    }
    if (sql.includes('FROM operation_envelope')) {
      const requested = new Set(params.slice(4));
      return this.operationRows.filter((row) => requested.has(row.op_id))
        .map((row) => ({ ...row, status: row.state })) as T[];
    }
    return [] as T[];
  }
  async withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>) {
    const snapshot = {
      runs: [...this.runs],
      storedPayload: this.storedPayload,
      receipt: this.receipt && { ...this.receipt },
      committed: this.committed,
      operationRows: this.operationRows.map((row) => ({ ...row })),
      batchRows: new Map([...this.batchRows].map(([key, row]) => [key, { ...row }])),
      terminalReceiptRows: new Map([...this.terminalReceiptRows].map(([key, row]) => [key, { ...row }])),
      workItem: this.workItem && { ...this.workItem },
      preserveRemoteBatchStateOnApplied: this.preserveRemoteBatchStateOnApplied,
      stages: new Map([...this.stages].map(([key, value]) => [key, { ...value }])),
    };
    try {
      await task(this);
      this.committed = true;
    } catch (error) {
      this.runs = snapshot.runs;
      this.storedPayload = snapshot.storedPayload;
      this.receipt = snapshot.receipt;
      this.committed = snapshot.committed;
      this.operationRows = snapshot.operationRows;
      this.batchRows = snapshot.batchRows;
      this.terminalReceiptRows = snapshot.terminalReceiptRows;
      this.workItem = snapshot.workItem;
      this.preserveRemoteBatchStateOnApplied = snapshot.preserveRemoteBatchStateOnApplied;
      this.stages = snapshot.stages;
      throw error;
    }
  }
  async closeAsync() {}
}

class RealFinalAdvanceDatabase implements SqlDatabase {
  readonly connection = new DatabaseSync(':memory:');
  onRetirement: (() => void) | null = null;

  async execAsync(sql: string): Promise<void> {
    this.connection.exec(sql);
  }

  async runAsync(sql: string, ...params: any[]): Promise<{ changes: number; lastInsertRowId: number }> {
    const result = this.connection.prepare(sql).run(...params);
    if (sql.includes('UPDATE work_item SET tombstone=1')) this.onRetirement?.();
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  }

  async getFirstAsync<T>(sql: string, ...params: any[]): Promise<T | null> {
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
  companyId: '00000000-0000-4000-8000-000000000001', principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003', deviceId: '00000000-0000-4000-8000-000000000004',
  workOrderId: '00000000-0000-4000-8000-000000000005', localId: '00000000-0000-4000-8000-000000000006',
  partId: '00000000-0000-4000-8000-000000000007', attachmentId: '00000000-0000-4000-8000-000000000008',
  checklist: ['00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000013'] as const,
};
const finalAdvanceIds = {
  batchId: '00000000-0000-4000-8000-000000000009',
  completionOpId: '00000000-0000-4000-8000-000000000010',
  correctionSourceOpId: '00000000-0000-4000-8000-000000000014',
  correctionSourceBatchId: '00000000-0000-4000-8000-000000000015',
  siblingFacilityId: '00000000-0000-4000-8000-000000000099',
} as const;
const work: CachedAssignedWork = {
  ...ids,
  checklistItems: ids.checklist.map((id, index) => ({ id, description: `Checklist ${index + 1}`, expectedCompleted: false })),
  meteredPartId: ids.partId, meterExpectedVersion: 4,
  baseVersion: '7', title: 'Server-provided work', assetName: 'Server-provided asset', updatedAt: '2026-08-05T00:00:00.000Z',
};
const evidence = {
  ...ids, clientEvidenceId: ids.localId, idempotencyKey: ids.localId, opaqueFileName: `${ids.localId}.bin`, mimeType: 'image/jpeg' as const,
  plaintextSha256: 'a'.repeat(64), plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY' as const,
  createdAt: '2026-08-05T00:00:00.000Z',
};
const availableAttachment = parseAttachmentCompletionReceipt({
  attachmentId: ids.attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
});
function completeDraft(): WorkExecutionDraft {
  const draft = startDraft(work, '2026-08-05T00:00:00.000Z');
  if (!draft.meter) throw new Error('TEST_FIXTURE_METER_MISSING');
  return {
    ...draft,
    checklist: draft.checklist.map((item) => ({ ...item, answer: 'YES' as const })) as unknown as WorkExecutionDraft['checklist'],
    meter: { ...draft.meter, value: '901.5' }, evidence,
  };
}

function finalAdvanceDraft(correctionForOpId: string | null = null): WorkExecutionDraft {
  const draft = startDraft({
    ...work,
    checklistItems: [],
    meteredPartId: null,
    meterExpectedVersion: null,
  }, '2026-08-05T00:00:00.000Z');
  return {
    ...draft,
    status: 'APPLIED',
    batchId: finalAdvanceIds.batchId,
    submissionOperationIds: [finalAdvanceIds.completionOpId],
    submissionBatchIds: [finalAdvanceIds.batchId],
    submissionStage: correctionForOpId === null ? 1 : 0,
    correctionForOpId,
  };
}

type RealFinalAdvanceSeedOptions = {
  binding?: 'valid' | 'missing' | 'local-mismatch' | 'work-order-mismatch';
  convergenceState?: 'CONVERGED' | 'PENDING';
  includeSibling?: boolean;
  nonCompletionCorrection?: boolean;
};

async function seedRealFinalAdvanceState(
  database: RealFinalAdvanceDatabase,
  options: RealFinalAdvanceSeedOptions = {},
): Promise<WorkExecutionDraft> {
  await migrateVault(database);
  const now = '2026-08-05T00:00:00.000Z';
  const correctionSourceOpId = options.nonCompletionCorrection ? finalAdvanceIds.correctionSourceOpId : null;
  const draft = finalAdvanceDraft(correctionSourceOpId);
  const operationWorkOrderId = options.binding === 'work-order-mismatch'
    ? `${ids.workOrderId}-wrong`
    : ids.workOrderId;
  const operationType = options.nonCompletionCorrection
    ? 'CHECKLIST_ITEM_CAS'
    : 'WORK_ORDER_COMPLETION_SUBMIT';
  const entityType = options.nonCompletionCorrection ? 'WorkOrderChecklist' : 'WorkOrder';
  const entityId = options.nonCompletionCorrection ? ids.checklist[0] : operationWorkOrderId;
  await database.runAsync(
    `INSERT INTO sync_batch(
      batch_id,company_id,principal_id,facility_id,authz_version,authorization_revision,
      offline_lease_token,envelope_digest,operation_count,sealed_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    finalAdvanceIds.batchId, ids.companyId, ids.principalId, ids.facilityId, ids.authzVersion,
    'authorization-revision-a', 'lease-token', 'digest', 1, now,
  );
  await database.runAsync(
    `INSERT INTO sync_batch_runtime(batch_id,state,attempt_count,updated_at)
     VALUES (?,'TERMINAL',0,?)`, finalAdvanceIds.batchId, now,
  );
  await database.runAsync(
    `INSERT INTO sync_change_convergence(batch_id,state,attempt_count,updated_at)
     VALUES (?,?,0,?)`, finalAdvanceIds.batchId, options.convergenceState ?? 'CONVERGED', now,
  );
  await database.runAsync(
    `INSERT INTO operation_envelope(
      op_id,batch_id,device_id,principal_id,company_id,facility_id,authz_version,
      protocol_version,schema_version,operation_type,entity_type,entity_id,correction_for_operation_id,
      base_version,client_timestamp,payload_hash,idempotency_key,device_signature,payload_json,sealed_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    finalAdvanceIds.completionOpId, finalAdvanceIds.batchId, ids.deviceId, ids.principalId, ids.companyId, ids.facilityId,
    ids.authzVersion, 2, 1, operationType, entityType, entityId, correctionSourceOpId,
    '7', now, 'payload-hash', finalAdvanceIds.completionOpId, 'device-signature', '{}', now,
  );
  await database.runAsync(
    `INSERT INTO operation_status(op_id,state,updated_at) VALUES (?,?,?)`,
    finalAdvanceIds.completionOpId, 'APPLIED', now,
  );
  if (options.nonCompletionCorrection) {
    await database.runAsync(
      `INSERT INTO operation_envelope(
        op_id,batch_id,device_id,principal_id,company_id,facility_id,authz_version,
        protocol_version,schema_version,operation_type,entity_type,entity_id,correction_for_operation_id,
        base_version,client_timestamp,payload_hash,idempotency_key,device_signature,payload_json,sealed_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      finalAdvanceIds.correctionSourceOpId, finalAdvanceIds.correctionSourceBatchId, ids.deviceId, ids.principalId,
      ids.companyId, ids.facilityId, ids.authzVersion, 2, 1, operationType, entityType, entityId, null,
      '7', now, 'source-payload-hash', finalAdvanceIds.correctionSourceOpId, 'source-device-signature', '{}', now,
    );
    await database.runAsync(
      `INSERT INTO operation_status(op_id,state,updated_at) VALUES (?,?,?)`,
      finalAdvanceIds.correctionSourceOpId, 'CONFLICT', now,
    );
  }
  await database.runAsync(
    `INSERT INTO work_item(
      company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,
      server_version,tombstone,sync_state,quarantine_reason,payload_json,updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.localId, ids.workOrderId,
    '7', '8', 0, 'APPLIED', null,
    JSON.stringify({ localId: ids.localId, workOrderId: ids.workOrderId }), now,
  );
  if (options.includeSibling) {
    await database.runAsync(
      `INSERT INTO work_item(
        company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,
        server_version,tombstone,sync_state,quarantine_reason,payload_json,updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ids.companyId, ids.principalId, ids.authzVersion, finalAdvanceIds.siblingFacilityId, `${ids.localId}-sibling`, ids.workOrderId,
      '7', '8', 0, 'APPLIED', null,
      JSON.stringify({ localId: `${ids.localId}-sibling`, workOrderId: ids.workOrderId }), now,
    );
  }
  await database.runAsync(
    `INSERT INTO work_submission_stage(
      company_id,principal_id,authz_version,facility_id,local_id,stage_index,state,
      operation_ids_json,batch_id,updated_at
    ) VALUES (?,?,?,?,?,?,'SEALED',?,?,?)`,
    ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.localId,
    draft.submissionStage, JSON.stringify([finalAdvanceIds.completionOpId]), finalAdvanceIds.batchId, now,
  );
  if (options.binding !== 'missing') {
    const bindingLocalId = options.binding === 'local-mismatch'
      ? `${ids.localId}-wrong`
      : ids.localId;
    await database.runAsync(
      `INSERT INTO terminal_work_receipt(
        company_id,principal_id,authz_version,authorization_revision,facility_id,
        local_id,work_order_id,correction_for_operation_id,batch_id,schema_version,created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      ids.companyId, ids.principalId, ids.authzVersion, 'authorization-revision-a', ids.facilityId,
      bindingLocalId, operationWorkOrderId, correctionSourceOpId, finalAdvanceIds.batchId, 1, now,
    );
  }
  return draft;
}

async function readRealFinalWorkItem(
  database: RealFinalAdvanceDatabase,
  facilityId = ids.facilityId,
  localId = ids.localId,
): Promise<{ server_id: string | null; sync_state: string; tombstone: number } | null> {
  return database.getFirstAsync(
    `SELECT server_id,sync_state,tombstone FROM work_item
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
    ids.companyId, ids.principalId, ids.authzVersion, facilityId, localId,
  );
}

function context(database: SqlDatabase, role: 'TECHNICIAN' | 'VIEWER' | 'REQUESTER' = 'TECHNICIAN') {
  let id = 20;
  const principal = {
    protocolVersion: 2, schemaVersion: 1, companyId: ids.companyId, principalId: ids.principalId,
    email: 'tech@example.com', displayName: 'Tech', role,
    assignedFacilityIds: [ids.facilityId], authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z',
  };
  const lease = {
    protocolVersion: 2, schemaVersion: 1, leaseId: '00000000-0000-4000-8000-000000000014',
    companyId: ids.companyId, principalId: ids.principalId, facilityId: ids.facilityId, deviceId: ids.deviceId,
    authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-12T00:00:00.000Z',
    allowedOperationTypes: ['WORK_ORDER_START', 'CHECKLIST_ITEM_CAS', 'MEASUREMENT_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND', 'WORK_ORDER_COMPLETION_SUBMIT'],
  };
  return {
    database,
    signer: { signOperation: () => 'A'.repeat(86) } as never,
    authorization: {
      principal, lease, leaseToken: 'signed-lease', deviceId: ids.deviceId,
      clock: new TrustedClock(Date.parse('2026-08-05T00:00:00Z'), 1, () => 2, () => Date.parse('2026-08-05T00:00:00.001Z')),
      killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false },
    },
    protocolVersion: 2, schemaVersion: 1, deviceId: ids.deviceId, authzVersion: 7,
    authorizationRevision: 'authorization-revision-a',
    offlineLeaseToken: 'signed-lease', role,
    randomId: () => `00000000-0000-4000-8000-${String(id++).padStart(12, '0')}`,
    now: () => new Date('2026-08-05T01:00:00.000Z'),
  };
}

describe('P0 work execution adapter', () => {
  it('queues and seals a non-metered work order without inventing checklist or measurement operations', async () => {
    const database = new WorkDatabase();
    const started = startDraft({
      ...work,
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
    }, '2026-08-05T00:00:00.000Z');
    const pending = await queueWorkDraftOffline(database, { ...started, evidence });
    const submissionContext = context(database);
    let current = await sealQueuedWorkForSync(submissionContext, pending, availableAttachment);
    while (current.status !== 'APPLIED') {
      current = await advanceQueuedWorkForSync(submissionContext, { ...current, status: 'APPLIED' });
    }

    const batches = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))
      .map(({ params }) => JSON.parse(params[3]));
    const operationTypes = batches.flatMap((batch) => batch.operations.map((entry: any) => entry.operationType));
    expect(operationTypes).toEqual([
      'WORK_ORDER_START',
      'EVIDENCE_DESCRIPTOR_APPEND',
      'WORK_ORDER_COMPLETION_SUBMIT',
    ]);
  });

  it('counts only active timer segments across a hostile long pause', () => {
    const before = completeDraft();
    const paused = pauseOrResumeDraft(before, '2026-08-05T00:01:00.000Z');
    const resumed = pauseOrResumeDraft(paused, '2026-08-05T08:01:00.000Z');
    const pausedAgain = pauseOrResumeDraft(resumed, '2026-08-05T08:01:30.000Z');
    expect(paused.pausedAt).not.toBeNull();
    expect(resumed.pausedAt).toBeNull();
    expect(paused.elapsedSeconds).toBe(60);
    expect(resumed.elapsedSeconds).toBe(60);
    expect(pausedAgain.elapsedSeconds).toBe(90);
    expect(resumed.checklist).toEqual(before.checklist);
    expect(resumed.meter).toEqual(before.meter);
    expect(resumed.evidence).toEqual(before.evidence);
  });

  it('durably saves offline submit as PENDING_EVIDENCE before returning and restores it after relaunch', async () => {
    const database = new WorkDatabase();
    const queued = await queueWorkDraftOffline(database, completeDraft(), new Date('2026-08-05T00:02:00.000Z'));
    expect(database.committed).toBe(true);
    expect(queued.status).toBe('PENDING_EVIDENCE');
    expect(queued.batchId).toBeNull();
    const restored = await restoreWorkDraft({ database, ...ids });
    expect(restored).toMatchObject({ status: 'PENDING_EVIDENCE', meter: { value: '901.5' } });
  });

  it('still queues and seals a legacy "12.125" meter value: the locale-aware grouped check is input-time only', async () => {
    const database = new WorkDatabase();
    const draft = completeDraft();
    const legacy = { ...draft, meter: { ...draft.meter!, value: '12.125' } };
    await expect(queueWorkDraftOffline(database, legacy, new Date('2026-08-05T00:02:00.000Z'))).resolves.toMatchObject({ status: 'PENDING_EVIDENCE' });
    expect(() => validateCompletionDraft(legacy)).not.toThrow();
    expect(() => validateCompletionDraft({ ...legacy, meter: { ...draft.meter!, value: '1.2345' } })).toThrow('MEASUREMENT_INVALID');
  });

  it('does not infer ACCEPTED or APPLIED from connectivity and keeps those receipts distinct', async () => {
    const database = new WorkDatabase();
    database.receipt = { state: 'ACCEPTED', change_state: null };
    await expect(readWorkReceiptState({ database, batchId: 'batch' })).resolves.toBe('ACCEPTED');
    database.receipt = { state: 'TERMINAL', change_state: 'PENDING', operation_count: 1, operation_states: '["APPLIED"]' };
    await expect(readWorkReceiptState({ database, batchId: 'batch' })).resolves.toBe('ACCEPTED');
    database.receipt = { state: 'TERMINAL', change_state: 'CONVERGED', operation_count: 1, operation_states: '["APPLIED"]' };
    await expect(readWorkReceiptState({ database, batchId: 'batch' })).resolves.toBe('APPLIED');
  });

  it('seals the durable submission chain in dependency-safe batches only after an opaque attachment is available', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft(), new Date('2026-08-05T00:02:00.000Z'));
    const submissionContext = context(database);
    let sealed = await sealQueuedWorkForSync(submissionContext, pending, availableAttachment);
    expect(sealed).toMatchObject({ status: 'QUEUED', submissionStage: 0 });
    sealed = await advanceQueuedWorkForSync(submissionContext, { ...sealed, status: 'APPLIED' });
    expect(sealed).toMatchObject({ status: 'QUEUED', submissionStage: 1 });
    sealed = await advanceQueuedWorkForSync(submissionContext, { ...sealed, status: 'APPLIED' });
    expect(sealed).toMatchObject({ status: 'QUEUED', submissionStage: 2 });
    sealed = await advanceQueuedWorkForSync(submissionContext, { ...sealed, status: 'APPLIED' });
    expect(sealed).toMatchObject({ status: 'APPLIED', submissionStage: 2 });
    const batches = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))
      .map(({ params }) => JSON.parse(params[3]));
    expect(batches.map((batch) => batch.operations.length)).toEqual([1, 3, 3]);
    expect(batches[0].operations[0].operationType).toBe('WORK_ORDER_START');
    expect(batches[1].operations.every((entry: any) => entry.operationType === 'CHECKLIST_ITEM_CAS')).toBe(true);
    expect(batches[2].operations.find((entry: any) => entry.operationType === 'EVIDENCE_DESCRIPTOR_APPEND').payload)
      .toEqual({ attachmentId: ids.attachmentId, evidenceKind: 'PHOTO' });
    expect(batches[2].operations.find((entry: any) => entry.operationType === 'MEASUREMENT_APPEND'))
      .toMatchObject({ entityId: ids.partId, payload: { reading: 901.5, expectedVersion: 4 } });
    const completion = batches[2].operations.find((entry: any) => entry.operationType === 'WORK_ORDER_COMPLETION_SUBMIT');
    expect(completion).toMatchObject({ baseVersion: '8', payload: { expectedVersion: 8 } });
    expect(completion.payload.actualHours).toBeCloseTo(2 / 60);
  });

  it('retires the exact local applied work item only after its terminal receipt converges', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    const submissionContext = context(database);
    let current = await sealQueuedWorkForSync(submissionContext, pending, availableAttachment);
    while (current.submissionStage !== 2) {
      current = await advanceQueuedWorkForSync(submissionContext, { ...current, status: 'APPLIED' });
    }
    const finalBatchId = current.batchId!;
    expect(database.terminalReceiptRows.has(finalBatchId)).toBe(true);
    expect(database.workItem).toMatchObject({
      serverId: ids.workOrderId,
      syncState: 'QUEUED',
      tombstone: 0,
    });

    const completed = await advanceQueuedWorkForSync(
      submissionContext,
      { ...current, status: 'APPLIED' },
    );

    expect(completed).toMatchObject({ status: 'APPLIED', batchId: finalBatchId, submissionStage: 2 });
    expect(database.workItem).toMatchObject({
      serverId: ids.workOrderId,
      syncState: 'APPLIED',
      tombstone: 1,
    });
  });

  it('fails closed and keeps the local work item active when the final receipt binding is missing', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    const submissionContext = context(database);
    let current = await sealQueuedWorkForSync(submissionContext, pending, availableAttachment);
    while (current.submissionStage !== 2) {
      current = await advanceQueuedWorkForSync(submissionContext, { ...current, status: 'APPLIED' });
    }
    const finalBatchId = current.batchId!;
    database.terminalReceiptRows.delete(finalBatchId);

    await expect(advanceQueuedWorkForSync(
      submissionContext,
      { ...current, status: 'APPLIED' },
    )).rejects.toThrow('MOBILE_TERMINAL_WORK_RECEIPT_BINDING_INVALID');

    expect(database.workItem).toMatchObject({ syncState: 'QUEUED', tombstone: 0 });
    expect(database.stages.get(2)).toMatchObject({ state: 'SEALED', batch_id: finalBatchId });
  });

  it('retires only the exact applied work item after real SQLite terminal proof converges', async () => {
    const database = new RealFinalAdvanceDatabase();
    const draft = await seedRealFinalAdvanceState(database, { includeSibling: true });
    const submissionContext = context(database);

    await expect(advanceQueuedWorkForSync(submissionContext, draft)).resolves.toMatchObject({
      status: 'APPLIED', batchId: finalAdvanceIds.batchId, submissionStage: 1,
    });
    await expect(readWorkReceiptState({ database, batchId: finalAdvanceIds.batchId })).resolves.toBe('APPLIED');
    await expect(readRealFinalWorkItem(database)).resolves.toEqual({
      server_id: ids.workOrderId, sync_state: 'APPLIED', tombstone: 1,
    });
    await expect(readRealFinalWorkItem(
      database, finalAdvanceIds.siblingFacilityId, `${ids.localId}-sibling`,
    )).resolves.toEqual({
      server_id: ids.workOrderId, sync_state: 'APPLIED', tombstone: 0,
    });
    await expect(database.getFirstAsync<{ state: string; batch_id: string }>(
      `SELECT state,batch_id FROM work_submission_stage
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND stage_index=1`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.localId,
    )).resolves.toEqual({ state: 'APPLIED', batch_id: finalAdvanceIds.batchId });
    await database.closeAsync();
  });

  it('keeps active work visible after an applied non-completion correction receipt', async () => {
    const database = new RealFinalAdvanceDatabase();
    const draft = await seedRealFinalAdvanceState(database, { nonCompletionCorrection: true });

    await expect(advanceQueuedWorkForSync(context(database), draft)).resolves.toMatchObject({
      status: 'APPLIED', batchId: finalAdvanceIds.batchId,
      correctionForOpId: finalAdvanceIds.correctionSourceOpId,
    });
    await expect(readWorkReceiptState({ database, batchId: finalAdvanceIds.batchId })).resolves.toBe('APPLIED');
    await expect(readRealFinalWorkItem(database)).resolves.toEqual({
      server_id: ids.workOrderId, sync_state: 'APPLIED', tombstone: 0,
    });
    await database.closeAsync();
  });

  it.each([
    ['missing binding', { binding: 'missing' as const }],
    ['mismatched local binding', { binding: 'local-mismatch' as const }],
    ['mismatched work-order binding', { binding: 'work-order-mismatch' as const }],
    ['non-converged batch', { convergenceState: 'PENDING' as const }],
  ] as const)('rolls back real SQLite final retirement when proof is %s', async (_label, options) => {
    const database = new RealFinalAdvanceDatabase();
    const draft = await seedRealFinalAdvanceState(database, { ...options, includeSibling: true });

    await expect(advanceQueuedWorkForSync(context(database), draft)).rejects.toThrow(
      'MOBILE_TERMINAL_WORK_RECEIPT_BINDING_INVALID',
    );
    await expect(readRealFinalWorkItem(database)).resolves.toEqual({
      server_id: ids.workOrderId, sync_state: 'APPLIED', tombstone: 0,
    });
    await expect(readRealFinalWorkItem(
      database, finalAdvanceIds.siblingFacilityId, `${ids.localId}-sibling`,
    )).resolves.toEqual({
      server_id: ids.workOrderId, sync_state: 'APPLIED', tombstone: 0,
    });
    await expect(database.getFirstAsync<{ state: string; batch_id: string }>(
      `SELECT state,batch_id FROM work_submission_stage
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND stage_index=1`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.localId,
    )).resolves.toEqual({ state: 'SEALED', batch_id: finalAdvanceIds.batchId });
    await database.closeAsync();
  });

  it('rolls back real SQLite retirement when the runtime fences after the tombstone write', async () => {
    const database = new RealFinalAdvanceDatabase();
    const draft = await seedRealFinalAdvanceState(database, { includeSibling: true });
    let current = true;
    database.onRetirement = () => { current = false; };

    await expect(advanceQueuedWorkForSync({
      ...context(database),
      isRuntimeCurrent: () => current,
    }, draft)).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    await expect(readRealFinalWorkItem(database)).resolves.toEqual({
      server_id: ids.workOrderId, sync_state: 'APPLIED', tombstone: 0,
    });
    await expect(readRealFinalWorkItem(
      database, finalAdvanceIds.siblingFacilityId, `${ids.localId}-sibling`,
    )).resolves.toEqual({
      server_id: ids.workOrderId, sync_state: 'APPLIED', tombstone: 0,
    });
    await expect(database.getFirstAsync<{ state: string; batch_id: string }>(
      `SELECT state,batch_id FROM work_submission_stage
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND stage_index=1`,
      ids.companyId, ids.principalId, ids.authzVersion, ids.facilityId, ids.localId,
    )).resolves.toEqual({ state: 'SEALED', batch_id: finalAdvanceIds.batchId });
    await database.closeAsync();
  });

  it('migrates legacy single evidence and seals one descriptor operation per typed evidence item', async () => {
    const database = new WorkDatabase();
    const fileEvidence = {
      ...evidence,
      localId: '00000000-0000-4000-8000-000000000081',
      clientEvidenceId: '00000000-0000-4000-8000-000000000081',
      idempotencyKey: '00000000-0000-4000-8000-000000000081',
      opaqueFileName: '00000000-0000-4000-8000-000000000081.bin',
      kind: 'FILE' as const,
      mimeType: 'application/pdf' as const,
      displayName: 'manual.pdf',
      protectionVersion: 2 as const,
      metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM' as const,
    };
    const signatureEvidence = {
      ...evidence,
      localId: '00000000-0000-4000-8000-000000000082',
      clientEvidenceId: '00000000-0000-4000-8000-000000000082',
      idempotencyKey: '00000000-0000-4000-8000-000000000082',
      opaqueFileName: '00000000-0000-4000-8000-000000000082.bin',
      kind: 'SIGNATURE' as const,
      mimeType: 'image/png' as const,
      displayName: 'signature.png',
      protectionVersion: 2 as const,
      metadataProtection: 'SIGNATURE_PNG_ANCILLARY_STRIPPED' as const,
    };
    const attachmentIds = [ids.attachmentId,
      '00000000-0000-4000-8000-000000000083',
      '00000000-0000-4000-8000-000000000084'] as const;
    const evidenceItems = [evidence, fileEvidence, signatureEvidence] as const;
    const receipts = evidenceItems.map((item, index) => parseAttachmentCompletionReceipt({
      attachmentId: attachmentIds[index]!, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
    }));
    const availableReceipts = receipts.filter(isAvailableAttachmentReceipt);
    expect(availableReceipts).toHaveLength(evidenceItems.length);
    evidenceItems.forEach((item, index) => {
      database.durableEvidenceByLocalId.set(item.localId, {
        server_id: attachmentIds[index]!,
        sync_state: 'REMOTE_AVAILABLE',
        payload_json: JSON.stringify({ ...item, attachmentReceipt: receipts[index] }),
      });
    });

    const pending = await queueWorkDraftOffline(database, {
      ...completeDraft(),
      evidence: null,
      evidenceItems,
    });
    const submissionContext = context(database);
    let current = await sealQueuedWorkForSync(submissionContext, pending, availableReceipts);
    while (current.status !== 'APPLIED') {
      current = await advanceQueuedWorkForSync(submissionContext, { ...current, status: 'APPLIED' });
    }
    const finalBatch = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))
      .map(({ params }) => JSON.parse(params[3]))
      .at(-1);
    const descriptors = finalBatch.operations.filter((entry: any) => entry.operationType === 'EVIDENCE_DESCRIPTOR_APPEND');
    expect(descriptors.map((entry: any) => entry.payload.attachmentId).sort()).toEqual([...attachmentIds].sort());
    const expectedKindByAttachment = new Map(evidenceItems.map((item, index) => [
      attachmentIds[index]!,
      ('kind' in item ? item.kind : undefined)
        ?? (item.mimeType === 'image/jpeg' ? 'PHOTO' : item.mimeType === 'application/pdf' ? 'FILE' : 'SIGNATURE'),
    ]));
    descriptors.forEach((entry: any) => {
      expect(entry.payload.evidenceKind).toBe(expectedKindByAttachment.get(entry.payload.attachmentId));
    });
    expect(finalBatch.operations.at(-1).dependencyIds.sort()).toEqual(descriptors.map((entry: any) => entry.opId).sort());
    expect(current.remoteAttachmentIds).toEqual(evidenceItems.map((item, index) => ({
      evidenceLocalId: item.localId,
      attachmentId: attachmentIds[index],
    })));

    database.storedPayload = JSON.stringify({ ...completeDraft(), evidenceItems: undefined });
    const migrated = await restoreWorkDraft({ database, ...ids });
    expect(migrated?.evidenceItems).toHaveLength(1);
    expect(migrated?.evidenceItems[0]).toMatchObject({
      localId: evidence.localId,
      mimeType: 'image/jpeg',
      state: 'READY',
    });
    expect(migrated?.evidence).toBeUndefined();
  });

  it('fails before persistence when a cached work order carries a non-numeric base version', async () => {
    const database = new WorkDatabase();
    await expect(queueWorkDraftOffline(database, { ...completeDraft(), baseVersion: 'hostile-version' }))
      .rejects.toThrow('WORK_BASE_VERSION_INVALID');
    expect(database.runs).toHaveLength(0);
  });

  it('never seals from a pending scan receipt or connectivity alone', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    const pendingScan = parseAttachmentCompletionReceipt({
      attachmentId: ids.attachmentId, state: 'PENDING_SCAN', scannerStatus: 'PENDING', available: false,
    });
    await expect(sealQueuedWorkForSync(context(database), pending, pendingScan as never))
      .rejects.toThrow('WORK_ATTACHMENT_NOT_AVAILABLE');
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO operation_envelope'))).toBe(false);
  });

  it('appends optional time, comment and inventory consumption without blind overwrites', async () => {
    const database = new WorkDatabase();
    const enriched: WorkExecutionDraft = {
      ...completeDraft(),
      captureTimeEntry: true,
      comment: 'Seal replaced and area cleaned.',
      inventoryConsumptions: [{
        inventoryItemId: '00000000-0000-4000-8000-000000000031',
        name: 'Seal kit',
        quantity: '1.5',
        expectedVersion: 6,
      }],
    };
    const pending = await queueWorkDraftOffline(database, enriched, new Date('2026-08-05T00:02:00.000Z'));
    expect(pending).toMatchObject({ activeSegmentStartedAt: null, elapsedSeconds: 120 });
    expect(pending.submissionOperationIds).toHaveLength(10);
    const submissionContext = context(database);
    submissionContext.authorization.lease.allowedOperationTypes.push(
      'TIME_ENTRY_APPEND', 'COMMENT_APPEND', 'INVENTORY_CONSUMPTION_APPEND',
    );
    let current = await sealQueuedWorkForSync(submissionContext, pending, availableAttachment);
    while (current.status !== 'APPLIED') {
      current = await advanceQueuedWorkForSync(submissionContext, { ...current, status: 'APPLIED' });
    }
    const finalBatch = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))
      .map(({ params }) => JSON.parse(params[3]))
      .at(-1);
    const operationTypes = finalBatch.operations.map((entry: any) => entry.operationType);
    expect(operationTypes).toHaveLength(6);
    expect(operationTypes).toEqual(expect.arrayContaining([
      'MEASUREMENT_APPEND', 'TIME_ENTRY_APPEND', 'COMMENT_APPEND',
      'INVENTORY_CONSUMPTION_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND', 'WORK_ORDER_COMPLETION_SUBMIT',
    ]));
    expect(operationTypes.slice(-2)).toEqual(['EVIDENCE_DESCRIPTOR_APPEND', 'WORK_ORDER_COMPLETION_SUBMIT']);
    expect(finalBatch.operations.find((entry: any) => entry.operationType === 'COMMENT_APPEND').payload)
      .toEqual({ content: 'Seal replaced and area cleaned.' });
    // Sealed at 01:00 (the sync), but the work was finished when it was queued at 00:02.
    expect(pending.completedAt).toBe('2026-08-05T00:02:00.000Z');
    expect(finalBatch.operations.find((entry: any) => entry.operationType === 'TIME_ENTRY_APPEND').payload)
      .toEqual({ startTime: '2026-08-05T00:00:00.000Z', endTime: '2026-08-05T00:02:00.000Z' });
    expect(new Set(finalBatch.operations.map((entry: any) => entry.clientTimestamp)))
      .toEqual(new Set(['2026-08-05T00:02:00.000Z']));
    const startBatch = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))
      .map(({ params }) => JSON.parse(params[3]))[0];
    expect(startBatch.operations[0]).toMatchObject({
      operationType: 'WORK_ORDER_START', clientTimestamp: '2026-08-05T00:00:00.000Z',
    });
    expect(finalBatch.operations.find((entry: any) => entry.operationType === 'INVENTORY_CONSUMPTION_APPEND').payload.items)
      .toEqual([{ inventoryItemId: '00000000-0000-4000-8000-000000000031', quantity: '1.5', expectedVersion: 6 }]);
  });

  it('never seals from an in-memory AVAILABLE brand without an exact scoped durable receipt', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    database.durableEvidence = {
      server_id: '00000000-0000-4000-8000-000000000099',
      sync_state: 'REMOTE_AVAILABLE',
      payload_json: JSON.stringify({ attachmentReceipt: {
        attachmentId: ids.attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
      } }),
    };
    await expect(sealQueuedWorkForSync(context(database), pending, availableAttachment))
      .rejects.toThrow('WORK_ATTACHMENT_DURABILITY_MISMATCH');
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO operation_envelope'))).toBe(false);
  });

  it('recovers the same sealed batch after a process kill before the draft receipt update', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    await expect(sealQueuedWorkForSync({
      ...context(database),
      checkpoint: async (name: string) => {
        if (name === 'journal-batch-durable') throw new Error('PROCESS_KILLED');
      },
    }, pending, availableAttachment)).rejects.toThrow('PROCESS_KILLED');

    const afterRelaunch = await restoreWorkDraft({ database, ...ids });
    expect(afterRelaunch).toMatchObject({
      status: 'PENDING_EVIDENCE', batchId: null, remoteAttachmentId: ids.attachmentId,
    });
    expect(afterRelaunch?.submissionOperationIds).toHaveLength(7);
    const insertionCount = database.runs.filter(({ sql }) => sql.includes('INSERT INTO operation_envelope')).length;
    const durableBatchId = database.operationRows[0]!.batch_id;

    const recovered = await sealQueuedWorkForSync(context(database), afterRelaunch!, availableAttachment);
    expect(recovered).toMatchObject({ status: 'QUEUED', batchId: durableBatchId });
    expect(database.runs.filter(({ sql }) => sql.includes('INSERT INTO operation_envelope'))).toHaveLength(insertionCount);
  });

  it('fails closed when only part of a prepared operation set exists', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    const submissionContext = context(database);
    const startBatch = await sealQueuedWorkForSync(submissionContext, pending, availableAttachment);
    await expect(advanceQueuedWorkForSync({
      ...submissionContext,
      checkpoint: async () => { throw new Error('PROCESS_KILLED'); },
    }, { ...startBatch, status: 'APPLIED' })).rejects.toThrow('PROCESS_KILLED');
    const afterRelaunch = await restoreWorkDraft({ database, ...ids });
    database.operationRows.pop();
    await expect(sealQueuedWorkForSync(submissionContext, afterRelaunch!, availableAttachment))
      .rejects.toThrow('WORK_BATCH_RECOVERY_INTEGRITY_FAILED');
  });

  it.each(['VIEWER', 'REQUESTER'] as const)('prevents %s from creating a work mutation', async (role) => {
    const database = new WorkDatabase();
    const pending = { ...completeDraft(), status: 'PENDING_EVIDENCE' as const };
    await expect(sealQueuedWorkForSync(context(database, role), pending, availableAttachment)).rejects.toThrow('WORK_EXECUTION_FORBIDDEN');
    expect(database.runs).toHaveLength(0);
  });

  it('durably plans 500 checklist items offline, survives relaunch, and converges sequential batches', async () => {
    const uuid = (index: number) => `10000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
    const largeWork: CachedAssignedWork = {
      ...work,
      checklistItems: Array.from({ length: 500 }, (_, index) => ({
        id: uuid(index + 1),
        description: `Server checklist ${index + 1}`,
        expectedCompleted: false,
      })),
    };
    const started = startDraft(largeWork, '2026-08-05T00:00:00.000Z');
    if (!started.meter) throw new Error('TEST_FIXTURE_METER_MISSING');
    const largeDraft: WorkExecutionDraft = {
      ...started,
      checklist: started.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: { ...started.meter, value: '901.5' },
      evidence,
    };
    const database = new WorkDatabase();
    let nextOperationId = 1_000;
    const queued = await queueWorkDraftOffline(
      database,
      largeDraft,
      new Date('2026-08-05T00:02:00.000Z'),
      () => uuid(nextOperationId++),
    );
    expect(queued).toMatchObject({ status: 'PENDING_EVIDENCE', submissionStage: 0 });
    expect(queued.submissionOperationIds).toHaveLength(504);
    expect(database.stages.size).toBe(12);
    expect(database.operationRows).toHaveLength(0);

    const relaunched = await restoreWorkDraft({ database, ...ids });
    expect(relaunched?.submissionOperationIds).toEqual(queued.submissionOperationIds);
    const submissionContext = context(database);
    let current = await sealQueuedWorkForSync(submissionContext, relaunched!, availableAttachment);
    while (current.status !== 'APPLIED') {
      current = await advanceQueuedWorkForSync(submissionContext, { ...current, status: 'APPLIED' });
    }
    const batchSizes = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))
      .map(({ params }) => JSON.parse(params[3]).operations.length);
    expect(batchSizes).toEqual([1, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 3]);
    expect(current.submissionBatchIds).toHaveLength(12);
    expect(database.operationRows).toHaveLength(504);
    expect([...database.stages.values()].every(({ state }) => state === 'APPLIED')).toBe(true);
  });

  it('accepts the derived 516-operation maximum across persist and relaunch but rejects 517', async () => {
    expect(MAX_WORK_SUBMISSION_OPERATION_IDS).toBe(516);
    const uuid = (index: number) => `20000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
    const largeWork: CachedAssignedWork = {
      ...work,
      checklistItems: Array.from({ length: 500 }, (_, index) => ({
        id: uuid(index + 1), description: `Maximum checklist ${index + 1}`, expectedCompleted: false,
      })),
    };
    const started = startDraft(largeWork, '2026-08-05T00:00:00.000Z');
    if (!started.meter) throw new Error('TEST_FIXTURE_METER_MISSING');
    const evidenceItems = Array.from({ length: 10 }, (_, index) => {
      const evidenceLocalId = uuid(600 + index);
      return {
        ...evidence,
        localId: evidenceLocalId,
        clientEvidenceId: evidenceLocalId,
        idempotencyKey: evidenceLocalId,
        opaqueFileName: `${evidenceLocalId}.bin`,
      };
    });
    const maximumDraft: WorkExecutionDraft = {
      ...started,
      checklist: started.checklist.map((item) => ({ ...item, answer: 'YES' as const })),
      meter: { ...started.meter, value: '901.5' },
      captureTimeEntry: true,
      elapsedSeconds: 30,
      comment: 'Maximum operation envelope',
      inventoryConsumptions: [{
        inventoryItemId: uuid(700), name: 'Seal kit', quantity: '1', expectedVersion: 1,
      }],
      evidenceItems,
    };
    const database = new WorkDatabase();
    let nextOperationId = 2_000;
    const queued = await queueWorkDraftOffline(
      database,
      maximumDraft,
      new Date('2026-08-05T00:02:00.000Z'),
      () => uuid(nextOperationId++),
    );
    expect(queued.submissionOperationIds).toHaveLength(516);
    await expect(restoreWorkDraft({ database, ...ids })).resolves.toMatchObject({
      submissionOperationIds: queued.submissionOperationIds,
    });

    await persistWorkDraft(database, {
      ...queued,
      submissionOperationIds: [...queued.submissionOperationIds!, uuid(9_999)],
      updatedAt: '2026-08-05T00:03:00.000Z',
    });
    await expect(restoreWorkDraft({ database, ...ids })).resolves.toBeNull();
  });

  it('rejects a durable attachment whose parsed or indexed authorization epoch differs from the draft', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    database.durableEvidence = {
      ...database.durableEvidence!,
      payload_json: JSON.stringify({
        ...ids,
        authzVersion: ids.authzVersion + 1,
        attachmentReceipt: {
          attachmentId: ids.attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
        },
      }),
    };

    await expect(sealQueuedWorkForSync(context(database), pending, availableAttachment))
      .rejects.toThrow('WORK_ATTACHMENT_DURABILITY_MISMATCH');
    expect(database.evidenceReads.at(-1)?.sql).toMatch(/json_type\(payload_json,'\$\.authzVersion'\)='integer'/);
    expect(database.evidenceReads.at(-1)?.sql).toMatch(/json_extract\(payload_json,'\$\.authzVersion'\)/);
    expect(database.evidenceReads.at(-1)?.params).toContain(ids.authzVersion);
  });

  it('rejects a non-completion conflict correction before draft persistence', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    const original = await sealQueuedWorkForSync(context(database), pending, availableAttachment);
    const originalOperation = database.operationRows[0]!;
    originalOperation.state = 'CONFLICT';
    const conflicted = { ...original, status: 'CONFLICT' as const, updatedAt: '2026-08-05T00:30:00.000Z' };
    database.storedPayload = JSON.stringify(conflicted);
    const writesBeforeCorrection = database.runs.length;

    await expect(prepareConflictCorrectionDraft(
      context(database),
      conflicted,
      originalOperation.op_id,
      'CONFLICT',
      {
        baseVersion: '8',
        checklistExpectedCompleted: {},
        meterExpectedVersion: null,
        inventoryExpectedVersions: {},
      },
    )).rejects.toThrow('WORK_CORRECTION_TYPE_UNSUPPORTED');

    expect(originalOperation.operation_type).toBe('WORK_ORDER_START');
    expect(database.runs).toHaveLength(writesBeforeCorrection);
    expect(database.operationRows).toHaveLength(1);
  });

  it('creates a new immutable completion operation for conflict correction', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    const submissionContext = context(database);
    let original = await sealQueuedWorkForSync(submissionContext, pending, availableAttachment);
    while (original.submissionStage !== 2) {
      original = await advanceQueuedWorkForSync(submissionContext, { ...original, status: 'APPLIED' });
    }
    const originalOperation = database.operationRows.find((operation) => (
      operation.batch_id === original.batchId
      && operation.operation_type === 'WORK_ORDER_COMPLETION_SUBMIT'
    ))!;
    originalOperation.state = 'CONFLICT';
    originalOperation.status = 'CONFLICT';
    const conflicted = { ...original, status: 'CONFLICT' as const, updatedAt: '2026-08-05T00:30:00.000Z' };
    database.storedPayload = JSON.stringify(conflicted);
    const originalWire = database.runs.find(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))!.params[3];
    const operationWritesBeforeCorrection = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO operation_envelope')).length;
    const editable = await prepareConflictCorrectionDraft(
      context(database),
      conflicted,
      originalOperation.op_id,
      'CONFLICT',
      {
        baseVersion: '8',
        checklistExpectedCompleted: {},
        meterExpectedVersion: null,
        inventoryExpectedVersions: {},
      },
    );
    const correctionPending = await queueWorkDraftOffline(database, editable);
    const corrected = await sealQueuedWorkForSync(context(database), correctionPending, availableAttachment);
    const draftTransitions = database.runs.filter(({ sql }) => (
      sql.includes('UPDATE work_item SET base_version=?') && sql.includes('sync_state=?')
    ));
    const wires = database.runs
      .filter(({ sql }) => sql.includes('INSERT INTO sync_batch_wire'))
      .map(({ params }) => JSON.parse(params[3]));
    const successor = wires.at(-1).operations;
    expect(corrected.batchId).not.toBe(original.batchId);
    expect(corrected.correctionForOpId).toBe(originalOperation.op_id);
    expect(corrected.submissionOperationIds).toHaveLength(1);
    expect(successor).toHaveLength(1);
    expect(successor[0]).toMatchObject({
      operationType: originalOperation.operation_type,
      entityType: originalOperation.entity_type,
      entityId: originalOperation.entity_id,
      correctionForOperationId: originalOperation.op_id,
    });
    expect(successor[0].opId).not.toBe(originalOperation.op_id);
    expect(successor[0].payloadHash).toMatch(/^[a-f0-9]{64}$/);
    expect(successor[0].payloadHash).not.toBe(JSON.parse(originalWire).operations[0].payloadHash);
    expect(database.runs.find(({ params }) => params[3] === originalWire)).toBeDefined();
    expect(database.runs.some(({ sql }) => sql.includes('UPDATE operation_envelope'))).toBe(false);
    expect(draftTransitions.slice(-2).map(({ params }) => ({ target: params[1], source: params[11] })))
      .toEqual([
        { target: 'LOCAL_DRAFT', source: 'CONFLICT' },
        { target: 'PENDING_EVIDENCE', source: 'LOCAL_DRAFT' },
      ]);
    expect(database.runs.filter(({ sql }) => sql.includes('INSERT INTO operation_envelope')))
      .toHaveLength(operationWritesBeforeCorrection + 1);
  });

  it('rolls back a stage transition that resolves after its runtime generation is fenced', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    let current = true;
    const guardedContext = { ...context(database), isRuntimeCurrent: () => current };
    const sealed = await sealQueuedWorkForSync(guardedContext, pending, availableAttachment);
    expect(database.stages.get(0)?.state).toBe('SEALED');
    const payloadBeforeRace = database.storedPayload;
    const gate = database.deferNextRun(/UPDATE work_submission_stage SET state='APPLIED'/);
    const advancement = advanceQueuedWorkForSync(guardedContext, { ...sealed, status: 'APPLIED' });
    await gate.started;

    current = false;
    gate.release();

    await expect(advancement).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(database.stages.get(0)?.state).toBe('SEALED');
    expect(database.storedPayload).toBe(payloadBeforeRace);
    expect(JSON.parse(database.storedPayload!).status).toBe('QUEUED');
  });

  it('rolls back a partially inserted journal batch when sealing outlives its runtime generation', async () => {
    const database = new WorkDatabase();
    const pending = await queueWorkDraftOffline(database, completeDraft());
    let current = true;
    const gate = database.deferNextRun(/INSERT INTO operation_envelope/);
    const sealing = sealQueuedWorkForSync({
      ...context(database),
      isRuntimeCurrent: () => current,
    }, pending, availableAttachment);
    await gate.started;

    current = false;
    gate.release();

    await expect(sealing).rejects.toThrow('MOBILE_RUNTIME_GENERATION_STALE');
    expect(database.operationRows).toHaveLength(0);
    expect(database.stages.get(0)?.state).toBe('QUEUED');
    expect(database.runs.some(({ sql }) => sql.includes('INSERT INTO sync_batch'))).toBe(false);
  });
});
