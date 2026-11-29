import * as Crypto from 'expo-crypto';
import type { MobileOfflineAuthorizationContext } from '@/sync/authorization';
import { sealQueuedBatch, type OperationDraft } from '@/sync/journal';
import type { SqlDatabase } from '@/db/types';
import type { DeviceSigningKey } from '@/security/deviceSigning';
import { assertTerminalWorkReceiptBindingInTransaction } from '@/sync/terminalWorkReceipt';
import {
  isAvailableAttachmentReceipt,
  parseAttachmentCompletionReceipt,
  type AvailableAttachmentReceipt,
} from '@/evidence/upload';
import { loadDurableWorkDrafts, persistWorkDraft } from './repository';
import {
  MAX_WORK_SUBMISSION_OPERATION_IDS,
  canExecuteAssignedWork,
  activeElapsedSecondsAt,
  validateCompletionDraft,
  workDraftEvidenceItems,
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
  /** Full bootstrap authorization revision captured when the batch is sealed. */
  authorizationRevision: string;
  offlineLeaseToken: string;
  role: WorkExecutionRole;
  randomId?: () => string;
  now?: () => Date;
  checkpoint?: (name: string) => Promise<void>;
  isRuntimeCurrent?: () => boolean;
};

const CHECKLIST_OPERATIONS_PER_STAGE = 50;

function assertRuntimeCurrent(context: Pick<WorkSubmissionContext, 'isRuntimeCurrent'>): void {
  if (context.isRuntimeCurrent && !context.isRuntimeCurrent()) {
    throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
  }
}

async function withCurrentSubmissionTransaction(
  context: WorkSubmissionContext,
  task: (database: SqlDatabase, assertCurrent: () => void) => Promise<void>,
): Promise<void> {
  assertRuntimeCurrent(context);
  await context.database.withExclusiveTransactionAsync(async (transaction) => {
    const assertCurrent = () => assertRuntimeCurrent(context);
    assertCurrent();
    await task(transaction, assertCurrent);
    // Throwing before the transaction callback returns makes SQLite roll back
    // mutations whose owning runtime was fenced while an awaited write ran.
    assertCurrent();
  });
  assertRuntimeCurrent(context);
}

function finalOperationCount(draft: WorkExecutionDraft): number {
  return 1 + workDraftEvidenceItems(draft).length
    + (draft.meter ? 1 : 0)
    + (draft.captureTimeEntry && draft.elapsedSeconds > 0 ? 1 : 0)
    + (draft.comment.trim() ? 1 : 0)
    + (draft.inventoryConsumptions.length > 0 ? 1 : 0);
}

function evidenceKindForDescriptor(
  evidence: WorkExecutionDraft['evidenceItems'][number],
): 'PHOTO' | 'FILE' | 'SIGNATURE' {
  if (evidence.kind) return evidence.kind;
  // Legacy photo records predate the typed evidence-kind field. Protocol v2
  // still requires an explicit kind, so derive the only safe value from the
  // already validated MIME type instead of sending an untyped descriptor.
  switch (evidence.mimeType) {
    case 'image/jpeg': return 'PHOTO';
    case 'application/pdf': return 'FILE';
    case 'image/png': return 'SIGNATURE';
  }
  throw new Error('EVIDENCE_KIND_INVALID');
}

function workOrderVersion(draft: WorkExecutionDraft): number {
  const version = Number(draft.baseVersion);
  if (!Number.isSafeInteger(version) || version < 1 || version >= 2_147_483_647) {
    throw new Error('WORK_BASE_VERSION_INVALID');
  }
  return version;
}

function submissionStageCount(checklistCount: number, correction = false): number {
  if (correction) return 1;
  return Math.ceil(checklistCount / CHECKLIST_OPERATIONS_PER_STAGE) + 2;
}

function stageOperationIds(
  checklistCount: number,
  operationIds: readonly string[],
  stage: number,
  correction = false,
): readonly string[] {
  if (correction) {
    if (stage !== 0 || operationIds.length !== 1) throw new Error('WORK_SUBMISSION_STAGE_INVALID');
    return operationIds;
  }
  const checklistStages = Math.ceil(checklistCount / CHECKLIST_OPERATIONS_PER_STAGE);
  if (stage === 0) return operationIds.slice(0, 1);
  if (stage <= checklistStages) {
    const start = 1 + ((stage - 1) * CHECKLIST_OPERATIONS_PER_STAGE);
    return operationIds.slice(start, Math.min(1 + checklistCount, start + CHECKLIST_OPERATIONS_PER_STAGE));
  }
  if (stage === checklistStages + 1) return operationIds.slice(1 + checklistCount);
  throw new Error('WORK_SUBMISSION_STAGE_INVALID');
}

async function persistSubmissionPlan(
  database: SqlDatabase,
  draft: WorkExecutionDraft,
  operationIds: readonly string[],
  now: string,
  assertCurrent: () => void = () => undefined,
): Promise<void> {
  await database.runAsync(
    `DELETE FROM work_submission_stage
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
    draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId,
  );
  assertCurrent();
  const correction = draft.correctionForOpId !== null;
  for (let stage = 0; stage < submissionStageCount(draft.checklist.length, correction); stage += 1) {
    await database.runAsync(
      `INSERT INTO work_submission_stage(company_id,principal_id,authz_version,facility_id,local_id,stage_index,state,
        operation_ids_json,batch_id,updated_at) VALUES (?,?,?,?,?,?,'QUEUED',?,NULL,?)`,
      draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId, stage,
      JSON.stringify(stageOperationIds(draft.checklist.length, operationIds, stage, correction)), now,
    );
    assertCurrent();
  }
}

function operation(
  randomId: () => string,
  now: string,
  draft: WorkExecutionDraft,
  operationType: string,
  entityType: string,
  payload: OperationDraft['payload'],
  dependencyIds: string[],
  baseVersion = draft.baseVersion,
): OperationDraft {
  return {
    opId: randomId(), operationType, entityType, entityId: draft.workOrderId,
    baseVersion, payload, dependencyIds, clientTimestamp: now,
  };
}

type DurableCorrectionSource = {
  op_id: string;
  batch_id: string;
  operation_type: string;
  entity_type: string;
  entity_id: string;
  base_version: string | null;
  payload_json: string;
  state: string;
};

export type WorkCorrectionExpectedState = 'CONFLICT' | 'REJECTED';

export type WorkCorrectionProjection = Readonly<{
  baseVersion: string;
  checklistExpectedCompleted: Readonly<Record<string, boolean>>;
  meterExpectedVersion: number | null;
  inventoryExpectedVersions: Readonly<Record<string, number>>;
}>;

async function readCorrectionSource(
  database: SqlDatabase,
  draft: Pick<WorkExecutionDraft, 'companyId' | 'principalId' | 'authzVersion' | 'facilityId'>,
  operationId: string,
): Promise<DurableCorrectionSource | null> {
  return database.getFirstAsync<DurableCorrectionSource>(
    `SELECT e.op_id,e.batch_id,e.operation_type,e.entity_type,e.entity_id,e.base_version,e.payload_json,s.state
     FROM operation_envelope e JOIN operation_status s ON s.op_id=e.op_id
     WHERE e.op_id=? AND e.company_id=? AND e.principal_id=? AND e.authz_version=? AND e.facility_id=?`,
    operationId, draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId,
  );
}

function draftOwnsCorrectionSource(draft: WorkExecutionDraft, source: DurableCorrectionSource): boolean {
  return draft.correctionForOpId === source.op_id
    || draft.batchId === source.batch_id
    || draft.submissionBatchIds?.includes(source.batch_id) === true;
}

function assertCompletionCorrectionSource(
  draft: Pick<WorkExecutionDraft, 'workOrderId'>,
  source: DurableCorrectionSource,
): void {
  if (source.operation_type !== 'WORK_ORDER_COMPLETION_SUBMIT'
    || source.entity_type !== 'WorkOrder'
    || source.entity_id !== draft.workOrderId) {
    throw new Error('WORK_CORRECTION_TYPE_UNSUPPORTED');
  }
}

export async function loadWorkCorrectionDraft(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  operationId: string;
  expectedState: WorkCorrectionExpectedState;
}): Promise<WorkExecutionDraft> {
  const scope = {
    companyId: input.companyId,
    principalId: input.principalId,
    authzVersion: input.authzVersion,
    facilityId: input.facilityId,
  };
  const source = await readCorrectionSource(input.database, scope, input.operationId);
  if (!source || source.op_id !== input.operationId || source.state !== input.expectedState) {
    throw new Error('WORK_CORRECTION_SOURCE_INVALID');
  }
  const drafts = await loadDurableWorkDrafts({ database: input.database, ...scope });
  const candidates = drafts.filter((draft) => draftOwnsCorrectionSource(draft, source)
    && ((draft.status === 'CONFLICT' || draft.status === 'REJECTED')
      || (draft.status === 'LOCAL_DRAFT' && draft.correctionForOpId === input.operationId)));
  if (candidates.length !== 1) throw new Error('WORK_CORRECTION_DRAFT_INVALID');
  return candidates[0]!;
}

async function correctionOperation(
  context: WorkSubmissionContext,
  draft: WorkExecutionDraft,
  successorOpId: string,
  now: string,
): Promise<OperationDraft> {
  if (!draft.correctionForOpId) throw new Error('CORRECTION_NOT_REQUIRED');
  const source = await readCorrectionSource(context.database, draft, draft.correctionForOpId);
  assertRuntimeCurrent(context);
  if (!source || source.op_id !== draft.correctionForOpId
    || !['CONFLICT', 'REJECTED'].includes(source.state)) {
    throw new Error('WORK_CORRECTION_SOURCE_INVALID');
  }
  assertCompletionCorrectionSource(draft, source);
  const version = workOrderVersion(draft);
  return {
    opId: successorOpId,
    correctionForOperationId: source.op_id,
    operationType: source.operation_type,
    entityType: source.entity_type,
    entityId: source.entity_id,
    baseVersion: String(version),
    payload: { expectedVersion: version, actualHours: Math.max(0, draft.elapsedSeconds / 3600) },
    dependencyIds: [],
    clientTimestamp: draft.completedAt ?? now,
  };
}

export async function queueWorkDraftOffline(
  database: SqlDatabase,
  draft: WorkExecutionDraft,
  now: Date = new Date(),
  randomId: () => string = Crypto.randomUUID,
  isRuntimeCurrent?: () => boolean,
): Promise<WorkExecutionDraft> {
  const assertCurrent = () => {
    if (isRuntimeCurrent && !isRuntimeCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
  };
  assertCurrent();
  if (draft.status !== 'LOCAL_DRAFT') throw new Error('WORK_DRAFT_STATE_INVALID');
  workOrderVersion(draft);
  const queuedAt = now.toISOString();
  const completed: WorkExecutionDraft = {
    ...draft,
    evidenceItems: workDraftEvidenceItems(draft),
    activeSegmentStartedAt: null,
    elapsedSeconds: activeElapsedSecondsAt(draft, queuedAt),
    // A correction re-queues finished work; it keeps the time the work was finished.
    completedAt: draft.completedAt ?? queuedAt,
    updatedAt: queuedAt,
  };
  validateCompletionDraft(completed);
  const operationCount = completed.correctionForOpId
    ? 1
    : completed.checklist.length + 1 + finalOperationCount(completed);
  if (operationCount > MAX_WORK_SUBMISSION_OPERATION_IDS) throw new Error('WORK_OPERATION_IDS_INVALID');
  const operationIds = Array.from({ length: operationCount }, () => randomId());
  if (new Set(operationIds).size !== operationIds.length) throw new Error('WORK_OPERATION_IDS_INVALID');
  const queued: WorkExecutionDraft = {
    ...completed, batchId: null, submissionOperationIds: operationIds,
    submissionBatchIds: [], submissionStage: 0, remoteAttachmentId: null, remoteAttachmentIds: null,
    status: 'PENDING_EVIDENCE',
  };
  await database.withExclusiveTransactionAsync(async (transaction) => {
    assertCurrent();
    await persistWorkDraft(transaction, queued, undefined, {
      syncState: 'LOCAL_DRAFT',
      baseVersion: draft.baseVersion,
      updatedAt: draft.updatedAt,
    });
    assertCurrent();
    await persistSubmissionPlan(transaction, queued, operationIds, queuedAt);
    assertCurrent();
  });
  assertCurrent();
  return queued;
}

export async function sealQueuedWorkForSync(
  context: WorkSubmissionContext,
  draft: WorkExecutionDraft,
  availableAttachment: AvailableAttachmentReceipt | readonly AvailableAttachmentReceipt[],
): Promise<WorkExecutionDraft> {
  assertRuntimeCurrent(context);
  if (!canExecuteAssignedWork(context.role)) throw new Error('WORK_EXECUTION_FORBIDDEN');
  if (draft.companyId !== context.authorization.principal.companyId
    || draft.principalId !== context.authorization.principal.principalId
    || draft.authzVersion !== context.authzVersion
    || draft.authzVersion !== context.authorization.principal.authzVersion
    || draft.facilityId !== context.authorization.lease.facilityId) {
    throw new Error('WORK_EXECUTION_SCOPE_MISMATCH');
  }
  if (!context.authorizationRevision || context.authorizationRevision.trim().length === 0) {
    throw new Error('WORK_AUTHORIZATION_REVISION_REQUIRED');
  }
  if (draft.status !== 'PENDING_EVIDENCE' || draft.batchId) throw new Error('WORK_DRAFT_NOT_READY_TO_SEAL');
  validateCompletionDraft(draft);
  const evidenceItems = workDraftEvidenceItems(draft);
  const availableAttachments = Array.isArray(availableAttachment)
    ? [...availableAttachment]
    : [availableAttachment];
  if (availableAttachments.length !== evidenceItems.length
    || availableAttachments.some((receipt) => !isAvailableAttachmentReceipt(receipt))
    || new Set(availableAttachments.map((receipt) => receipt.attachmentId)).size !== availableAttachments.length) {
    throw new Error('WORK_ATTACHMENT_NOT_AVAILABLE');
  }
  const attachmentBindings = evidenceItems.map((evidence, index) => ({
    evidenceLocalId: evidence.localId,
    attachmentId: availableAttachments[index]!.attachmentId,
  }));
  for (const binding of attachmentBindings) {
    const durableEvidence = await context.database.getFirstAsync<{
      server_id: string | null;
      sync_state: string;
      payload_json: string;
    }>(
      `SELECT server_id,sync_state,payload_json FROM evidence_metadata
       WHERE company_id=? AND principal_id=? AND facility_id=?
         AND json_valid(payload_json)=1
         AND json_type(payload_json,'$.authzVersion')='integer'
         AND json_extract(payload_json,'$.authzVersion')=?
         AND local_id=? AND tombstone=0`,
      draft.companyId, draft.principalId, draft.facilityId, draft.authzVersion, binding.evidenceLocalId,
    );
    assertRuntimeCurrent(context);
    let durableReceipt: ReturnType<typeof parseAttachmentCompletionReceipt> | null = null;
    let durablePayloadScopeMatches = false;
    try {
      const payload = JSON.parse(durableEvidence?.payload_json ?? '{}') as {
        attachmentReceipt?: unknown;
        authzVersion?: unknown;
        companyId?: unknown;
        principalId?: unknown;
        facilityId?: unknown;
        workOrderId?: unknown;
        localId?: unknown;
      };
      durableReceipt = parseAttachmentCompletionReceipt(payload.attachmentReceipt);
      durablePayloadScopeMatches = payload.companyId === draft.companyId
        && payload.principalId === draft.principalId
        && payload.authzVersion === draft.authzVersion
        && payload.facilityId === draft.facilityId
        && payload.workOrderId === draft.workOrderId
        && payload.localId === binding.evidenceLocalId;
    } catch {
      durableReceipt = null;
    }
    if (!durableEvidence
      || durableEvidence.server_id !== binding.attachmentId
      || durableEvidence.sync_state !== 'REMOTE_AVAILABLE'
      || !durablePayloadScopeMatches
      || !durableReceipt
      || !isAvailableAttachmentReceipt(durableReceipt)
      || durableReceipt.attachmentId !== binding.attachmentId) {
      throw new Error('WORK_ATTACHMENT_DURABILITY_MISMATCH');
    }
  }
  const randomId = context.randomId ?? Crypto.randomUUID;
  const now = (context.now?.() ?? new Date()).toISOString();
  // Operations carry when the work happened on the device, not when this batch is sealed.
  const workedAt = draft.completedAt ?? now;
  const startingWorkOrderVersion = workOrderVersion(draft);
  const correction = draft.correctionForOpId !== null;
  const expectedOperationCount = correction ? 1 : draft.checklist.length + 1 + finalOperationCount(draft);
  if (expectedOperationCount > MAX_WORK_SUBMISSION_OPERATION_IDS) throw new Error('WORK_OPERATION_IDS_INVALID');
  const operationIds = draft.submissionOperationIds ?? Array.from({ length: expectedOperationCount }, () => randomId());
  if (operationIds.length !== expectedOperationCount
    || new Set(operationIds).size !== expectedOperationCount) throw new Error('WORK_OPERATION_IDS_INVALID');
  const currentStage = draft.submissionStage ?? 0;
  const totalStages = submissionStageCount(draft.checklist.length, correction);
  if (currentStage < 0 || currentStage >= totalStages) throw new Error('WORK_SUBMISSION_STAGE_INVALID');
  const currentOperationIds = stageOperationIds(draft.checklist.length, operationIds, currentStage, correction);
  if (draft.remoteAttachmentIds
    && JSON.stringify(draft.remoteAttachmentIds) !== JSON.stringify(attachmentBindings)) {
    throw new Error('WORK_ATTACHMENT_ID_MISMATCH');
  }
  if (draft.remoteAttachmentId && draft.remoteAttachmentId !== attachmentBindings[0]?.attachmentId) {
    throw new Error('WORK_ATTACHMENT_ID_MISMATCH');
  }
  const prepared: WorkExecutionDraft = {
    ...draft,
    submissionOperationIds: operationIds,
    submissionBatchIds: draft.submissionBatchIds ?? [],
    submissionStage: currentStage,
    remoteAttachmentId: attachmentBindings[0]?.attachmentId ?? null,
    remoteAttachmentIds: attachmentBindings,
    updatedAt: now,
  };
  if (!draft.submissionOperationIds) {
    await withCurrentSubmissionTransaction(context, async (transaction, assertCurrent) => {
      await persistWorkDraft(transaction, prepared);
      assertCurrent();
      await persistSubmissionPlan(transaction, prepared, operationIds, now, assertCurrent);
    });
  } else if (draft.remoteAttachmentId !== prepared.remoteAttachmentId
    || JSON.stringify(draft.remoteAttachmentIds) !== JSON.stringify(prepared.remoteAttachmentIds)
    || draft.submissionStage !== prepared.submissionStage
    || draft.submissionBatchIds === null) {
    await withCurrentSubmissionTransaction(context, async (transaction, assertCurrent) => {
      await persistWorkDraft(transaction, prepared);
      assertCurrent();
    });
  }
  const plannedStage = await context.database.getFirstAsync<{
    state: string;
    operation_ids_json: string;
    batch_id: string | null;
  }>(
    `SELECT state,operation_ids_json,batch_id FROM work_submission_stage
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND stage_index=?`,
    prepared.companyId, prepared.principalId, prepared.authzVersion,
    prepared.facilityId, prepared.localId, currentStage,
  );
  assertRuntimeCurrent(context);
  let plannedIds: unknown;
  try { plannedIds = JSON.parse(plannedStage?.operation_ids_json ?? 'null'); } catch { plannedIds = null; }
  if (!plannedStage || plannedStage.state === 'QUARANTINED'
    || JSON.stringify(plannedIds) !== JSON.stringify(currentOperationIds)) {
    throw new Error('WORK_SUBMISSION_PLAN_INTEGRITY_FAILED');
  }
  const recoveredRows = await context.database.getAllAsync<{ op_id: string; batch_id: string }>(
    `SELECT op_id,batch_id FROM operation_envelope
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?
       AND op_id IN (${currentOperationIds.map(() => '?').join(',')})`,
    prepared.companyId, prepared.principalId, prepared.authzVersion,
    prepared.facilityId, ...currentOperationIds,
  );
  assertRuntimeCurrent(context);
  if (recoveredRows.length > 0) {
    const batchIds = new Set(recoveredRows.map((row) => row.batch_id));
    const recoveredIds = new Set(recoveredRows.map((row) => row.op_id));
    if (recoveredRows.length !== currentOperationIds.length || batchIds.size !== 1
      || currentOperationIds.some((id) => !recoveredIds.has(id))) {
      throw new Error('WORK_BATCH_RECOVERY_INTEGRITY_FAILED');
    }
    const recoveredBatchId = recoveredRows[0]!.batch_id;
    const recovered: WorkExecutionDraft = {
      ...prepared,
      batchId: recoveredBatchId,
      submissionBatchIds: [...new Set([...(prepared.submissionBatchIds ?? []), recoveredBatchId])],
      status: 'QUEUED', updatedAt: now,
    };
    await withCurrentSubmissionTransaction(context, async (transaction, assertCurrent) => {
      const stageUpdate = await transaction.runAsync(
        `UPDATE work_submission_stage SET state='SEALED',batch_id=?,updated_at=?
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
           AND stage_index=? AND state IN ('QUEUED','SEALED')`,
        recoveredBatchId, now, recovered.companyId, recovered.principalId, recovered.authzVersion,
        recovered.facilityId, recovered.localId, currentStage,
      );
      assertCurrent();
      if (stageUpdate.changes !== 1) throw new Error('WORK_SUBMISSION_STAGE_UPDATE_FAILED');
      await persistWorkDraft(transaction, recovered);
      assertCurrent();
    });
    assertRuntimeCurrent(context);
    return recovered;
  }
  const checklistStages = Math.ceil(draft.checklist.length / CHECKLIST_OPERATIONS_PER_STAGE);
  let operations: OperationDraft[];
  if (correction) {
    operations = [await correctionOperation(context, prepared, currentOperationIds[0]!, now)];
  } else if (currentStage === 0) {
    operations = [operation(() => currentOperationIds[0]!, draft.startedAt ?? workedAt, prepared, 'WORK_ORDER_START', 'WorkOrder', {
      expectedVersion: startingWorkOrderVersion,
    }, [])];
  } else if (currentStage <= checklistStages) {
    const checklistStart = (currentStage - 1) * CHECKLIST_OPERATIONS_PER_STAGE;
    operations = draft.checklist
      .slice(checklistStart, checklistStart + CHECKLIST_OPERATIONS_PER_STAGE)
      .map((item, index) => ({
        ...operation(() => currentOperationIds[index]!, workedAt, prepared, 'CHECKLIST_ITEM_CAS', 'WorkOrderChecklist', {
          workOrderId: draft.workOrderId,
          expectedCompleted: item.expectedCompleted,
          newCompleted: item.answer === 'YES',
        }, []),
        entityId: item.id,
      }));
  } else {
    let nextId = 0;
    const appendOnly: OperationDraft[] = [];
    if (draft.meter) {
      appendOnly.push({
        ...operation(() => currentOperationIds[nextId++]!, workedAt, prepared, 'MEASUREMENT_APPEND', 'Part', {
          reading: Number(draft.meter.value.replace(',', '.')),
          expectedVersion: draft.meter.expectedVersion,
        }, [], String(draft.meter.expectedVersion)),
        entityId: draft.meter.partId,
      });
    }
    if (draft.captureTimeEntry && draft.elapsedSeconds > 0) {
      // Pauses are not kept per segment, so the entry is the active time ending when the work was finished.
      const end = new Date(workedAt);
      const start = new Date(end.getTime() - (draft.elapsedSeconds * 1_000));
      appendOnly.push(operation(() => currentOperationIds[nextId++]!, workedAt, prepared, 'TIME_ENTRY_APPEND', 'WorkOrder', {
        startTime: start.toISOString(), endTime: end.toISOString(),
      }, []));
    }
    if (draft.comment.trim()) {
      appendOnly.push(operation(() => currentOperationIds[nextId++]!, workedAt, prepared, 'COMMENT_APPEND', 'WorkOrder', {
        content: draft.comment.trim(),
      }, []));
    }
    if (draft.inventoryConsumptions.length > 0) {
      appendOnly.push(operation(() => currentOperationIds[nextId++]!, workedAt, prepared, 'INVENTORY_CONSUMPTION_APPEND', 'WorkOrder', {
        items: draft.inventoryConsumptions.map(({ inventoryItemId, quantity, expectedVersion }) => ({
          inventoryItemId, quantity, expectedVersion,
        })),
        reason: 'Work order field consumption',
      }, []));
    }
    const evidenceOperations = attachmentBindings.map((binding, index) => operation(
      () => currentOperationIds[nextId++]!,
      workedAt,
      prepared,
      'EVIDENCE_DESCRIPTOR_APPEND',
      'WorkOrder',
      {
        attachmentId: binding.attachmentId,
        evidenceKind: evidenceKindForDescriptor(evidenceItems[index]!),
      },
      appendOnly.map((entry) => entry.opId!),
    ));
    const completion = operation(() => currentOperationIds[nextId++]!, workedAt, prepared, 'WORK_ORDER_COMPLETION_SUBMIT', 'WorkOrder', {
      expectedVersion: startingWorkOrderVersion + 1,
      actualHours: Math.max(0, draft.elapsedSeconds / 3600),
    }, evidenceOperations.map((entry) => entry.opId!), String(startingWorkOrderVersion + 1));
    operations = [...appendOnly, ...evidenceOperations, completion];
  }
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
    authorizationRevision: context.authorizationRevision,
    ...(currentStage === totalStages - 1 ? {
      terminalWorkReceiptBinding: {
        localId: prepared.localId,
        workOrderId: prepared.workOrderId,
        correctionForOperationId: prepared.correctionForOpId,
      },
    } : {}),
    offlineLeaseToken: context.offlineLeaseToken,
    authorization: context.authorization,
    operations,
    ...(context.checkpoint ? { checkpoint: context.checkpoint } : {}),
    ...(context.isRuntimeCurrent ? { isRuntimeCurrent: context.isRuntimeCurrent } : {}),
  });
  assertRuntimeCurrent(context);
  const sealed: WorkExecutionDraft = {
    ...prepared,
    batchId: batch.batchId,
    submissionBatchIds: [...(prepared.submissionBatchIds ?? []), batch.batchId],
    status: 'QUEUED',
    updatedAt: now,
  };
  await withCurrentSubmissionTransaction(context, async (transaction, assertCurrent) => {
    const stageUpdate = await transaction.runAsync(
      `UPDATE work_submission_stage SET state='SEALED',batch_id=?,updated_at=?
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
         AND stage_index=? AND state='QUEUED'`,
      batch.batchId, now, sealed.companyId, sealed.principalId, sealed.authzVersion,
      sealed.facilityId, sealed.localId, currentStage,
    );
    assertCurrent();
    if (stageUpdate.changes !== 1) throw new Error('WORK_SUBMISSION_STAGE_UPDATE_FAILED');
    await persistWorkDraft(transaction, sealed);
    assertCurrent();
  });
  assertRuntimeCurrent(context);
  return sealed;
}

export async function advanceQueuedWorkForSync(
  context: WorkSubmissionContext,
  draft: WorkExecutionDraft,
): Promise<WorkExecutionDraft> {
  assertRuntimeCurrent(context);
  if (draft.status !== 'APPLIED' || !draft.batchId || draft.submissionStage === null
    || !draft.submissionOperationIds || !draft.submissionBatchIds) {
    throw new Error('WORK_SUBMISSION_ADVANCE_INVALID');
  }
  const totalStages = submissionStageCount(draft.checklist.length, draft.correctionForOpId !== null);
  const now = (context.now?.() ?? new Date()).toISOString();
  if (draft.submissionStage === totalStages - 1) {
    await withCurrentSubmissionTransaction(context, async (transaction, assertCurrent) => {
      const stageUpdate = await transaction.runAsync(
        `UPDATE work_submission_stage SET state='APPLIED',updated_at=?
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND stage_index=?
           AND state='SEALED' AND batch_id=?`,
        now, draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId,
        draft.submissionStage!, draft.batchId!,
      );
      assertCurrent();
      if (stageUpdate.changes !== 1) throw new Error('WORK_SUBMISSION_STAGE_UPDATE_FAILED');
      await persistWorkDraft(transaction, draft);
      assertCurrent();
      const retiresCompletedWork = await assertTerminalWorkReceiptBindingInTransaction(transaction, {
        scope: {
          companyId: draft.companyId,
          principalId: draft.principalId,
          authzVersion: draft.authzVersion,
          authorizationRevision: context.authorizationRevision,
          facilityId: draft.facilityId,
        },
        batchId: draft.batchId!,
        localId: draft.localId,
        workOrderId: draft.workOrderId,
        correctionForOperationId: draft.correctionForOpId,
        schemaVersion: context.schemaVersion,
        ...(context.isRuntimeCurrent ? { isCurrent: context.isRuntimeCurrent } : {}),
      });
      assertCurrent();
      if (!retiresCompletedWork) return;
      const retired = await transaction.runAsync(
        `UPDATE work_item SET tombstone=1,updated_at=?
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
           AND server_id=? AND sync_state='APPLIED' AND tombstone=0`,
        now, draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId,
        draft.workOrderId,
      );
      assertCurrent();
      if (retired.changes !== 1) throw new Error('WORK_TERMINAL_WORK_ITEM_RETIREMENT_FAILED');
      const readback = await transaction.getFirstAsync<{
        server_id: string | null;
        sync_state: string;
        tombstone: number;
      }>(
        `SELECT server_id,sync_state,tombstone FROM work_item
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
        draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId,
      );
      assertCurrent();
      if (!readback || readback.server_id !== draft.workOrderId
        || readback.sync_state !== 'APPLIED' || readback.tombstone !== 1) {
        throw new Error('WORK_TERMINAL_WORK_ITEM_RETIREMENT_FAILED');
      }
    });
    assertRuntimeCurrent(context);
    return draft;
  }
  const pending: WorkExecutionDraft = {
    ...draft,
    batchId: null,
    submissionStage: draft.submissionStage + 1,
    status: 'PENDING_EVIDENCE',
    updatedAt: now,
  };
  await withCurrentSubmissionTransaction(context, async (transaction, assertCurrent) => {
    const stageUpdate = await transaction.runAsync(
      `UPDATE work_submission_stage SET state='APPLIED',updated_at=?
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND stage_index=?
         AND state='SEALED' AND batch_id=?`,
      now, draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId,
      draft.submissionStage!, draft.batchId!,
    );
    assertCurrent();
    if (stageUpdate.changes !== 1) throw new Error('WORK_SUBMISSION_STAGE_UPDATE_FAILED');
    await persistWorkDraft(transaction, pending);
    assertCurrent();
  });
  assertRuntimeCurrent(context);
  const remoteAttachmentIds = draft.remoteAttachmentIds
    ?? (draft.remoteAttachmentId && workDraftEvidenceItems(draft)[0]
      ? [{ evidenceLocalId: workDraftEvidenceItems(draft)[0]!.localId, attachmentId: draft.remoteAttachmentId }]
      : null);
  if (!remoteAttachmentIds || remoteAttachmentIds.length !== workDraftEvidenceItems(draft).length) {
    throw new Error('WORK_ATTACHMENT_DURABILITY_MISMATCH');
  }
  return sealQueuedWorkForSync(
    context,
    pending,
    remoteAttachmentIds.map(({ attachmentId }) => parseAttachmentCompletionReceipt({
      attachmentId,
      state: 'AVAILABLE',
      scannerStatus: 'CLEAN',
      available: true,
    })),
  );
}

export async function prepareConflictCorrectionDraft(
  context: WorkSubmissionContext,
  draft: WorkExecutionDraft,
  conflictedOpId: string,
  expectedState: WorkCorrectionExpectedState,
  projection: WorkCorrectionProjection,
): Promise<WorkExecutionDraft> {
  if (draft.status === 'LOCAL_DRAFT' && draft.correctionForOpId === conflictedOpId) return draft;
  if (draft.status !== 'CONFLICT' && draft.status !== 'REJECTED') throw new Error('CORRECTION_NOT_REQUIRED');
  const terminalState = draft.status;
  const correctionAt = (context.now?.() ?? new Date()).toISOString();
  const source = await readCorrectionSource(context.database, draft, conflictedOpId);
  assertRuntimeCurrent(context);
  if (!source || source.op_id !== conflictedOpId || source.state !== expectedState
    || !draftOwnsCorrectionSource(draft, source)) {
    throw new Error('WORK_CORRECTION_SOURCE_INVALID');
  }
  assertCompletionCorrectionSource(draft, source);
  const checklist = draft.checklist.map((item) => {
    const expectedCompleted = projection.checklistExpectedCompleted[item.id];
    return expectedCompleted === undefined ? item : { ...item, expectedCompleted };
  });
  const meter = draft.meter && projection.meterExpectedVersion !== null
    ? { ...draft.meter, expectedVersion: projection.meterExpectedVersion }
    : draft.meter;
  const inventoryConsumptions = draft.inventoryConsumptions.map((item) => {
    const expectedVersion = projection.inventoryExpectedVersions[item.inventoryItemId];
    return expectedVersion === undefined ? item : { ...item, expectedVersion };
  });
  const correction: WorkExecutionDraft = {
    ...draft,
    baseVersion: projection.baseVersion,
    checklist,
    meter,
    inventoryConsumptions,
    batchId: null,
    submissionOperationIds: null,
    submissionBatchIds: null,
    submissionStage: null,
    remoteAttachmentId: null,
    remoteAttachmentIds: null,
    correctionForOpId: conflictedOpId,
    status: 'LOCAL_DRAFT',
    updatedAt: correctionAt,
  };
  await correctionOperation(context, correction, conflictedOpId, correctionAt);
  assertRuntimeCurrent(context);
  await withCurrentSubmissionTransaction(context, async (transaction, assertCurrent) => {
    await persistWorkDraft(transaction, correction, undefined, {
      syncState: terminalState,
      baseVersion: draft.baseVersion,
      updatedAt: draft.updatedAt,
    });
    assertCurrent();
  });
  return correction;
}
