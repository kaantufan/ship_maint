import { MOBILE_MAX_PAYLOAD_BYTES } from '@neryth/shared/mobile';
import { z } from 'zod';
import type { SqlDatabase } from '@/db/types';
import type { CachedAssignedWork, WorkExecutionDraft, WorkExecutionReceiptState } from './types';

const UuidSchema = z.string().uuid();
const TimestampSchema = z.string().datetime({ offset: true });
const ChecklistItemSchema = z.object({
  id: UuidSchema,
  description: z.string().min(1).max(5_000),
  expectedCompleted: z.boolean(),
}).strict();

const CachedAssignedWorkSchema = z.object({
  companyId: UuidSchema,
  principalId: UuidSchema,
  authzVersion: z.number().int().min(1).max(2_147_483_647),
  facilityId: UuidSchema,
  localId: UuidSchema,
  workOrderId: UuidSchema,
  baseVersion: z.string().min(1).max(256),
  title: z.string().min(1).max(500),
  assetName: z.string().min(1).max(500),
  checklistItems: z.array(ChecklistItemSchema).max(500),
  meteredPartId: UuidSchema.nullable(),
  meterExpectedVersion: z.number().int().min(1).max(2_147_483_647).nullable(),
  updatedAt: TimestampSchema,
}).strict().superRefine((value, context) => {
  if ((value.meteredPartId === null) !== (value.meterExpectedVersion === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Meter contract is inconsistent' });
  }
});

const EvidenceRecordSchema = z.object({
  companyId: UuidSchema,
  principalId: UuidSchema,
  facilityId: UuidSchema,
  workOrderId: UuidSchema,
  localId: UuidSchema,
  clientEvidenceId: UuidSchema,
  idempotencyKey: UuidSchema,
  opaqueFileName: z.string().regex(/^[0-9a-f-]{36}\.bin$/i),
  mimeType: z.literal('image/jpeg'),
  plaintextSha256: z.string().regex(/^[a-f0-9]{64}$/),
  plaintextByteSize: z.number().int().positive().max(10 * 1024 * 1024),
  ciphertextByteSize: z.number().int().positive().max((10 * 1024 * 1024) + 64),
  state: z.enum(['STAGING', 'READY', 'LOW_STORAGE', 'PARTIAL', 'KEY_UNAVAILABLE', 'DELETE_RETRYABLE', 'DELETED', 'QUARANTINED']),
  createdAt: TimestampSchema,
});

const WorkExecutionDraftSchema = z.object({
  companyId: UuidSchema,
  principalId: UuidSchema,
  authzVersion: z.number().int().min(1).max(2_147_483_647),
  facilityId: UuidSchema,
  localId: UuidSchema,
  workOrderId: UuidSchema,
  baseVersion: z.string().min(1).max(256),
  title: z.string().min(1).max(500),
  assetName: z.string().min(1).max(500),
  checklist: z.array(ChecklistItemSchema.extend({
    answer: z.enum(['YES', 'NO']).nullable(),
  }).strict()).max(500),
  meter: z.object({
    partId: UuidSchema,
    expectedVersion: z.number().int().min(1).max(2_147_483_647),
    value: z.string().max(100),
  }).strict().nullable(),
  comment: z.string().max(10_000).default(''),
  captureTimeEntry: z.boolean().default(false),
  inventoryConsumptions: z.array(z.object({
    inventoryItemId: UuidSchema,
    name: z.string().min(1).max(500),
    quantity: z.string().regex(/^\d+(?:\.\d{1,6})?$/),
    expectedVersion: z.number().int().min(1).max(2_147_483_647),
  }).strict()).max(50).default([]),
  evidence: EvidenceRecordSchema.nullable(),
  startedAt: TimestampSchema.nullable(),
  activeSegmentStartedAt: TimestampSchema.nullable(),
  pausedAt: TimestampSchema.nullable(),
  elapsedSeconds: z.number().int().nonnegative(),
  status: z.enum(['LOCAL_DRAFT', 'PENDING_EVIDENCE', 'QUEUED', 'SYNCING', 'ACCEPTED', 'APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED']),
  batchId: UuidSchema.nullable(),
  submissionOperationIds: z.array(UuidSchema).min(1).max(507).nullable(),
  submissionBatchIds: z.array(UuidSchema).max(502).nullable(),
  submissionStage: z.number().int().min(0).max(501).nullable(),
  remoteAttachmentId: UuidSchema.nullable(),
  correctionForOpId: UuidSchema.nullable(),
  updatedAt: TimestampSchema,
});

type ParsedWorkPayload = {
  cached: CachedAssignedWork;
  draft: WorkExecutionDraft | null;
};

function parseWorkPayload(payloadJson: string): ParsedWorkPayload | null {
  if (new TextEncoder().encode(payloadJson).byteLength > MOBILE_MAX_PAYLOAD_BYTES) return null;
  try {
    const decoded: unknown = JSON.parse(payloadJson);
    const draft = WorkExecutionDraftSchema.safeParse(decoded);
    if (draft.success) {
      const value = draft.data as WorkExecutionDraft;
      return {
        draft: value,
        cached: {
          companyId: value.companyId,
          principalId: value.principalId,
          authzVersion: value.authzVersion,
          facilityId: value.facilityId,
          localId: value.localId,
          workOrderId: value.workOrderId,
          baseVersion: value.baseVersion,
          title: value.title,
          assetName: value.assetName,
          checklistItems: value.checklist.map(({ id, description, expectedCompleted }) => ({
            id, description, expectedCompleted,
          })),
          meteredPartId: value.meter?.partId ?? null,
          meterExpectedVersion: value.meter?.expectedVersion ?? null,
          updatedAt: value.updatedAt,
        },
      };
    }
    const parsed = CachedAssignedWorkSchema.parse(decoded);
    return { cached: parsed, draft: null };
  } catch {
    return null;
  }
}

async function quarantineInvalidCachedWork(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  localId?: string;
}): Promise<void> {
  await input.database.runAsync(
    `UPDATE work_item SET sync_state='QUARANTINED',quarantine_reason='CACHE_INVALID',updated_at=?
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?
       AND tombstone=0${input.localId ? ' AND local_id=?' : ''}`,
    new Date().toISOString(), input.companyId, input.principalId, input.authzVersion, input.facilityId,
    ...(input.localId ? [input.localId] : []),
  );
}

export async function loadCachedAssignedWork(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
}): Promise<CachedAssignedWork[]> {
  const rows = await input.database.getAllAsync<{ local_id: string; payload_json: string }>(
    `SELECT local_id,payload_json FROM work_item
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND tombstone=0
       AND (sync_state NOT IN ('QUARANTINED','FROZEN')
         OR (sync_state='QUARANTINED' AND quarantine_reason='WORK_TERMINAL'
           AND json_extract(payload_json,'$.status') IN ('CONFLICT','REJECTED','QUARANTINED')))
     ORDER BY updated_at DESC`,
    input.companyId, input.principalId, input.authzVersion, input.facilityId,
  );
  const result: CachedAssignedWork[] = [];
  for (const row of rows) {
    const parsed = parseWorkPayload(row.payload_json);
    if (parsed && parsed.cached.companyId === input.companyId && parsed.cached.principalId === input.principalId
      && parsed.cached.authzVersion === input.authzVersion
      && parsed.cached.facilityId === input.facilityId) result.push(parsed.cached);
    else await quarantineInvalidCachedWork({ ...input, localId: row.local_id });
  }
  return result;
}

async function persistWorkDraftMutation(database: SqlDatabase, draft: WorkExecutionDraft): Promise<void> {
  const persisted = await database.runAsync(
    `INSERT INTO work_item(company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
      tombstone,sync_state,quarantine_reason,payload_json,updated_at)
     VALUES (?,?,?,?,?,?,?,NULL,0,?,?,?,?)
     ON CONFLICT(company_id,principal_id,authz_version,facility_id,local_id) DO UPDATE SET
       base_version=excluded.base_version,sync_state=excluded.sync_state,
       quarantine_reason=excluded.quarantine_reason,payload_json=excluded.payload_json,updated_at=excluded.updated_at
     WHERE work_item.tombstone=0
       AND work_item.sync_state NOT IN ('FROZEN','QUARANTINED')`,
    draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId, draft.workOrderId,
    draft.baseVersion, draft.status, draft.status === 'QUARANTINED' ? 'WORK_TERMINAL' : null,
    JSON.stringify(draft), draft.updatedAt,
  );
  if (persisted.changes !== 1) throw new Error('WORK_DRAFT_PERSISTENCE_BLOCKED');
}

export async function persistWorkDraft(
  database: SqlDatabase,
  draft: WorkExecutionDraft,
  isRuntimeCurrent?: () => boolean,
): Promise<void> {
  if (!isRuntimeCurrent) return persistWorkDraftMutation(database, draft);
  const assertCurrent = () => {
    if (!isRuntimeCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
  };
  assertCurrent();
  await database.withExclusiveTransactionAsync(async (transaction) => {
    assertCurrent();
    await persistWorkDraftMutation(transaction, draft);
    assertCurrent();
  });
  assertCurrent();
}

export async function restoreWorkDraft(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  localId: string;
}): Promise<WorkExecutionDraft | null> {
  const row = await input.database.getFirstAsync<{ payload_json: string }>(
    `SELECT payload_json FROM work_item
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND tombstone=0
       AND (sync_state NOT IN ('QUARANTINED','FROZEN')
         OR (sync_state='QUARANTINED' AND quarantine_reason='WORK_TERMINAL'
           AND json_extract(payload_json,'$.status') IN ('CONFLICT','REJECTED','QUARANTINED')))`,
    input.companyId, input.principalId, input.authzVersion, input.facilityId, input.localId,
  );
  if (!row) return null;
  const parsed = parseWorkPayload(row.payload_json);
  if (!parsed || parsed.cached.companyId !== input.companyId || parsed.cached.principalId !== input.principalId
    || parsed.cached.authzVersion !== input.authzVersion
    || parsed.cached.facilityId !== input.facilityId || parsed.cached.localId !== input.localId) {
    await quarantineInvalidCachedWork({ ...input });
    return null;
  }
  return parsed.draft;
}

export async function loadDurableWorkDrafts(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
}): Promise<WorkExecutionDraft[]> {
  const rows = await input.database.getAllAsync<{ local_id: string; payload_json: string }>(
    `SELECT local_id,payload_json FROM work_item
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND tombstone=0
       AND sync_state<>'CACHED'
       AND (sync_state NOT IN ('QUARANTINED','FROZEN')
         OR (sync_state='QUARANTINED' AND quarantine_reason='WORK_TERMINAL'
           AND json_extract(payload_json,'$.status') IN ('CONFLICT','REJECTED','QUARANTINED')))
     ORDER BY updated_at ASC,local_id ASC`,
    input.companyId, input.principalId, input.authzVersion, input.facilityId,
  );
  const result: WorkExecutionDraft[] = [];
  for (const row of rows) {
    const parsed = parseWorkPayload(row.payload_json);
    if (parsed?.draft
      && parsed.draft.companyId === input.companyId
      && parsed.draft.principalId === input.principalId
      && parsed.draft.authzVersion === input.authzVersion
      && parsed.draft.facilityId === input.facilityId
      && parsed.draft.localId === row.local_id) {
      result.push(parsed.draft);
    } else {
      await quarantineInvalidCachedWork({ ...input, localId: row.local_id });
    }
  }
  return result;
}

export async function readWorkReceiptState(input: {
  database: SqlDatabase;
  batchId: string;
}): Promise<WorkExecutionReceiptState> {
  const row = await input.database.getFirstAsync<{ state: string; change_state: string | null }>(
    `SELECT r.state,c.state AS change_state FROM sync_batch_runtime r
     LEFT JOIN sync_change_convergence c ON c.batch_id=r.batch_id WHERE r.batch_id=?`,
    input.batchId,
  );
  if (!row) return 'QUARANTINED';
  if (row.state === 'QUEUED') return 'QUEUED';
  if (row.state === 'RETRYABLE') return 'RETRYABLE';
  if (row.state === 'ACCEPTED') return 'ACCEPTED';
  if (row.state === 'QUARANTINED' || row.state === 'FROZEN') return 'QUARANTINED';
  if (row.state === 'TERMINAL' && row.change_state === 'CONVERGED') return 'APPLIED';
  if (row.state === 'TERMINAL' && row.change_state === 'NEEDS_ACTION') return 'CONFLICT';
  if (row.state === 'TERMINAL') return 'ACCEPTED';
  return 'SYNCING';
}
