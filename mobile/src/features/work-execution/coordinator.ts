import * as Crypto from 'expo-crypto';
import type { MobileOfflineAuthorizationContext } from '@/sync/authorization';
import { sealQueuedBatch, type OperationDraft } from '@/sync/journal';
import type { SqlDatabase } from '@/db/types';
import type { DeviceSigningKey } from '@/security/deviceSigning';
import {
  isAvailableAttachmentReceipt,
  parseAttachmentCompletionReceipt,
  type AvailableAttachmentReceipt,
} from '@/evidence/upload';
import { persistWorkDraft } from './repository';
import {
  canExecuteAssignedWork,
  activeElapsedSecondsAt,
  validateCompletionDraft,
  type WorkExecutionDraft,
  type WorkExecutionRole,
} from './types';

export type WorkSubmissionContext = {
  database: SqlDatabase;
  signer: DeviceSigningKey;
  authorization: MobileOfflineAuthorizationContext;
  protocolVersion: number;
  schemaVersion: number;
  deviceId: string;
  authzVersion: number;
  offlineLeaseToken: string;
  role: WorkExecutionRole;
  randomId?: () => string;
  now?: () => Date;
  checkpoint?: (name: string) => Promise<void>;
};

function operation(
  randomId: () => string,
  now: string,
  draft: WorkExecutionDraft,
  operationType: string,
  entityType: string,
  payload: OperationDraft['payload'],
  dependencyIds: string[],
): OperationDraft {
  return {
    opId: randomId(), operationType, entityType, entityId: draft.workOrderId,
    baseVersion: draft.baseVersion, payload, dependencyIds, clientTimestamp: now,
  };
}

export async function queueWorkDraftOffline(
  database: SqlDatabase,
  draft: WorkExecutionDraft,
  now: Date = new Date(),
): Promise<WorkExecutionDraft> {
  validateCompletionDraft(draft);
  const queuedAt = now.toISOString();
  const queued: WorkExecutionDraft = {
    ...draft, batchId: null, submissionOperationIds: null, remoteAttachmentId: null,
    activeSegmentStartedAt: null,
    elapsedSeconds: activeElapsedSecondsAt(draft, queuedAt),
    status: 'PENDING_EVIDENCE', updatedAt: queuedAt,
  };
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await persistWorkDraft(transaction, queued);
  });
  return queued;
}

export async function sealQueuedWorkForSync(
  context: WorkSubmissionContext,
  draft: WorkExecutionDraft,
  availableAttachment: AvailableAttachmentReceipt,
): Promise<WorkExecutionDraft> {
  if (!canExecuteAssignedWork(context.role)) throw new Error('WORK_EXECUTION_FORBIDDEN');
  if (draft.companyId !== context.authorization.principal.companyId
    || draft.principalId !== context.authorization.principal.principalId
    || draft.facilityId !== context.authorization.lease.facilityId) {
    throw new Error('WORK_EXECUTION_SCOPE_MISMATCH');
  }
  if (draft.status !== 'PENDING_EVIDENCE' || draft.batchId) throw new Error('WORK_DRAFT_NOT_READY_TO_SEAL');
  if (!isAvailableAttachmentReceipt(availableAttachment)) throw new Error('WORK_ATTACHMENT_NOT_AVAILABLE');
  const availableAttachmentId = availableAttachment.attachmentId;
  validateCompletionDraft(draft);
  if (!draft.evidence) throw new Error('WORK_ATTACHMENT_DURABILITY_MISMATCH');
  const durableEvidence = await context.database.getFirstAsync<{
    server_id: string | null;
    sync_state: string;
    payload_json: string;
  }>(
    `SELECT server_id,sync_state,payload_json FROM evidence_metadata
     WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND tombstone=0`,
    draft.companyId, draft.principalId, draft.facilityId, draft.evidence.localId,
  );
  let durableReceipt: ReturnType<typeof parseAttachmentCompletionReceipt> | null = null;
  let durablePayloadScopeMatches = false;
  try {
    const payload = JSON.parse(durableEvidence?.payload_json ?? '{}') as {
      attachmentReceipt?: unknown;
      companyId?: unknown;
      principalId?: unknown;
      facilityId?: unknown;
      workOrderId?: unknown;
      localId?: unknown;
    };
    durableReceipt = parseAttachmentCompletionReceipt(payload.attachmentReceipt);
    durablePayloadScopeMatches = payload.companyId === draft.companyId
      && payload.principalId === draft.principalId
      && payload.facilityId === draft.facilityId
      && payload.workOrderId === draft.workOrderId
      && payload.localId === draft.evidence.localId;
  } catch {
    durableReceipt = null;
  }
  if (!durableEvidence
    || durableEvidence.server_id !== availableAttachmentId
    || durableEvidence.sync_state !== 'REMOTE_AVAILABLE'
    || !durablePayloadScopeMatches
    || !durableReceipt
    || !isAvailableAttachmentReceipt(durableReceipt)
    || durableReceipt.attachmentId !== availableAttachmentId) {
    throw new Error('WORK_ATTACHMENT_DURABILITY_MISMATCH');
  }
  const randomId = context.randomId ?? Crypto.randomUUID;
  const now = (context.now?.() ?? new Date()).toISOString();
  const operationIds = draft.submissionOperationIds ?? Array.from({ length: 7 }, () => randomId());
  if (operationIds.length !== 7 || new Set(operationIds).size !== 7) throw new Error('WORK_OPERATION_IDS_INVALID');
  if (draft.remoteAttachmentId && draft.remoteAttachmentId !== availableAttachmentId) {
    throw new Error('WORK_ATTACHMENT_ID_MISMATCH');
  }
  const prepared: WorkExecutionDraft = {
    ...draft,
    submissionOperationIds: operationIds,
    remoteAttachmentId: availableAttachmentId,
    updatedAt: now,
  };
  if (!draft.submissionOperationIds) await persistWorkDraft(context.database, prepared);
  const recoveredRows = await context.database.getAllAsync<{ op_id: string; batch_id: string }>(
    `SELECT op_id,batch_id FROM operation_envelope
     WHERE company_id=? AND principal_id=? AND facility_id=? AND op_id IN (?,?,?,?,?,?,?)`,
    prepared.companyId, prepared.principalId, prepared.facilityId, ...operationIds,
  );
  if (recoveredRows.length > 0) {
    const batchIds = new Set(recoveredRows.map((row) => row.batch_id));
    const recoveredIds = new Set(recoveredRows.map((row) => row.op_id));
    if (recoveredRows.length !== 7 || batchIds.size !== 1 || operationIds.some((id) => !recoveredIds.has(id))) {
      throw new Error('WORK_BATCH_RECOVERY_INTEGRITY_FAILED');
    }
    const recovered: WorkExecutionDraft = {
      ...prepared, batchId: recoveredRows[0]!.batch_id, status: 'QUEUED', updatedAt: now,
    };
    await persistWorkDraft(context.database, recovered);
    return recovered;
  }
  let operationIndex = 0;
  const stableOperation = (
    operationType: string,
    entityType: string,
    payload: OperationDraft['payload'],
    dependencyIds: string[],
  ) => operation(() => operationIds[operationIndex++]!, now, prepared, operationType, entityType, payload, dependencyIds);
  const start = stableOperation('WORK_ORDER_START', 'WorkOrder', {
    expectedVersion: Number(draft.baseVersion),
  }, []);
  const checklist = draft.checklist.map((item) => ({
    ...stableOperation('CHECKLIST_ITEM_CAS', 'WorkOrderChecklist', {
      workOrderId: draft.workOrderId,
      expectedCompleted: item.expectedCompleted,
      newCompleted: item.answer === 'YES',
    }, [start.opId!]),
    entityId: item.id,
  }));
  const measurement = {
    ...stableOperation('MEASUREMENT_APPEND', 'Part', {
      reading: Number(draft.meter.value.replace(',', '.')),
      expectedVersion: draft.meter.expectedVersion,
    }, checklist.map((item) => item.opId!)),
    entityId: draft.meter.partId,
  };
  const evidence = stableOperation('EVIDENCE_DESCRIPTOR_APPEND', 'WorkOrder', {
    attachmentId: availableAttachmentId,
  }, [measurement.opId!]);
  const completion = stableOperation('WORK_ORDER_COMPLETION_SUBMIT', 'WorkOrder', {
    expectedVersion: Number(draft.baseVersion) + 1,
    actualHours: Math.max(0, draft.elapsedSeconds / 3600),
  }, [evidence.opId!]);
  const batch = await sealQueuedBatch({
    database: context.database,
    signer: context.signer,
    protocolVersion: context.protocolVersion,
    schemaVersion: context.schemaVersion,
    deviceId: context.deviceId,
    principalId: draft.principalId,
    companyId: draft.companyId,
    facilityId: draft.facilityId,
    authzVersion: context.authzVersion,
    offlineLeaseToken: context.offlineLeaseToken,
    authorization: context.authorization,
    operations: [start, ...checklist, measurement, evidence, completion],
    ...(context.checkpoint ? { checkpoint: context.checkpoint } : {}),
  });
  const sealed: WorkExecutionDraft = { ...prepared, batchId: batch.batchId, status: 'QUEUED', updatedAt: now };
  await persistWorkDraft(context.database, sealed);
  return sealed;
}

export async function submitConflictCorrection(
  context: WorkSubmissionContext,
  draft: WorkExecutionDraft,
  conflictedOpId: string,
  availableAttachment: AvailableAttachmentReceipt,
): Promise<WorkExecutionDraft> {
  if (draft.status !== 'CONFLICT') throw new Error('CORRECTION_NOT_REQUIRED');
  const queued = await queueWorkDraftOffline(context.database, {
    ...draft,
    batchId: null,
    submissionOperationIds: null,
    remoteAttachmentId: null,
    correctionForOpId: conflictedOpId,
    status: 'LOCAL_DRAFT',
    updatedAt: (context.now?.() ?? new Date()).toISOString(),
  });
  return sealQueuedWorkForSync(context, queued, availableAttachment);
}
