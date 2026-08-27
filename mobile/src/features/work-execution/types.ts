import type { EvidenceRecord } from '@/evidence';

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
  captureTimeEntry: boolean;
  inventoryConsumptions: readonly {
    inventoryItemId: string;
    name: string;
    quantity: string;
    expectedVersion: number;
  }[];
  evidence: EvidenceRecord | null;
  startedAt: string | null;
  activeSegmentStartedAt: string | null;
  pausedAt: string | null;
  elapsedSeconds: number;
  status: WorkExecutionReceiptState;
  batchId: string | null;
  submissionOperationIds: readonly string[] | null;
  submissionBatchIds: readonly string[] | null;
  submissionStage: number | null;
  remoteAttachmentId: string | null;
  correctionForOpId: string | null;
  updatedAt: string;
};

export type CachedAssignedWork = Pick<
  WorkExecutionDraft,
  'companyId' | 'principalId' | 'authzVersion' | 'facilityId' | 'localId' | 'workOrderId' | 'baseVersion' | 'title' | 'assetName'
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
    ...work,
    checklist: work.checklistItems.map((item) => ({ ...item, answer: null })),
    meter: work.meteredPartId && work.meterExpectedVersion !== null
      ? { partId: work.meteredPartId, expectedVersion: work.meterExpectedVersion, value: '' }
      : null,
    comment: '',
    captureTimeEntry: false,
    inventoryConsumptions: [],
    evidence: null,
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

export function validateCompletionDraft(draft: WorkExecutionDraft): void {
  if (!draft.checklist.every((item) => item.answer !== null)) throw new Error('CHECKLIST_INCOMPLETE');
  if (draft.meter) {
    if (!/^\d+(?:[.,]\d{1,3})?$/.test(draft.meter.value)) throw new Error('MEASUREMENT_INVALID');
    const value = Number(draft.meter.value.replace(',', '.'));
    if (!Number.isFinite(value) || value < 0) throw new Error('MEASUREMENT_INVALID');
  }
  if (!draft.evidence || draft.evidence.state !== 'READY') throw new Error('EVIDENCE_REQUIRED');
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
