import '@/i18n';
import { act, fireEvent, render } from '@testing-library/react-native';
import { WorkExecutionRunner } from '@/components/WorkExecutionRunner';
import { EvidenceError } from '@/evidence/types';
import type { EvidenceRecord } from '@/evidence';
import type { EvidenceDiagnostic } from '@/evidence/diagnostics';
import type { CachedAssignedWork, WorkExecutionDraft } from '@/features/work-execution';

let mockUsePhoto: ((picture: { uri: string }) => Promise<void>) | undefined;
jest.mock('@/components/EvidenceCamera', () => ({
  EvidenceCamera: (props: { onUsePhoto: typeof mockUsePhoto }) => { mockUsePhoto = props.onUsePhoto; return null; },
}));

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001', principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003', localId: '00000000-0000-4000-8000-000000000004',
  workOrderId: '00000000-0000-4000-8000-000000000005', meteredPartId: '00000000-0000-4000-8000-000000000006',
  checklistItems: [
    { id: '00000000-0000-4000-8000-000000000007', description: 'Safety isolation verified', expectedCompleted: false },
    { id: '00000000-0000-4000-8000-000000000008', description: 'Fluid level checked', expectedCompleted: false },
    { id: '00000000-0000-4000-8000-000000000009', description: 'Guards refitted', expectedCompleted: false },
  ] as const,
};
const work: CachedAssignedWork = { ...ids, authzVersion: 7, meterExpectedVersion: 2, baseVersion: '7', title: 'Assigned work', assetName: 'Pump', updatedAt: '2026-08-05T00:00:00.000Z' };
const evidence: EvidenceRecord = {
  companyId: ids.companyId, principalId: ids.principalId, authzVersion: work.authzVersion,
  facilityId: ids.facilityId, workOrderId: ids.workOrderId,
  localId: ids.localId, clientEvidenceId: ids.localId, idempotencyKey: ids.localId,
  opaqueFileName: `${ids.localId}.bin`, mimeType: 'image/jpeg', plaintextSha256: 'a'.repeat(64),
  plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY', createdAt: '2026-08-05T00:00:00.000Z',
};

function startForTest(): WorkExecutionDraft {
  return {
    ...work,
    checklist: work.checklistItems.map((item) => ({ ...item, answer: null })) as WorkExecutionDraft['checklist'],
    meter: { partId: work.meteredPartId!, expectedVersion: work.meterExpectedVersion!, value: '' },
    comment: '', captureTimeEntry: false, inventoryConsumptions: [], evidenceItems: [],
    startedAt: '2026-08-05T00:00:00.000Z', activeSegmentStartedAt: '2026-08-05T00:00:00.000Z', pausedAt: null, elapsedSeconds: 0, status: 'LOCAL_DRAFT', batchId: null,
    submissionOperationIds: null, submissionBatchIds: null, submissionStage: null, remoteAttachmentId: null,
    remoteAttachmentIds: null,
    correctionForOpId: null, updatedAt: '2026-08-05T00:00:00.000Z',
  };
}

function setup(protect: () => Promise<EvidenceRecord>, save = jest.fn(async () => {})) {
  const initial = startForTest();
  const events: EvidenceDiagnostic[] = [];
  const discard = jest.fn(async () => {});
  const view = render(<WorkExecutionRunner cachedWork={work}
    initialDraft={{ ...initial, checklist: initial.checklist.map((item) => ({ ...item, answer: 'YES' })), meter: { ...initial.meter!, value: '901' } }}
    role="TECHNICIAN" onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={discard}
    onDraftChange={save} onProtectPhoto={protect} onQueue={jest.fn()}
    onEvidenceDiagnostic={(event) => { events.push(event); }} />);
  fireEvent.press(view.getByTestId('add-evidence'));
  return { view, save, events, discard };
}

test('runner preserves low-storage code without leaking the native cause or saving a draft', async () => {
  const native = new EvidenceError('EVIDENCE_LOW_STORAGE', new Error('private-native-uri-token'));
  const { save } = setup(async () => { throw native; });
  let rejected: unknown;
  await act(async () => { try { await mockUsePhoto!({ uri: 'private-input' }); } catch (error) { rejected = error; } });
  expect(rejected).toMatchObject({ code: 'EVIDENCE_LOW_STORAGE', message: 'EVIDENCE_LOW_STORAGE' });
  expect((rejected as Error).cause).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
});

test('runner sanitizes unknown protection failures instead of exposing their messages', async () => {
  setup(async () => { throw Object.assign(new Error('private-native-uri-token'), { code: 'private-code' }); });
  await act(async () => {
    await expect(mockUsePhoto!({ uri: 'private-input' })).rejects.toThrow('EVIDENCE_DRAFT_MUTATION_FAILED');
  });
});

test('runner distinguishes draft-save failure after successful protection and discards the orphan', async () => {
  const { events, discard } = setup(async () => evidence, jest.fn(async () => { throw new Error('private-sql'); }));
  await act(async () => {
    await expect(mockUsePhoto!({ uri: 'private-input' })).rejects.toThrow('EVIDENCE_DRAFT_MUTATION_FAILED');
  });
  expect(discard).toHaveBeenCalledWith(evidence);
  expect(events).toEqual([{ stage: 'DRAFT_SAVE', status: 'START', code: null }, { stage: 'DRAFT_SAVE', status: 'FAIL', code: 'NATIVE_UNKNOWN' }]);
});
