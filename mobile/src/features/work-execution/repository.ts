import { MOBILE_MAX_BATCH_OPERATIONS, MOBILE_MAX_PAYLOAD_BYTES } from '@neryth/shared/mobile';
import { z } from 'zod';
import type { SqlDatabase } from '@/db/types';
import { MAX_EVIDENCE_ITEMS } from '@/evidence';
import {
  MAX_WORK_CHECKLIST_ITEMS,
  MAX_WORK_SUBMISSION_OPERATION_IDS,
  workDraftEvidenceItems,
  workOfflineFacts,
  type CachedAssignedWork,
  type WorkExecutionDraft,
  type WorkExecutionReceiptState,
} from './types';

const UuidSchema = z.string().uuid();
// Drafts and cache rows are read with .loose(): every known field keeps its exact rule, and fields a
// newer build added are kept as written instead of setting the whole row aside for ever.
const TimestampSchema = z.string().datetime({ offset: true });
const ChecklistItemSchema = z.object({
  id: UuidSchema,
  description: z.string().min(1).max(5_000),
  expectedCompleted: z.boolean(),
}).loose();

// Optional: rows cached before the snapshot carried these facts must keep parsing.
const WorkOfflineFactsShape = {
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  dueDate: TimestampSchema.nullable().optional(),
  meterReading: z.number().finite().nullable().optional(),
  meterUnit: z.literal('HOURS').nullable().optional(),
};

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
  ...WorkOfflineFactsShape,
  updatedAt: TimestampSchema,
}).loose().superRefine((value, context) => {
  if ((value.meteredPartId === null) !== (value.meterExpectedVersion === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Meter contract is inconsistent' });
  }
});

const EvidenceRecordSchema = z.object({
  companyId: UuidSchema,
  principalId: UuidSchema,
  authzVersion: z.number().int().min(1).max(2_147_483_647),
  facilityId: UuidSchema,
  workOrderId: UuidSchema,
  localId: UuidSchema,
  clientEvidenceId: UuidSchema,
  idempotencyKey: UuidSchema,
  opaqueFileName: z.string().regex(/^[0-9a-f-]{36}\.bin$/i),
  mimeType: z.enum(['image/jpeg', 'image/png', 'application/pdf']),
  kind: z.enum(['PHOTO', 'FILE', 'SIGNATURE']).optional(),
  displayName: z.string().min(1).max(255).optional(),
  protectionVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  metadataProtection: z.enum([
    'PHOTO_REENCODED_METADATA_REMOVED',
    'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
    'SIGNATURE_PNG_ANCILLARY_STRIPPED',
  ]).optional(),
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
  }).loose()).max(MAX_WORK_CHECKLIST_ITEMS),
  meter: z.object({
    partId: UuidSchema,
    expectedVersion: z.number().int().min(1).max(2_147_483_647),
    value: z.string().max(100),
  }).loose().nullable(),
  comment: z.string().max(10_000).default(''),
  ...WorkOfflineFactsShape,
  captureTimeEntry: z.boolean().default(false),
  inventoryConsumptions: z.array(z.object({
    inventoryItemId: UuidSchema,
    name: z.string().min(1).max(500),
    quantity: z.string().regex(/^\d+(?:\.\d{1,6})?$/),
    expectedVersion: z.number().int().min(1).max(2_147_483_647),
  }).loose()).max(50).default([]),
  evidenceItems: z.array(EvidenceRecordSchema).max(MAX_EVIDENCE_ITEMS).default([]),
  evidence: EvidenceRecordSchema.nullable().optional(),
  startedAt: TimestampSchema.nullable(),
  activeSegmentStartedAt: TimestampSchema.nullable(),
  pausedAt: TimestampSchema.nullable(),
  elapsedSeconds: z.number().int().nonnegative(),
  completedAt: TimestampSchema.optional(),
  status: z.enum(['LOCAL_DRAFT', 'PENDING_EVIDENCE', 'QUEUED', 'SYNCING', 'ACCEPTED', 'APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED']),
  batchId: UuidSchema.nullable(),
  submissionOperationIds: z.array(UuidSchema).min(1).max(MAX_WORK_SUBMISSION_OPERATION_IDS).nullable(),
  submissionBatchIds: z.array(UuidSchema).max(502).nullable(),
  submissionStage: z.number().int().min(0).max(501).nullable(),
  remoteAttachmentId: UuidSchema.nullable(),
  remoteAttachmentIds: z.array(z.object({
    evidenceLocalId: UuidSchema,
    attachmentId: UuidSchema,
  }).loose()).max(10).nullable().default(null),
  correctionForOpId: UuidSchema.nullable(),
  updatedAt: TimestampSchema,
}).loose().superRefine((value, context) => {
  const evidenceItems = value.evidenceItems.length > 0
    ? value.evidenceItems
    : value.evidence ? [value.evidence] : [];
  if (value.evidence && value.evidenceItems.length > 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Legacy and canonical evidence conflict' });
  }
  if (new Set(evidenceItems.map((item) => item.localId)).size !== evidenceItems.length
    || evidenceItems.some((item) => item.companyId !== value.companyId
      || item.principalId !== value.principalId
      || item.authzVersion !== value.authzVersion
      || item.facilityId !== value.facilityId
      || item.workOrderId !== value.workOrderId
      || (item.kind === undefined && item.mimeType !== 'image/jpeg')
      || (item.kind === 'PHOTO' && item.mimeType !== 'image/jpeg')
      || (item.kind === 'FILE' && item.mimeType !== 'application/pdf')
      || (item.kind === 'SIGNATURE' && item.mimeType !== 'image/png'))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Evidence scope or kind mismatch' });
  }
  if (value.remoteAttachmentIds
    && (value.remoteAttachmentIds.length !== evidenceItems.length
      || new Set(value.remoteAttachmentIds.map((item) => item.evidenceLocalId)).size !== evidenceItems.length
      || new Set(value.remoteAttachmentIds.map((item) => item.attachmentId)).size !== evidenceItems.length
      || value.remoteAttachmentIds.some((binding, index) => binding.evidenceLocalId !== evidenceItems[index]?.localId))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Evidence attachment binding mismatch' });
  }
});

type ParsedWorkPayload = {
  cached: CachedAssignedWork;
  draft: WorkExecutionDraft | null;
};

export type WorkDraftPersistenceExpectation = {
  syncState: 'CACHED' | 'LOCAL_DRAFT' | 'PENDING_EVIDENCE' | 'CONFLICT' | 'REJECTED';
  baseVersion: string;
  updatedAt: string;
};

function parseWorkPayload(payloadJson: string): ParsedWorkPayload | null {
  if (new TextEncoder().encode(payloadJson).byteLength > MOBILE_MAX_PAYLOAD_BYTES) return null;
  try {
    const decoded: unknown = JSON.parse(payloadJson);
    const draft = WorkExecutionDraftSchema.safeParse(decoded);
    if (draft.success) {
      const decodedDraft = draft.data;
      const evidenceItems = decodedDraft.evidenceItems.length > 0
        ? decodedDraft.evidenceItems
        : decodedDraft.evidence ? [decodedDraft.evidence] : [];
      const { evidence: _legacyEvidence, ...canonical } = decodedDraft;
      const value = {
        ...canonical,
        evidenceItems,
        remoteAttachmentIds: decodedDraft.remoteAttachmentIds
          ?? (decodedDraft.remoteAttachmentId && evidenceItems[0]
            ? [{ evidenceLocalId: evidenceItems[0].localId, attachmentId: decodedDraft.remoteAttachmentId }]
            : null),
      } as WorkExecutionDraft;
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
          ...workOfflineFacts(value),
          updatedAt: value.updatedAt,
        },
      };
    }
    const { priority, dueDate, meterReading, meterUnit, ...core } = CachedAssignedWorkSchema.parse(decoded);
    return { cached: { ...core, ...workOfflineFacts({ priority, dueDate, meterReading, meterUnit }) }, draft: null };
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

async function persistWorkDraftMutation(
  database: SqlDatabase,
  draft: WorkExecutionDraft,
  expected?: WorkDraftPersistenceExpectation,
): Promise<void> {
  const { evidence: _legacyEvidence, ...canonicalDraft } = draft;
  const canonicalPayload = {
    ...canonicalDraft,
    evidenceItems: workDraftEvidenceItems(draft),
  };
  const values = [
    draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId, draft.workOrderId,
    draft.baseVersion, draft.status, draft.status === 'QUARANTINED' ? 'WORK_TERMINAL' : null,
    JSON.stringify(canonicalPayload), draft.updatedAt,
  ];
  if (expected) {
    const transitionAllowed = draft.status === 'LOCAL_DRAFT'
      ? expected.syncState === 'CACHED' || expected.syncState === 'LOCAL_DRAFT'
        || expected.syncState === 'CONFLICT' || expected.syncState === 'REJECTED'
      : draft.status === 'PENDING_EVIDENCE'
        ? expected.syncState === 'LOCAL_DRAFT'
        : draft.status === 'QUARANTINED' && expected.syncState === 'PENDING_EVIDENCE';
    if (!transitionAllowed) throw new Error('WORK_DRAFT_TRANSITION_INVALID');
    const persisted = await database.runAsync(
      `UPDATE work_item SET base_version=?,sync_state=?,quarantine_reason=?,payload_json=?,updated_at=?
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND server_id=?
         AND tombstone=0 AND sync_state=? AND base_version=? AND updated_at=?
         AND sync_state NOT IN ('FROZEN','QUARANTINED')`,
      draft.baseVersion, draft.status, draft.status === 'QUARANTINED' ? 'WORK_TERMINAL' : null,
      JSON.stringify(canonicalPayload), draft.updatedAt,
      draft.companyId, draft.principalId, draft.authzVersion, draft.facilityId, draft.localId, draft.workOrderId,
      expected.syncState, expected.baseVersion, expected.updatedAt,
    );
    if (persisted.changes !== 1) throw new Error('WORK_DRAFT_PERSISTENCE_STALE');
    return;
  }
  if (draft.status === 'LOCAL_DRAFT') {
    const persisted = await database.runAsync(
      `INSERT INTO work_item(company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
        tombstone,sync_state,quarantine_reason,payload_json,updated_at)
       VALUES (?,?,?,?,?,?,?,NULL,0,?,?,?,?)
       ON CONFLICT(company_id,principal_id,authz_version,facility_id,local_id) DO NOTHING`,
      ...values,
    );
    if (persisted.changes !== 1) throw new Error('WORK_DRAFT_PERSISTENCE_BLOCKED');
    return;
  }
  const persisted = await database.runAsync(
    `INSERT INTO work_item(company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
      tombstone,sync_state,quarantine_reason,payload_json,updated_at)
     VALUES (?,?,?,?,?,?,?,NULL,0,?,?,?,?)
     ON CONFLICT(company_id,principal_id,authz_version,facility_id,local_id) DO UPDATE SET
       base_version=excluded.base_version,sync_state=excluded.sync_state,
       quarantine_reason=excluded.quarantine_reason,payload_json=excluded.payload_json,updated_at=excluded.updated_at
     WHERE work_item.tombstone=0
       AND work_item.sync_state NOT IN ('FROZEN','QUARANTINED')`,
    ...values,
  );
  if (persisted.changes !== 1) throw new Error('WORK_DRAFT_PERSISTENCE_BLOCKED');
}

export async function persistWorkDraft(
  database: SqlDatabase,
  draft: WorkExecutionDraft,
  isRuntimeCurrent?: () => boolean,
  expected?: WorkDraftPersistenceExpectation,
): Promise<void> {
  if (!isRuntimeCurrent) return persistWorkDraftMutation(database, draft, expected);
  const assertCurrent = () => {
    if (!isRuntimeCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
  };
  assertCurrent();
  await database.withExclusiveTransactionAsync(async (transaction) => {
    assertCurrent();
    await persistWorkDraftMutation(transaction, draft, expected);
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

export type UnsentWorkReason =
  /** Started on this device, not submitted yet. */
  | 'NOT_SUBMITTED'
  /** Submitted and waiting to be sent or confirmed. */
  | 'WAITING'
  /** The server refused it or it needs attention. */
  | 'FAILED'
  /** Frozen by an authorization change or a sign-out; it can no longer be sent. */
  | 'FROZEN'
  /** The job was reassigned, cancelled or closed in the office before it was sent. */
  | 'REMOVED';

export type UnsentWork = Readonly<{
  localId: string;
  facilityId: string;
  workOrderId: string | null;
  title: string;
  assetName: string | null;
  status: WorkExecutionReceiptState;
  reason: UnsentWorkReason;
  completedAt: string | null;
  checklist: readonly Readonly<{ description: string; answer: 'YES' | 'NO' | null }>[];
  meterValue: string | null;
  comment: string;
  evidenceCount: number;
}>;

const RECEIPT_STATES: readonly WorkExecutionReceiptState[] = [
  'LOCAL_DRAFT', 'PENDING_EVIDENCE', 'QUEUED', 'SYNCING', 'ACCEPTED', 'APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED',
];

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/**
 * Every draft of this principal the server has not confirmed, across facilities and
 * authorization versions, read-only. Frozen and removed rows stay immutable; this only
 * lets the user see them and keep a copy.
 */
export async function loadUnsentWork(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
}): Promise<UnsentWork[]> {
  const rows = await input.database.getAllAsync<{
    local_id: string;
    facility_id: string;
    authz_version: number;
    server_id: string | null;
    sync_state: string;
    tombstone: number;
    quarantine_reason: string | null;
    batch_state: string | null;
    payload_json: string;
  }>(
    `SELECT w.local_id,w.facility_id,w.authz_version,w.server_id,w.sync_state,w.tombstone,w.quarantine_reason,
       r.state AS batch_state,w.payload_json
     FROM work_item w
     LEFT JOIN sync_batch_runtime r ON r.batch_id=json_extract(w.payload_json,'$.batchId')
     WHERE w.company_id=? AND w.principal_id=? AND w.sync_state NOT IN ('CACHED','APPLIED')
       AND json_valid(w.payload_json)=1
       AND json_type(w.payload_json,'$.status')='text'
       AND json_extract(w.payload_json,'$.status')<>'APPLIED'
     ORDER BY w.updated_at DESC,w.local_id ASC`,
    input.companyId, input.principalId,
  );
  const result: UnsentWork[] = [];
  for (const row of rows) {
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(row.payload_json) as Record<string, unknown>; } catch { continue; }
    const status = RECEIPT_STATES.find((state) => state === payload.status) ?? 'QUARANTINED';
    const reason: UnsentWorkReason = row.tombstone === 1 && row.quarantine_reason === 'SERVER_TOMBSTONE'
      ? 'REMOVED'
      : row.sync_state === 'FROZEN' || row.batch_state === 'FROZEN' || row.authz_version !== input.authzVersion
        ? 'FROZEN'
        : row.sync_state === 'QUARANTINED' || status === 'CONFLICT' || status === 'REJECTED' || status === 'QUARANTINED'
          ? 'FAILED'
          : status === 'LOCAL_DRAFT' ? 'NOT_SUBMITTED' : 'WAITING';
    const checklist: unknown[] = Array.isArray(payload.checklist) ? payload.checklist : [];
    const evidenceItems: unknown[] = Array.isArray(payload.evidenceItems) ? payload.evidenceItems : [];
    const evidence = evidenceItems.length > 0 ? evidenceItems.length : payload.evidence ? 1 : 0;
    const meter = payload.meter && typeof payload.meter === 'object' ? payload.meter as Record<string, unknown> : null;
    result.push({
      localId: row.local_id,
      facilityId: row.facility_id,
      workOrderId: row.server_id ?? text(payload.workOrderId),
      title: text(payload.title) ?? row.local_id,
      assetName: text(payload.assetName),
      status,
      reason,
      completedAt: text(payload.completedAt),
      checklist: checklist.flatMap((item) => {
        const entry = item && typeof item === 'object' ? item as Record<string, unknown> : null;
        const description = entry ? text(entry.description) : null;
        if (!entry || !description) return [];
        return [{ description, answer: entry.answer === 'YES' || entry.answer === 'NO' ? entry.answer : null }];
      }),
      meterValue: meter ? text(meter.value) : null,
      comment: typeof payload.comment === 'string' ? payload.comment.trim() : '',
      evidenceCount: evidence,
    });
  }
  return result;
}

export async function readWorkReceiptState(input: {
  database: SqlDatabase;
  batchId: string;
}): Promise<WorkExecutionReceiptState> {
  // Read convergence and every sealed operation in one SQLite snapshot. A
  // terminal batch can contain conflicts/rejections; convergence only means
  // that its change feed has been consumed, not that its writes applied.
  const row = await input.database.getFirstAsync<{
    state: string;
    change_state: string | null;
    operation_count: number | null;
    operation_states: string;
  }>(
    `SELECT r.state,c.state AS change_state,b.operation_count,
       (SELECT json_group_array(s.state) FROM operation_envelope e
        LEFT JOIN operation_status s ON s.op_id=e.op_id
        WHERE e.batch_id=r.batch_id) AS operation_states
     FROM sync_batch_runtime r
     LEFT JOIN sync_batch b ON b.batch_id=r.batch_id
     LEFT JOIN sync_change_convergence c ON c.batch_id=r.batch_id WHERE r.batch_id=?`,
    input.batchId,
  );
  if (!row) return 'QUARANTINED';
  if (row.state === 'QUEUED') return 'QUEUED';
  if (row.state === 'RETRYABLE') return 'RETRYABLE';
  if (row.state === 'ACCEPTED') return 'ACCEPTED';
  if (row.state === 'QUARANTINED' || row.state === 'FROZEN') return 'QUARANTINED';
  if (row.state === 'TERMINAL') {
    let states: unknown;
    try { states = JSON.parse(row.operation_states); } catch { return 'QUARANTINED'; }
    if (typeof row.operation_count !== 'number' || !Number.isSafeInteger(row.operation_count)
      || row.operation_count < 1 || row.operation_count > MOBILE_MAX_BATCH_OPERATIONS
      || !Array.isArray(states) || states.length !== row.operation_count
      || states.some((state) => !['APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED'].includes(state))) {
      return 'QUARANTINED';
    }
    if (states.includes('QUARANTINED')) return 'QUARANTINED';
    if (states.includes('CONFLICT')) return 'CONFLICT';
    if (states.includes('REJECTED')) return 'REJECTED';
    if (row.change_state === 'CONVERGED') return 'APPLIED';
    if (row.change_state === 'NEEDS_ACTION') return 'CONFLICT';
    return 'ACCEPTED';
  }
  return 'SYNCING';
}
