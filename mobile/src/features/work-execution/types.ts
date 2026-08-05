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
  facilityId: string;
  localId: string;
  workOrderId: string;
  baseVersion: string;
  title: string;
  assetName: string;
  checklist: readonly [
    { id: string; expectedCompleted: boolean; answer: ChecklistAnswer },
    { id: string; expectedCompleted: boolean; answer: ChecklistAnswer },
    { id: string; expectedCompleted: boolean; answer: ChecklistAnswer },
  ];
  meter: { partId: string; expectedVersion: number; value: string };
  evidence: EvidenceRecord | null;
  startedAt: string | null;
  pausedAt: string | null;
  elapsedSeconds: number;
  status: WorkExecutionReceiptState;
  batchId: string | null;
  submissionOperationIds: readonly string[] | null;
  remoteAttachmentId: string | null;
  correctionForOpId: string | null;
  updatedAt: string;
};

export type CachedAssignedWork = Pick<
  WorkExecutionDraft,
  'companyId' | 'principalId' | 'facilityId' | 'localId' | 'workOrderId' | 'baseVersion' | 'title' | 'assetName'
> & {
  checklistItemIds: readonly [string, string, string];
  meteredPartId: string;
  meterExpectedVersion: number;
  updatedAt: string;
};

export type WorkExecutionRole = 'REQUESTER' | 'VIEWER' | 'TECHNICIAN' | 'MANAGER' | 'ADMIN' | 'SUPER_ADMIN';

export function canExecuteAssignedWork(role: WorkExecutionRole): boolean {
  return role === 'TECHNICIAN' || role === 'MANAGER' || role === 'ADMIN' || role === 'SUPER_ADMIN';
}

export function startDraft(work: CachedAssignedWork, now: string): WorkExecutionDraft {
  return {
    ...work,
    checklist: [
      { id: work.checklistItemIds[0], expectedCompleted: false, answer: null },
      { id: work.checklistItemIds[1], expectedCompleted: false, answer: null },
      { id: work.checklistItemIds[2], expectedCompleted: false, answer: null },
    ],
    meter: { partId: work.meteredPartId, expectedVersion: work.meterExpectedVersion, value: '' },
    evidence: null,
    startedAt: now,
    pausedAt: null,
    elapsedSeconds: 0,
    status: 'LOCAL_DRAFT',
    batchId: null,
    submissionOperationIds: null,
    remoteAttachmentId: null,
    correctionForOpId: null,
    updatedAt: now,
  };
}

export function pauseOrResumeDraft(draft: WorkExecutionDraft, now: string): WorkExecutionDraft {
  if (draft.pausedAt) {
    const added = Math.max(0, Math.floor((Date.parse(now) - Date.parse(draft.pausedAt)) / 1000));
    return { ...draft, pausedAt: null, elapsedSeconds: draft.elapsedSeconds + added, updatedAt: now };
  }
  return { ...draft, pausedAt: now, updatedAt: now };
}

export function validateCompletionDraft(draft: WorkExecutionDraft): void {
  if (!draft.checklist.every((item) => item.answer !== null)) throw new Error('CHECKLIST_INCOMPLETE');
  if (!/^\d+(?:[.,]\d{1,3})?$/.test(draft.meter.value)) throw new Error('MEASUREMENT_INVALID');
  const value = Number(draft.meter.value.replace(',', '.'));
  if (!Number.isFinite(value) || value < 0) throw new Error('MEASUREMENT_INVALID');
  if (!draft.evidence || draft.evidence.state !== 'READY') throw new Error('EVIDENCE_REQUIRED');
}
