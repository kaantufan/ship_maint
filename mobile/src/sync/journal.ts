import * as Crypto from 'expo-crypto';
import {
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
import { computeCanonicalPayloadHash } from '@/security/deviceSigning';

export type OperationDraft = {
  opId?: string;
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
  offlineLeaseToken: string;
  operations: readonly OperationDraft[];
  checkpoint?: (name: string) => Promise<void>;
}): Promise<MobileSyncBatchRequest> {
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
  const batch = MobileSyncBatchRequestSchema.parse({
    protocolVersion: input.protocolVersion, schemaVersion: input.schemaVersion, batchId,
    deviceId: input.deviceId, principalId: input.principalId, companyId: input.companyId,
    facilityId: input.facilityId, authzVersion: input.authzVersion,
    offlineLeaseToken: input.offlineLeaseToken, clientTimestamp: new Date().toISOString(), operations,
  });
  const digest = computeCanonicalPayloadHash(batch as unknown as JsonValue);
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    for (const operation of operations) {
      await transaction.runAsync(
        `INSERT INTO operation_envelope(op_id,batch_id,device_id,principal_id,company_id,facility_id,authz_version,
          protocol_version,schema_version,operation_type,entity_type,entity_id,base_version,client_timestamp,
          payload_hash,idempotency_key,device_signature,payload_json,sealed_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        operation.opId, operation.batchId, operation.deviceId, operation.principalId, operation.companyId,
        operation.facilityId, operation.authzVersion, operation.protocolVersion, operation.schemaVersion,
        operation.operationType, operation.entityType, operation.entityId, operation.baseVersion,
        operation.clientTimestamp, operation.payloadHash, operation.idempotencyKey, operation.deviceSignature,
        canonicalMobileJson(operation.payload), new Date().toISOString(),
      );
      await transaction.runAsync(
        `INSERT INTO operation_status(op_id,state,updated_at) VALUES (?,'QUEUED',?)`,
        operation.opId, new Date().toISOString(),
      );
    }
    // All parent envelopes exist before dependency edges are inserted. This
    // keeps caller order irrelevant while preserving the signed array order.
    for (const operation of operations) {
      for (const dependencyId of operation.dependencyIds) {
        await transaction.runAsync(
          'INSERT INTO operation_dependency(op_id,dependency_op_id) VALUES (?,?)', operation.opId, dependencyId,
        );
      }
    }
    await transaction.runAsync(
      `INSERT INTO sync_batch(batch_id,company_id,principal_id,facility_id,offline_lease_token,envelope_digest,operation_count,sealed_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      batchId, input.companyId, input.principalId, input.facilityId, input.offlineLeaseToken,
      digest, operations.length, new Date().toISOString(),
    );
  });
  await input.checkpoint?.('journal-batch-durable');
  return batch;
}

export async function applyReceiptsAtomically(input: {
  database: SqlDatabase;
  batchId: string;
  expectedOperationIds: readonly string[];
  results: readonly MobileOperationResult[];
  checkpoint?: (name: string) => Promise<void>;
}): Promise<void> {
  const parsed = input.results.map((result) => MobileOperationResultSchema.parse(result));
  const expected = new Set(input.expectedOperationIds);
  const received = new Set(parsed.map((result) => result.opId));
  const integrityFailure = received.size !== parsed.length || received.size !== expected.size
    || [...received].some((opId) => !expected.has(opId));
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    if (integrityFailure) {
      await transaction.runAsync(
        `UPDATE operation_status SET state='QUARANTINED',last_error_code='RECEIPT_INTEGRITY_MISMATCH',updated_at=?
         WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE batch_id=?)`,
        new Date().toISOString(), input.batchId,
      );
      return;
    }
    for (const result of parsed) {
      const serialized = canonicalMobileJson(result as unknown as JsonValue);
      const existing = await transaction.getFirstAsync<{ result_json: string }>(
        'SELECT result_json FROM operation_receipt WHERE op_id=?', result.opId,
      );
      if (existing && existing.result_json !== serialized) {
        await transaction.runAsync(
          `UPDATE operation_status SET state='QUARANTINED',last_error_code='RECEIPT_CONFLICT',updated_at=? WHERE op_id=?`,
          new Date().toISOString(), result.opId,
        );
        continue;
      }
      if (!existing) {
        await transaction.runAsync(
          `INSERT INTO operation_receipt(op_id,receipt_id,state,server_version,result_json,received_at) VALUES (?,?,?,?,?,?)`,
          result.opId, result.receiptId ?? null, result.state, result.serverVersion ?? null,
          serialized, new Date().toISOString(),
        );
      }
      await input.checkpoint?.(`receipt-${result.opId}-before-commit`);
      await transaction.runAsync(
        `UPDATE operation_status SET state=?,retry_at=NULL,last_error_code=?,updated_at=? WHERE op_id=?`,
        result.state, result.error?.code ?? null, new Date().toISOString(), result.opId,
      );
    }
  });
  if (integrityFailure) throw new Error('RECEIPT_INTEGRITY_MISMATCH');
}
