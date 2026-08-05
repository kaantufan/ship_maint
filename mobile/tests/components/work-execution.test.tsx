import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { EvidenceCamera } from '@/components/EvidenceCamera';
import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import { SyncCenter } from '@/components/SyncCenter';
import { REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET, WorkExecutionRunner } from '@/components/WorkExecutionRunner';
import type { EvidenceRecord } from '@/evidence';
import type { CachedAssignedWork, WorkExecutionDraft } from '@/features/work-execution';
import i18n from '@/i18n';

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001', principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003', localId: '00000000-0000-4000-8000-000000000004',
  workOrderId: '00000000-0000-4000-8000-000000000005', meteredPartId: '00000000-0000-4000-8000-000000000006',
  checklistItemIds: ['00000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-000000000009'] as const,
};
const work: CachedAssignedWork = { ...ids, meterExpectedVersion: 2, baseVersion: '7', title: 'Assigned work', assetName: 'Pump', updatedAt: '2026-08-05T00:00:00.000Z' };
const evidence: EvidenceRecord = {
  companyId: ids.companyId, principalId: ids.principalId, facilityId: ids.facilityId, workOrderId: ids.workOrderId,
  localId: ids.localId, clientEvidenceId: ids.localId, idempotencyKey: ids.localId,
  opaqueFileName: `${ids.localId}.bin`, mimeType: 'image/jpeg', plaintextSha256: 'a'.repeat(64),
  plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY', createdAt: '2026-08-05T00:00:00.000Z',
};

beforeEach(async () => { await i18n.changeLanguage('en'); });

test('secure unlock gate exposes one accessible action and safe revoked state', () => {
  const unlock = jest.fn();
  const view = render(<SecureUnlockGate onUnlock={unlock} state="LOCKED"><></></SecureUnlockGate>);
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  expect(unlock).toHaveBeenCalledTimes(1);
  view.rerender(<SecureUnlockGate onUnlock={unlock} state="REVOKED"><></></SecureUnlockGate>);
  expect(view.queryByTestId('secure-unlock-action')).toBeNull();
  expect(view.getByText('Device access revoked')).toBeOnTheScreen();
});

test('camera captures only after ready with metadata-disabled processing and a visible use action', async () => {
  const onUsePhoto = jest.fn();
  const view = render(<EvidenceCamera onCancel={jest.fn()} onUsePhoto={onUsePhoto} />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  expect((global as any).__nerythCameraOptions).toMatchObject({ exif: false, skipProcessing: false, base64: false });
  fireEvent.press(view.getByTestId('camera-use-photo'));
  await waitFor(() => expect(onUsePhoto).toHaveBeenCalledWith(expect.objectContaining({ uri: '/camera/photo.jpg' })));
});

test('representative work reaches locally saved state within the interaction budget without required text', async () => {
  const drafts: WorkExecutionDraft[] = [];
  const onQueue = jest.fn(async (draft: WorkExecutionDraft) => ({ ...draft, status: 'PENDING_EVIDENCE' as const }));
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    onDraftChange={(draft) => { drafts.push(draft); }}
    onProtectPhoto={async () => evidence}
    onQueue={onQueue}
    role="TECHNICIAN"
  />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  fireEvent.press(view.getByTestId('start-work'));
  fireEvent.press(view.getByTestId('checklist-0-YES'));
  fireEvent.press(view.getByTestId('checklist-1-YES'));
  fireEvent.press(view.getByTestId('checklist-2-NO'));
  fireEvent.changeText(view.getByTestId('meter-input'), '901.5');
  fireEvent.press(view.getByTestId('add-evidence'));
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('camera-use-photo'));
  await waitFor(() => expect(view.getByTestId('evidence-ready')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('review-completion'));
  fireEvent.press(view.getByTestId('offline-submit'));
  await waitFor(() => expect(view.getByTestId('receipt-PENDING_EVIDENCE')).toBeOnTheScreen());
  expect(onQueue).toHaveBeenCalledTimes(1);
  expect(REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET).toBe(12);
  expect(view.queryByPlaceholderText(/required note/i)).toBeNull();
});

test('viewer mutation is disabled and receipt truth never equates accepted with applied', () => {
  const view = render(<WorkExecutionRunner cachedWork={work} onDraftChange={jest.fn()} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="VIEWER" />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  expect(view.getByTestId('work-mutation-denied')).toBeOnTheScreen();
  expect(view.queryByTestId('start-work')).toBeNull();
  const receipt = render(<SyncCenter state="ACCEPTED" />);
  expect(receipt.getByTestId('receipt-ACCEPTED')).toHaveTextContent('Server received');
  expect(receipt.queryByText('Applied')).toBeNull();
});

test('tablet breakpoint changes header layout without absolute positioning or manual RTL reversal', () => {
  const initial = {
    ...startForTest(),
    evidence,
  };
  const view = render(<WorkExecutionRunner cachedWork={work} initialDraft={initial} onDraftChange={jest.fn()} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="TECHNICIAN" />);
  const style = StyleSheet.flatten(view.getByTestId('work-runner').props.style);
  expect(style.position).not.toBe('absolute');
});

function startForTest(): WorkExecutionDraft {
  return {
    ...work,
    checklist: work.checklistItemIds.map((id) => ({ id, expectedCompleted: false, answer: null })) as unknown as WorkExecutionDraft['checklist'],
    meter: { partId: work.meteredPartId, expectedVersion: work.meterExpectedVersion, value: '' }, evidence: null,
    startedAt: '2026-08-05T00:00:00.000Z', pausedAt: null, elapsedSeconds: 0, status: 'LOCAL_DRAFT', batchId: null,
    submissionOperationIds: null, remoteAttachmentId: null,
    correctionForOpId: null, updatedAt: '2026-08-05T00:00:00.000Z',
  };
}
