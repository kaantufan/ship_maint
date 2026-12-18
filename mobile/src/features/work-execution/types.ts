import { MAX_EVIDENCE_ITEMS, type EvidenceRecord } from '@/evidence';

export const MAX_WORK_CHECKLIST_ITEMS = 500;
export const MAX_WORK_OPTIONAL_FINAL_OPERATIONS = 4;
export const MAX_WORK_SUBMISSION_OPERATION_IDS = MAX_WORK_CHECKLIST_ITEMS
  + MAX_EVIDENCE_ITEMS
  + MAX_WORK_OPTIONAL_FINAL_OPERATIONS
  + 2; // Work-order start and completion.

export type WorkExecutionReceiptState =
  | 'LOCAL_DRAFT'
  | 'PENDING_EVIDENCE'
  | 'QUEUED'
  | 'SYNCING'
  | 'ACCEPTED'
  | 'APPLIED'
  | 'RETRYABLE'
  | 'CONFLICT'
  | 'REJECTED'
  | 'QUARANTINED';

export type ChecklistAnswer = 'YES' | 'NO' | null;

export type WorkPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type WorkOfflineFacts = Pick<WorkExecutionDraft, 'priority' | 'dueDate' | 'meterReading' | 'meterUnit'>;

/** Copies only the offline facts that are present, so older cache rows keep omitting them. */
export function workOfflineFacts(source: Readonly<{ [K in keyof WorkOfflineFacts]?: WorkOfflineFacts[K] | undefined }>): WorkOfflineFacts {
  return {
    ...(source.priority !== undefined ? { priority: source.priority } : {}),
    ...(source.dueDate !== undefined ? { dueDate: source.dueDate } : {}),
    ...(source.meterReading !== undefined ? { meterReading: source.meterReading } : {}),
    ...(source.meterUnit !== undefined ? { meterUnit: source.meterUnit } : {}),
  };
}

export type WorkExecutionDraft = {
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  localId: string;
  workOrderId: string;
  baseVersion: string;
  title: string;
  assetName: string;
  checklist: readonly {
    id: string;
    description: string;
    expectedCompleted: boolean;
    answer: ChecklistAnswer;
  }[];
  meter: { partId: string; expectedVersion: number; value: string } | null;
  comment: string;
  /** Offline card and meter facts from the my-work snapshot; absent on caches written before they existed. */
  priority?: WorkPriority;
  dueDate?: string | null;
  meterReading?: number | null;
  meterUnit?: 'HOURS' | null;
  captureTimeEntry: boolean;
  inventoryConsumptions: readonly {
    inventoryItemId: string;
    name: string;
    quantity: string;
    expectedVersion: number;
  }[];
  evidenceItems: readonly EvidenceRecord[];
  /** Read-only migration input. New drafts and persisted payloads omit this field. */
  evidence?: EvidenceRecord | null;
  startedAt: string | null;
  activeSegmentStartedAt: string | null;
  pausedAt: string | null;
  elapsedSeconds: number;
  /** When the user finished the work (first queued); absent on drafts queued before it existed. */
  completedAt?: string;
  status: WorkExecutionReceiptState;
  batchId: string | null;
  submissionOperationIds: readonly string[] | null;
  submissionBatchIds: readonly string[] | null;
  submissionStage: number | null;
  remoteAttachmentId: string | null;
  remoteAttachmentIds: readonly { evidenceLocalId: string; attachmentId: string }[] | null;
  correctionForOpId: string | null;
  updatedAt: string;
};

export type CachedAssignedWork = Pick<
  WorkExecutionDraft,
  'companyId' | 'principalId' | 'authzVersion' | 'facilityId' | 'localId' | 'workOrderId' | 'baseVersion' | 'title' | 'assetName'
  | keyof WorkOfflineFacts
> & {
  checklistItems: readonly { id: string; description: string; expectedCompleted: boolean }[];
  meteredPartId: string | null;
  meterExpectedVersion: number | null;
  updatedAt: string;
};

export type WorkExecutionRole = 'REQUESTER' | 'VIEWER' | 'TECHNICIAN' | 'MANAGER' | 'ADMIN' | 'SUPER_ADMIN';

export function canExecuteAssignedWork(role: WorkExecutionRole): boolean {
  return role === 'TECHNICIAN' || role === 'MANAGER' || role === 'ADMIN' || role === 'SUPER_ADMIN';
}

export function startDraft(work: CachedAssignedWork, now: string): WorkExecutionDraft {
  if ((work.meteredPartId === null) !== (work.meterExpectedVersion === null)) {
    throw new Error('WORK_METER_CONTRACT_INVALID');
  }
  return {
    companyId: work.companyId,
    principalId: work.principalId,
    authzVersion: work.authzVersion,
    facilityId: work.facilityId,
    localId: work.localId,
    workOrderId: work.workOrderId,
    baseVersion: work.baseVersion,
    title: work.title,
    assetName: work.assetName,
    ...workOfflineFacts(work),
    checklist: work.checklistItems.map((item) => ({ ...item, answer: null })),
    meter: work.meteredPartId && work.meterExpectedVersion !== null
      ? { partId: work.meteredPartId, expectedVersion: work.meterExpectedVersion, value: '' }
      : null,
    comment: '',
    captureTimeEntry: false,
    inventoryConsumptions: [],
    evidenceItems: [],
    startedAt: now,
    activeSegmentStartedAt: now,
    pausedAt: null,
    elapsedSeconds: 0,
    status: 'LOCAL_DRAFT',
    batchId: null,
    submissionOperationIds: null,
    submissionBatchIds: null,
    submissionStage: null,
    remoteAttachmentId: null,
    remoteAttachmentIds: null,
    correctionForOpId: null,
    updatedAt: now,
  };
}

export function pauseOrResumeDraft(draft: WorkExecutionDraft, now: string): WorkExecutionDraft {
  if (draft.pausedAt) {
    return { ...draft, pausedAt: null, activeSegmentStartedAt: now, updatedAt: now };
  }
  return {
    ...draft,
    pausedAt: now,
    activeSegmentStartedAt: null,
    elapsedSeconds: activeElapsedSecondsAt(draft, now),
    updatedAt: now,
  };
}

export function activeElapsedSecondsAt(draft: WorkExecutionDraft, now: string): number {
  if (!draft.activeSegmentStartedAt || draft.pausedAt) return draft.elapsedSeconds;
  const segmentMilliseconds = Date.parse(now) - Date.parse(draft.activeSegmentStartedAt);
  if (!Number.isFinite(segmentMilliseconds) || segmentMilliseconds <= 0) return draft.elapsedSeconds;
  return draft.elapsedSeconds + Math.floor(segmentMilliseconds / 1000);
}

export function workDraftEvidenceItems(
  draft: Pick<WorkExecutionDraft, 'evidenceItems' | 'evidence'>,
): readonly EvidenceRecord[] {
  if (draft.evidenceItems?.length > 0) return draft.evidenceItems;
  return draft.evidence ? [draft.evidence] : [];
}

// Static table, not Intl: Hermes does not localize every Intl feature. fr/ru group with a space, which a decimal pad
// cannot type, so they have no grouping separator to guard against.
const COMMA_DECIMAL_LANGUAGES = ['tr', 'de', 'es', 'pt', 'fr', 'ru'];
const DOT_GROUPING_LANGUAGES = ['tr', 'de', 'es', 'pt'];
const NO_GROUPING_LANGUAGES = ['fr', 'ru'];

// Meters are shown without a thousands separator, so a value typed with the active locale's one ("1.262" in tr for
// 1262, "1,262" in en) would silently be read as 1.262 h. INPUT-TIME UX ONLY: the seal path keeps the legacy rule
// in validateCompletionDraft so drafts queued before this check can never be stranded.
export function isGroupedMeterInput(value: string, locale: string): boolean {
  const language = locale.toLowerCase().split(/[-_]/)[0] ?? '';
  if (NO_GROUPING_LANGUAGES.includes(language)) return false;
  const group = DOT_GROUPING_LANGUAGES.includes(language) ? '\\.' : ',';
  const decimal = COMMA_DECIMAL_LANGUAGES.includes(language) ? ',' : '\\.';
  return new RegExp(`^[1-9]\\d{0,2}(?:${group}\\d{3})+(?:${decimal}\\d+)?$`).test(value);
}

const METER_INPUT = /^\d+(?:[.,]\d{1,3})?$/;

export function isValidMeterInput(value: string, locale: string): boolean {
  return METER_INPUT.test(value) && !isGroupedMeterInput(value, locale);
}

export function validateCompletionDraft(draft: WorkExecutionDraft): void {
  if (!draft.checklist.every((item) => item.answer !== null)) throw new Error('CHECKLIST_INCOMPLETE');
  if (draft.meter) {
    if (!METER_INPUT.test(draft.meter.value)) throw new Error('MEASUREMENT_INVALID');
    const value = Number(draft.meter.value.replace(',', '.'));
    if (!Number.isFinite(value) || value < 0) throw new Error('MEASUREMENT_INVALID');
  }
  const evidenceItems = workDraftEvidenceItems(draft);
  if (evidenceItems.length < 1 || evidenceItems.length > MAX_EVIDENCE_ITEMS
    || new Set(evidenceItems.map((item) => item.localId)).size !== evidenceItems.length
    || new Set(evidenceItems.map((item) => item.clientEvidenceId)).size !== evidenceItems.length
    || new Set(evidenceItems.map((item) => item.idempotencyKey)).size !== evidenceItems.length
    || evidenceItems.some((item) => item.state !== 'READY'
      || item.companyId !== draft.companyId
      || item.principalId !== draft.principalId
      || item.authzVersion !== draft.authzVersion
      || item.facilityId !== draft.facilityId
      || item.workOrderId !== draft.workOrderId
      || (item.kind === undefined && item.mimeType !== 'image/jpeg')
      || (item.kind === 'PHOTO' && item.mimeType !== 'image/jpeg')
      || (item.kind === 'FILE' && item.mimeType !== 'application/pdf')
      || (item.kind === 'SIGNATURE' && item.mimeType !== 'image/png'))) {
    throw new Error('EVIDENCE_REQUIRED');
  }
  if (draft.comment.trim().length > 10_000) throw new Error('COMMENT_INVALID');
  if (draft.inventoryConsumptions.length > 50
    || new Set(draft.inventoryConsumptions.map((item) => item.inventoryItemId)).size !== draft.inventoryConsumptions.length
    || draft.inventoryConsumptions.some((item) => (
      !/^\d+(?:\.\d{1,6})?$/.test(item.quantity)
      || Number(item.quantity) <= 0
      || !Number.isInteger(item.expectedVersion)
      || item.expectedVersion < 1
    ))) throw new Error('INVENTORY_CONSUMPTION_INVALID');
}
