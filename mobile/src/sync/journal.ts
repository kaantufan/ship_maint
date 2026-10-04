import * as Crypto from 'expo-crypto';
import {
  MOBILE_CURRENT_PROTOCOL_VERSION,
  MOBILE_MAX_BATCH_OPERATIONS,
  MOBILE_MAX_PAYLOAD_BYTES,
  MobileOperationEnvelopeSchema,
  MobileOperationResultSchema,
  MobileSyncBatchRequestSchema,
  canonicalMobileJson,
  type JsonValue,
  type MobileOperationEnvelope,
  type MobileOperationResult,
  type MobileSyncBatchRequest,
} from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import type { DeviceSigningKey } from '@/security/deviceSigning';
import { computeCanonicalPayloadHash, computeUtf8Sha256 } from '@/security/deviceSigning';
import {
  assertMobileOperationAuthorized,
  type MobileOfflineAuthorizationContext,
} from './authorization';
import { persistTerminalWorkReceiptBindingInTransaction } from './terminalWorkReceipt';

export type OperationDraft = {
  opId?: string;
  correctionForOperationId?: string;
  operationType: string;
  entityType: string;
  entityId: string;
  baseVersion: string | null;
  payload: Record<string, JsonValue>;
  dependencyIds: string[];
  clientTimestamp: string;
};

export async function sealQueuedBatch(input: {
  database: SqlDatabase;
  signer: DeviceSigningKey;
  protocolVersion: number;
  schemaVersion: number;
  deviceId: string;
  principalId: string;
  companyId: string;
  facilityId: string;
  authzVersion: number;
  /** Captured from the bootstrap that created this batch; legacy batches omit it. */
  authorizationRevision?: string;
  /** Present only for the validated final work-submission stage. */
  terminalWorkReceiptBinding?: {
    localId: string;
    workOrderId: string;
    correctionForOperationId: string | null;
  };
  offlineLeaseToken: string;
  authorization: MobileOfflineAuthorizationContext;
  operations: readonly OperationDraft[];
  checkpoint?: (name: string) => Promise<void>;
  isRuntimeCurrent?: () => boolean;
}): Promise<MobileSyncBatchRequest> {
  const assertRuntimeCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
  };
  assertRuntimeCurrent();
  if (input.protocolVersion !== MOBILE_CURRENT_PROTOCOL_VERSION) throw new Error('MOBILE_PROTOCOL_DRAIN_ONLY');
  if (input.offlineLeaseToken !== input.authorization.leaseToken) throw new Error('OFFLINE_LEASE_TOKEN_MISMATCH');
  if (input.terminalWorkReceiptBinding
    && (!input.authorizationRevision || input.authorizationRevision.trim().length === 0)) {
    throw new Error('MOBILE_TERMINAL_WORK_RECEIPT_SCOPE_INVALID');
  }
  if (input.operations.length < 1 || input.operations.length > MOBILE_MAX_BATCH_OPERATIONS) throw new Error('BATCH_SIZE_INVALID');
  const batchId = Crypto.randomUUID();
  const operationIds = input.operations.map((operation) => operation.opId ?? Crypto.randomUUID());
  if (new Set(operationIds).size !== operationIds.length) throw new Error('DUPLICATE_OPERATION_ID');
  const ids = new Set(operationIds);
  const payloadBytes = input.operations.reduce((sum, operation) =>
    sum + new TextEncoder().encode(JSON.stringify(operation.payload)).byteLength, 0);
  if (payloadBytes > MOBILE_MAX_PAYLOAD_BYTES) throw new Error('BATCH_PAYLOAD_TOO_LARGE');

  const entries = input.operations.map((draft, index) => ({ draft, opId: operationIds[index]! }));
  const remaining = new Map(entries.map((entry) => [entry.opId, new Set(entry.draft.dependencyIds)]));
  for (const entry of entries) {
    if (entry.draft.dependencyIds.some((dependencyId) => !ids.has(dependencyId))) throw new Error('DEPENDENCY_OUTSIDE_BATCH');
  }
  const orderedEntries: typeof entries = [];
  while (orderedEntries.length < entries.length) {
    const ready = entries
      .filter((entry) => !orderedEntries.includes(entry) && remaining.get(entry.opId)?.size === 0)
      .sort((left, right) => left.opId.localeCompare(right.opId));
    if (ready.length === 0) throw new Error('DEPENDENCY_CYCLE');
    for (const entry of ready) {
      orderedEntries.push(entry);
      for (const dependencies of remaining.values()) dependencies.delete(entry.opId);
    }
  }

  const operations = orderedEntries.map(({ draft, opId }): MobileOperationEnvelope => {
    assertMobileOperationAuthorized({
      authorization: input.authorization,
      companyId: input.companyId,
      principalId: input.principalId,
      facilityId: input.facilityId,
      deviceId: input.deviceId,
      authzVersion: input.authzVersion,
      operationType: draft.operationType,
      entityType: draft.entityType,
    });
    const unsigned = {
      protocolVersion: input.protocolVersion,
      schemaVersion: input.schemaVersion,
      opId,
      batchId,
      deviceId: input.deviceId,
      principalId: input.principalId,
      companyId: input.companyId,
      facilityId: input.facilityId,
      authzVersion: input.authzVersion,
      operationType: draft.operationType,
      entityType: draft.entityType,
      entityId: draft.entityId,
      ...(draft.correctionForOperationId
        ? { correctionForOperationId: draft.correctionForOperationId }
        : {}),
      baseVersion: draft.baseVersion,
      clientTimestamp: draft.clientTimestamp,
      payloadHash: computeCanonicalPayloadHash(draft.payload),
      dependencyIds: [...draft.dependencyIds],
      idempotencyKey: opId,
      payload: draft.payload,
      state: 'QUEUED' as const,
    };
    return MobileOperationEnvelopeSchema.parse({ ...unsigned, deviceSignature: input.signer.signOperation(unsigned) });
  });
  const clientTimestamp = new Date().toISOString();
  const batch = MobileSyncBatchRequestSchema.parse({
    protocolVersion: input.protocolVersion, schemaVersion: input.schemaVersion, batchId,
    deviceId: input.deviceId, principalId: input.principalId, companyId: input.companyId,
    facilityId: input.facilityId, authzVersion: input.authzVersion,
    offlineLeaseToken: input.offlineLeaseToken, clientTimestamp, operations,
  });
  const digest = computeCanonicalPayloadHash(batch as unknown as JsonValue);
  const wireBatchJson = JSON.stringify(batch);
  const wireSha256 = computeUtf8Sha256(wireBatchJson);
  const sealedAt = new Date().toISOString();
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    assertRuntimeCurrent();
    for (const operation of operations) {
      await transaction.runAsync(
        `INSERT INTO operation_envelope(op_id,batch_id,device_id,principal_id,company_id,facility_id,authz_version,
          protocol_version,schema_version,operation_type,entity_type,entity_id,base_version,client_timestamp,
          payload_hash,idempotency_key,device_signature,payload_json,sealed_at,correction_for_operation_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        operation.opId, operation.batchId, operation.deviceId, operation.principalId, operation.companyId,
        operation.facilityId, operation.authzVersion, operation.protocolVersion, operation.schemaVersion,
        operation.operationType, operation.entityType, operation.entityId,
        operation.baseVersion, operation.clientTimestamp, operation.payloadHash, operation.idempotencyKey,
        operation.deviceSignature, canonicalMobileJson(operation.payload), sealedAt,
        operation.correctionForOperationId ?? null,
      );
      assertRuntimeCurrent();
      await transaction.runAsync(
        `INSERT INTO operation_status(op_id,state,updated_at) VALUES (?,'QUEUED',?)`,
        operation.opId, new Date().toISOString(),
      );
      assertRuntimeCurrent();
    }
    // All parent envelopes exist before dependency edges are inserted. This
    // keeps caller order irrelevant while preserving the signed array order.
    for (const operation of operations) {
      for (const dependencyId of operation.dependencyIds) {
        await transaction.runAsync(
          'INSERT INTO operation_dependency(op_id,dependency_op_id) VALUES (?,?)', operation.opId, dependencyId,
        );
        assertRuntimeCurrent();
      }
    }
    await transaction.runAsync(
      `INSERT INTO sync_batch(batch_id,company_id,principal_id,facility_id,authz_version,authorization_revision,
          offline_lease_token,envelope_digest,operation_count,sealed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      batchId, input.companyId, input.principalId, input.facilityId,
      input.authzVersion, input.authorizationRevision ?? null, input.offlineLeaseToken,
      digest, operations.length, sealedAt,
    );
    assertRuntimeCurrent();
    if (input.terminalWorkReceiptBinding) {
      if (!input.authorizationRevision) throw new Error('MOBILE_TERMINAL_WORK_RECEIPT_SCOPE_INVALID');
      await persistTerminalWorkReceiptBindingInTransaction(transaction, {
        scope: {
          companyId: input.companyId,
          principalId: input.principalId,
          authzVersion: input.authzVersion,
          authorizationRevision: input.authorizationRevision,
          facilityId: input.facilityId,
        },
        batchId,
        ...input.terminalWorkReceiptBinding,
        schemaVersion: input.schemaVersion,
        createdAt: sealedAt,
        ...(input.isRuntimeCurrent ? { isCurrent: input.isRuntimeCurrent } : {}),
      });
      assertRuntimeCurrent();
    }
    await transaction.runAsync(
      `INSERT INTO sync_batch_wire(batch_id,client_timestamp,operation_order_json,wire_batch_json,wire_sha256,created_at)
       VALUES (?,?,?,?,?,?)`,
      batchId, clientTimestamp, JSON.stringify(operations.map((operation) => operation.opId)),
      wireBatchJson, wireSha256, new Date().toISOString(),
    );
    assertRuntimeCurrent();
    await transaction.runAsync(
      `INSERT INTO sync_batch_runtime(batch_id,state,attempt_count,updated_at) VALUES (?,'QUEUED',0,?)`,
      batchId, new Date().toISOString(),
    );
    assertRuntimeCurrent();
  });
  assertRuntimeCurrent();
  await input.checkpoint?.('journal-batch-durable');
  assertRuntimeCurrent();
  return batch;
}

export type DurableBatch = {
  batch: MobileSyncBatchRequest;
  wireBatchJson: string;
  runtimeState: 'QUEUED' | 'ACCEPTED' | 'RETRYABLE' | 'TERMINAL' | 'QUARANTINED' | 'FROZEN';
  attemptCount: number;
  retryAt: string | null;
  changeState: 'PENDING' | 'CONVERGED' | 'NEEDS_ACTION' | null;
  changeAttemptCount: number;
  changeRetryAt: string | null;
};

export class DurableBatchIntegrityError extends Error {
  constructor(public readonly code: string, cause?: unknown) {
    super(code, cause === undefined ? undefined : { cause });
    this.name = 'DurableBatchIntegrityError';
  }
}

export async function loadDurableBatch(database: SqlDatabase, batchId: string): Promise<DurableBatch> {
  const row = await database.getFirstAsync<{
    wire_batch_json: string;
    wire_sha256: string;
    operation_order_json: string;
    client_timestamp: string;
    state: DurableBatch['runtimeState'];
    attempt_count: number;
    retry_at: string | null;
    change_state: DurableBatch['changeState'];
    change_attempt_count: number | null;
    change_retry_at: string | null;
  }>(
    `SELECT w.wire_batch_json,w.wire_sha256,w.operation_order_json,w.client_timestamp,
      r.state,r.attempt_count,r.retry_at,c.state AS change_state,
      c.attempt_count AS change_attempt_count,c.retry_at AS change_retry_at
     FROM sync_batch_wire w JOIN sync_batch_runtime r ON r.batch_id=w.batch_id
     LEFT JOIN sync_change_convergence c ON c.batch_id=w.batch_id
     WHERE w.batch_id=?`,
    batchId,
  );
  if (!row) throw new DurableBatchIntegrityError('DURABLE_BATCH_NOT_FOUND');
  if (computeUtf8Sha256(row.wire_batch_json) !== row.wire_sha256) {
    throw new DurableBatchIntegrityError('DURABLE_BATCH_HASH_MISMATCH');
  }
  let decoded: unknown;
  let operationOrder: unknown;
  try {
    decoded = JSON.parse(row.wire_batch_json);
    operationOrder = JSON.parse(row.operation_order_json);
  } catch {
    throw new DurableBatchIntegrityError('DURABLE_BATCH_INVALID');
  }
  let batch: MobileSyncBatchRequest;
  try {
    batch = MobileSyncBatchRequestSchema.parse(decoded);
  } catch (cause) {
    throw new DurableBatchIntegrityError('DURABLE_BATCH_INVALID', cause);
  }
  if (batch.batchId !== batchId
    || batch.clientTimestamp !== row.client_timestamp
    || !Array.isArray(operationOrder)
    || JSON.stringify(operationOrder) !== JSON.stringify(batch.operations.map((operation) => operation.opId))) {
    throw new DurableBatchIntegrityError('DURABLE_BATCH_INTEGRITY_MISMATCH');
  }
  return {
    batch,
    wireBatchJson: row.wire_batch_json,
    runtimeState: row.state,
    attemptCount: row.attempt_count,
    retryAt: row.retry_at,
    changeState: row.change_state ?? null,
    changeAttemptCount: row.change_attempt_count ?? 0,
    changeRetryAt: row.change_retry_at,
  };
}

export async function quarantineDurableBatch(
  database: SqlDatabase,
  batchId: string,
  reasonCode: string,
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const now = new Date().toISOString();
    await transaction.runAsync(
      `UPDATE sync_batch_runtime SET state='QUARANTINED',retry_at=NULL,last_error_code=?,updated_at=? WHERE batch_id=?`,
      reasonCode, now, batchId,
    );
    await transaction.runAsync(
      `UPDATE operation_status SET state='QUARANTINED',retry_at=NULL,last_error_code=?,updated_at=?
       WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE batch_id=?)
         AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
      reasonCode, now, batchId,
    );
  });
}

const TERMINAL_OPERATION_STATES = new Set(['APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED']);
const ACCEPTED_RECEIPT_STATES = new Set(['ACCEPTED', 'RETRYABLE', ...TERMINAL_OPERATION_STATES]);

function receiptFacts(result: MobileOperationResult): string {
  return canonicalMobileJson({
    opId: result.opId,
    state: result.state,
    receiptId: result.receiptId ?? null,
    serverVersion: result.serverVersion ?? null,
    errorCode: result.error?.code ?? null,
  });
}

export async function applyReceiptsAtomically(input: {
  database: SqlDatabase;
  batchId: string;
  expectedOperationIds: readonly string[];
  results: readonly MobileOperationResult[];
  checkpoint?: (name: string) => Promise<void>;
}): Promise<{ terminal: boolean; state: 'ACCEPTED' | 'RETRYABLE' | 'TERMINAL' }> {
  const parsed = input.results.map((result) => MobileOperationResultSchema.parse(result));
  if (parsed.some((result) => !ACCEPTED_RECEIPT_STATES.has(result.state))) {
    await quarantineDurableBatch(input.database, input.batchId, 'RECEIPT_STATE_INVALID');
    throw new Error('RECEIPT_STATE_INVALID');
  }
  const expected = new Set(input.expectedOperationIds);
  const received = new Set(parsed.map((result) => result.opId));
  const integrityFailure = received.size !== parsed.length || received.size !== expected.size
    || [...received].some((opId) => !expected.has(opId));
  let receiptConflict = false;
  let authorityQuarantinePreserved = false;
  let finalBatchState: 'ACCEPTED' | 'RETRYABLE' | 'TERMINAL' = 'ACCEPTED';
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    if (integrityFailure) {
      await transaction.runAsync(
        `UPDATE operation_status SET state='QUARANTINED',last_error_code='RECEIPT_INTEGRITY_MISMATCH',updated_at=?
         WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE batch_id=?)`,
        new Date().toISOString(), input.batchId,
      );
      await transaction.runAsync(
        `UPDATE sync_batch_runtime SET state='QUARANTINED',retry_at=NULL,last_error_code='RECEIPT_INTEGRITY_MISMATCH',updated_at=? WHERE batch_id=?`,
        new Date().toISOString(), input.batchId,
      );
      return;
    }
    for (const result of parsed) {
      const serialized = canonicalMobileJson(result as unknown as JsonValue);
      const factsHash = computeUtf8Sha256(receiptFacts(result));
      const existing = await transaction.getFirstAsync<{ state: string; result_json: string; facts_hash: string | null }>(
        'SELECT state,result_json,facts_hash FROM operation_receipt WHERE op_id=?', result.opId,
      );
      if (existing && TERMINAL_OPERATION_STATES.has(existing.state)) {
        if (existing.state === result.state && existing.facts_hash === factsHash) continue;
        receiptConflict = true;
        await transaction.runAsync(
          `UPDATE sync_batch_runtime SET state='QUARANTINED',retry_at=NULL,last_error_code='RECEIPT_TERMINAL_CONFLICT',updated_at=? WHERE batch_id=?`,
          new Date().toISOString(), input.batchId,
        );
        continue;
      }
      if (existing && existing.state === result.state && existing.result_json === serialized) continue;
      if (!existing) {
        await transaction.runAsync(
          `INSERT INTO operation_receipt(op_id,receipt_id,state,server_version,result_json,received_at,facts_hash) VALUES (?,?,?,?,?,?,?)`,
          result.opId, result.receiptId ?? null, result.state, result.serverVersion ?? null,
          serialized, new Date().toISOString(), factsHash,
        );
      } else {
        await transaction.runAsync(
          `UPDATE operation_receipt SET receipt_id=?,state=?,server_version=?,result_json=?,received_at=?,facts_hash=? WHERE op_id=?`,
          result.receiptId ?? null, result.state, result.serverVersion ?? null,
          serialized, new Date().toISOString(), factsHash, result.opId,
        );
      }
      await input.checkpoint?.(`receipt-${result.opId}-before-commit`);
      const statusTransition = await transaction.runAsync(
        `UPDATE operation_status SET state=?,retry_at=NULL,last_error_code=?,updated_at=?
         WHERE op_id=? AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
        result.state, result.error?.code ?? null, new Date().toISOString(), result.opId,
      );
      if (statusTransition.changes !== 1) {
        const current = await transaction.getFirstAsync<{ state: string }>(
          'SELECT state FROM operation_status WHERE op_id=?', result.opId,
        );
        if (current?.state === 'QUARANTINED') {
          authorityQuarantinePreserved = true;
        } else {
          receiptConflict = true;
          await transaction.runAsync(
            `UPDATE sync_batch_runtime SET state='QUARANTINED',retry_at=NULL,
              last_error_code='RECEIPT_STATUS_TRANSITION_REJECTED',updated_at=? WHERE batch_id=?`,
            new Date().toISOString(), input.batchId,
          );
        }
      }
    }
    if (!receiptConflict && !authorityQuarantinePreserved) {
      const statuses = await transaction.getAllAsync<{ state: string }>(
        `SELECT s.state FROM operation_status s JOIN operation_envelope e ON e.op_id=s.op_id WHERE e.batch_id=?`,
        input.batchId,
      );
      if (statuses.length !== expected.size) {
        receiptConflict = true;
        await transaction.runAsync(
          `UPDATE sync_batch_runtime SET state='QUARANTINED',retry_at=NULL,last_error_code='RECEIPT_STATUS_COUNT_MISMATCH',updated_at=? WHERE batch_id=?`,
          new Date().toISOString(), input.batchId,
        );
      } else {
        const terminal = statuses.every(({ state }) => TERMINAL_OPERATION_STATES.has(state));
        finalBatchState = terminal
          ? 'TERMINAL'
          : statuses.some(({ state }) => state === 'RETRYABLE') ? 'RETRYABLE' : 'ACCEPTED';
        const batchTransition = await transaction.runAsync(
          `UPDATE sync_batch_runtime SET state=?,retry_at=?,last_error_code=NULL,updated_at=?
           WHERE batch_id=? AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
          finalBatchState,
          terminal ? null : new Date(Date.now() + 2_000).toISOString(),
          new Date().toISOString(),
          input.batchId,
        );
        let alreadyTerminal = false;
        if (batchTransition.changes !== 1) {
          const current = await transaction.getFirstAsync<{ state: string }>(
            'SELECT state FROM sync_batch_runtime WHERE batch_id=?', input.batchId,
          );
          if (current?.state === 'QUARANTINED' || current?.state === 'FROZEN') {
            authorityQuarantinePreserved = true;
          } else if (current?.state === 'TERMINAL' && terminal) {
            alreadyTerminal = true;
          } else {
            receiptConflict = true;
          }
        }
        if (terminal && !authorityQuarantinePreserved && (batchTransition.changes === 1 || alreadyTerminal)) {
          await transaction.runAsync(
            `INSERT OR IGNORE INTO sync_change_convergence(batch_id,state,attempt_count,updated_at)
             VALUES (?,'PENDING',0,?)`,
            input.batchId, new Date().toISOString(),
          );
        }
      }
    }
  });
  if (integrityFailure) throw new Error('RECEIPT_INTEGRITY_MISMATCH');
  if (authorityQuarantinePreserved) throw new Error('RECEIPT_AUTHORITY_QUARANTINED');
  if (receiptConflict) throw new Error('RECEIPT_CONFLICT');
  const committedBatchState = finalBatchState as 'ACCEPTED' | 'RETRYABLE' | 'TERMINAL';
  return { terminal: committedBatchState === 'TERMINAL', state: committedBatchState };
}
