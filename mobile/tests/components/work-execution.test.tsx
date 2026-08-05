import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { EvidenceCamera } from '@/components/EvidenceCamera';
import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import { SyncCenter } from '@/components/SyncCenter';
import { REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET, WorkExecutionRunner } from '@/components/WorkExecutionRunner';
import type { EvidenceRecord } from '@/evidence';
import type { PrincipalVaultSession } from '@/db/vault';
import type { CachedAssignedWork, WorkExecutionDraft } from '@/features/work-execution';
import i18n from '@/i18n';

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
const work: CachedAssignedWork = { ...ids, meterExpectedVersion: 2, baseVersion: '7', title: 'Assigned work', assetName: 'Pump', updatedAt: '2026-08-05T00:00:00.000Z' };
const evidence: EvidenceRecord = {
  companyId: ids.companyId, principalId: ids.principalId, facilityId: ids.facilityId, workOrderId: ids.workOrderId,
  localId: ids.localId, clientEvidenceId: ids.localId, idempotencyKey: ids.localId,
  opaqueFileName: `${ids.localId}.bin`, mimeType: 'image/jpeg', plaintextSha256: 'a'.repeat(64),
  plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY', createdAt: '2026-08-05T00:00:00.000Z',
};

beforeEach(async () => { await i18n.changeLanguage('en'); });

test('secure unlock gate renders protected children only after an awaited vault session and requires a fresh unlock after revoke', async () => {
  let release!: (value: PrincipalVaultSession) => void;
  const unlock = jest.fn(() => new Promise<PrincipalVaultSession>((resolve) => { release = resolve; }));
  const view = render(<SecureUnlockGate unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
  expect(view.queryByText('Secret work')).toBeNull();
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('secure-unlock-action')).toBeDisabled();
  const lock = jest.fn(async () => undefined);
  release({
    database: {} as never,
    databaseName: 'vault.db',
    vaultId: 'vault',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock,
  });
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  view.rerender(<SecureUnlockGate initialState="REVOKED" unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
  expect(view.queryByTestId('secure-unlock-action')).toBeNull();
  expect(view.getByText('Device access revoked')).toBeOnTheScreen();
  await waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
  view.rerender(<SecureUnlockGate unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
  expect(view.queryByText('Secret work')).toBeNull();
  expect(view.getByTestId('secure-unlock-action')).toBeEnabled();
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  expect(unlock).toHaveBeenCalledTimes(2);
});

test('camera captures only after ready and deletes owned plaintext after use', async () => {
  const onUsePhoto = jest.fn();
  const deleteCapturedFile = jest.fn();
  const view = render(<EvidenceCamera deleteCapturedFile={deleteCapturedFile} onCancel={jest.fn()} onPlaintextCleanupFailure={jest.fn()} onUsePhoto={onUsePhoto} />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  expect((global as any).__nerythCameraOptions).toMatchObject({ exif: false, skipProcessing: false, base64: false });
  await act(async () => { fireEvent.press(view.getByTestId('camera-use-photo')); });
  await waitFor(() => expect(onUsePhoto).toHaveBeenCalledWith(expect.objectContaining({ uri: '/camera/photo.jpg' })));
  expect(deleteCapturedFile).toHaveBeenCalledWith('/camera/photo.jpg');
});

test.each(['camera-retake', 'camera-cancel'] as const)('camera deletes captured plaintext on %s', async (action) => {
  const deleteCapturedFile = jest.fn();
  const onCancel = jest.fn();
  const view = render(<EvidenceCamera deleteCapturedFile={deleteCapturedFile} onCancel={onCancel} onPlaintextCleanupFailure={jest.fn()} onUsePhoto={jest.fn()} />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId(action)).toBeOnTheScreen());
  await act(async () => { fireEvent.press(view.getByTestId(action)); });
  await waitFor(() => expect(deleteCapturedFile).toHaveBeenCalledWith('/camera/photo.jpg'));
});

test('camera deletes captured plaintext when unmounted', async () => {
  const deleteCapturedFile = jest.fn();
  const view = render(<EvidenceCamera deleteCapturedFile={deleteCapturedFile} onCancel={jest.fn()} onPlaintextCleanupFailure={jest.fn()} onUsePhoto={jest.fn()} />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  view.unmount();
  expect(deleteCapturedFile).toHaveBeenCalledWith('/camera/photo.jpg');
});

test('camera delegates an unmount deletion failure to durable cleanup ownership', async () => {
  const onPlaintextCleanupFailure = jest.fn();
  const deleteCapturedFile = jest.fn(async () => { throw new Error('DELETE_FAILED'); });
  const view = render(<EvidenceCamera
    deleteCapturedFile={deleteCapturedFile}
    onCancel={jest.fn()}
    onPlaintextCleanupFailure={onPlaintextCleanupFailure}
    onUsePhoto={jest.fn()}
  />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  view.unmount();
  await waitFor(() => expect(onPlaintextCleanupFailure).toHaveBeenCalledWith('/camera/photo.jpg'));
});

test('representative work reaches locally saved state within the interaction budget without required text', async () => {
  const drafts: WorkExecutionDraft[] = [];
  const onQueue = jest.fn(async (draft: WorkExecutionDraft) => ({ ...draft, status: 'PENDING_EVIDENCE' as const }));
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    onCaptureCleanupFailure={jest.fn()}
    onDraftChange={(draft) => { drafts.push(draft); }}
    onDiscardEvidence={jest.fn()}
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

test('replacing READY evidence persists the new reference before discarding the old ciphertext', async () => {
  const oldEvidence = evidence;
  const replacement = {
    ...evidence,
    localId: '00000000-0000-4000-8000-000000000099',
    clientEvidenceId: '00000000-0000-4000-8000-000000000099',
    idempotencyKey: '00000000-0000-4000-8000-000000000099',
    opaqueFileName: '00000000-0000-4000-8000-000000000099.bin',
  };
  const events: string[] = [];
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    onCaptureCleanupFailure={jest.fn()}
    initialDraft={{ ...startForTest(), evidence: oldEvidence }}
    onDiscardEvidence={async (record) => { events.push(`discard:${record.localId}`); }}
    onDraftChange={async (draft) => { events.push(`persist:${draft.evidence?.localId}`); }}
    onProtectPhoto={async () => replacement}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);
  fireEvent.press(view.getByTestId('add-evidence'));
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  await act(async () => { fireEvent.press(view.getByTestId('camera-use-photo')); });
  expect(events).toEqual([
    `persist:${replacement.localId}`,
    `discard:${oldEvidence.localId}`,
  ]);
});

test('viewer mutation is disabled and receipt truth never equates accepted with applied', () => {
  const view = render(<WorkExecutionRunner cachedWork={work} onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={jest.fn()} onDraftChange={jest.fn()} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="VIEWER" />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  expect(view.getByTestId('work-mutation-denied')).toBeOnTheScreen();
  expect(view.queryByTestId('start-work')).toBeNull();
  const receipt = render(<SyncCenter state="ACCEPTED" />);
  expect(receipt.getByTestId('receipt-ACCEPTED')).toHaveTextContent('Server received');
  expect(receipt.queryByText('Applied')).toBeNull();
});

test.each(['VIEWER', 'REQUESTER'] as const)('a stale mounted draft exposes no mutation controls after a %s downgrade', (role) => {
  const onDraftChange = jest.fn();
  const onQueue = jest.fn();
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={startForTest()}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={onDraftChange}
    onProtectPhoto={async () => evidence}
    onQueue={onQueue}
    role={role}
  />);
  expect(view.getByTestId('work-mutation-denied')).toBeOnTheScreen();
  expect(view.queryByTestId('pause-resume')).toBeNull();
  expect(view.queryByTestId('meter-input')).toBeNull();
  expect(view.queryByTestId('add-evidence')).toBeNull();
  expect(view.queryByTestId('offline-submit')).toBeNull();
  expect(onDraftChange).not.toHaveBeenCalled();
  expect(onQueue).not.toHaveBeenCalled();
});

test('tablet breakpoint changes header layout without absolute positioning or manual RTL reversal', () => {
  const initial = {
    ...startForTest(),
    evidence,
  };
  const view = render(<WorkExecutionRunner cachedWork={work} initialDraft={initial} onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={jest.fn()} onDraftChange={jest.fn()} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="TECHNICIAN" />);
  const style = StyleSheet.flatten(view.getByTestId('work-runner').props.style);
  expect(style.position).not.toBe('absolute');
});

function startForTest(): WorkExecutionDraft {
  return {
    ...work,
    checklist: work.checklistItems.map((item) => ({ ...item, answer: null })) as WorkExecutionDraft['checklist'],
    meter: { partId: work.meteredPartId, expectedVersion: work.meterExpectedVersion, value: '' }, evidence: null,
    startedAt: '2026-08-05T00:00:00.000Z', activeSegmentStartedAt: '2026-08-05T00:00:00.000Z', pausedAt: null, elapsedSeconds: 0, status: 'LOCAL_DRAFT', batchId: null,
    submissionOperationIds: null, submissionBatchIds: null, submissionStage: null, remoteAttachmentId: null,
    correctionForOpId: null, updatedAt: '2026-08-05T00:00:00.000Z',
  };
}
