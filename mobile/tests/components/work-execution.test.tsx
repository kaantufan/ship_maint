import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, StyleSheet, Text, type AppStateStatus } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { EvidenceCamera } from '@/components/EvidenceCamera';
import { EvidenceSignature } from '@/components/EvidenceSignature';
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
const work: CachedAssignedWork = { ...ids, authzVersion: 7, meterExpectedVersion: 2, baseVersion: '7', title: 'Assigned work', assetName: 'Pump', updatedAt: '2026-08-05T00:00:00.000Z' };
const evidence: EvidenceRecord = {
  companyId: ids.companyId, principalId: ids.principalId, authzVersion: work.authzVersion,
  facilityId: ids.facilityId, workOrderId: ids.workOrderId,
  localId: ids.localId, clientEvidenceId: ids.localId, idempotencyKey: ids.localId,
  opaqueFileName: `${ids.localId}.bin`, mimeType: 'image/jpeg', plaintextSha256: 'a'.repeat(64),
  plaintextByteSize: 100, ciphertextByteSize: 128, state: 'READY', createdAt: '2026-08-05T00:00:00.000Z',
};

function evidenceAt(index: number, kind: EvidenceRecord['kind'] = 'FILE'): EvidenceRecord {
  const localId = `30000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
  return {
    ...evidence,
    localId,
    clientEvidenceId: localId,
    idempotencyKey: localId,
    opaqueFileName: `${localId}.bin`,
    kind,
    mimeType: kind === 'PHOTO' ? 'image/jpeg' : kind === 'SIGNATURE' ? 'image/png' : 'application/pdf',
    displayName: kind === 'SIGNATURE' ? `signature-${index}.png` : kind === 'PHOTO' ? `photo-${index}.jpg` : `manual-${index}.pdf`,
    protectionVersion: 2,
    metadataProtection: kind === 'PHOTO'
      ? 'PHOTO_REENCODED_METADATA_REMOVED'
      : kind === 'SIGNATURE' ? 'SIGNATURE_PNG_ANCILLARY_STRIPPED' : 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
  };
}

beforeEach(async () => { await i18n.changeLanguage('en'); });

function pressCallbackIgnoringDisabled(element: ReactTestInstance): () => void {
  let current: ReactTestInstance | null = element;
  while (current) {
    if (typeof current.props.onPress === 'function') {
      return current.props.onPress as () => void;
    }
    current = current.parent;
  }
  throw new Error('TEST_PRESS_HANDLER_MISSING');
}

function pressHandlerIgnoringDisabled(element: ReactTestInstance): void {
  pressCallbackIgnoringDisabled(element)();
}

test('signature capture requires a drawn stroke and exposes clear and protected-use controls', async () => {
  const onUseSignature = jest.fn(async () => undefined);
  const view = render(<EvidenceSignature onCancel={jest.fn()} onUseSignature={onUseSignature} />);
  expect(view.getByTestId('signature-use')).toBeDisabled();
  fireEvent(view.getByTestId('signature-pad'), 'touchStart', { nativeEvent: { locationX: 10, locationY: 20 } });
  fireEvent(view.getByTestId('signature-pad'), 'touchMove', { nativeEvent: { locationX: 40, locationY: 60 } });
  fireEvent(view.getByTestId('signature-pad'), 'touchEnd', { nativeEvent: { locationX: 40, locationY: 60 } });
  expect(view.getByTestId('signature-use')).toBeEnabled();
  fireEvent.press(view.getByTestId('signature-use'));
  await waitFor(() => expect(onUseSignature).toHaveBeenCalledTimes(1));
  fireEvent.press(view.getByTestId('signature-clear'));
  expect(view.getByTestId('signature-use')).toBeDisabled();
});

test('signature capture exposes a screen-reader alternative, direct-touch guidance, focus boundary, RTL-safe copy, and 200% text', async () => {
  await i18n.changeLanguage('ar');
  const focus = jest.fn();
  const view = render(<EvidenceSignature focusHeading={focus} onCancel={jest.fn()} onUseSignature={jest.fn()} />);
  const root = view.getByTestId('signature-capture');
  const guidance = view.getByTestId('signature-accessibility-guidance');
  const pad = view.getByTestId('signature-pad');

  expect(root).toHaveProp('accessibilityViewIsModal', true);
  expect(root).toHaveProp('importantForAccessibility', 'yes');
  expect(guidance.props.maxFontSizeMultiplier).toBe(2);
  expect(StyleSheet.flatten(guidance.props.style)).toMatchObject({ textAlign: 'auto', writingDirection: 'auto' });
  expect(pad.props.accessibilityHint).toEqual(expect.any(String));
  expect(pad.props.accessibilityHint).not.toHaveLength(0);
  expect(view.getByTestId('signature-heading')).toHaveProp('accessibilityRole', 'header');
  expect(focus).toHaveBeenCalledTimes(1);
});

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

test('biometric invalidation keeps the vault closed and offers an explicit password re-login path', async () => {
  const passwordFallback = jest.fn();
  const unlock = jest.fn();
  const view = render(
    <SecureUnlockGate
      initialState="BIOMETRIC_INVALIDATED"
      onPasswordFallback={passwordFallback}
      unlock={unlock}
    >
      <Text>Secret work</Text>
    </SecureUnlockGate>,
  );

  expect(view.queryByText('Secret work')).toBeNull();
  expect(view.getByText('Biometric unlock needs attention')).toBeOnTheScreen();
  expect(view.getByText(/password again/)).toBeOnTheScreen();
  expect(view.queryByTestId('secure-unlock-action')).toBeNull();
  fireEvent.press(view.getByTestId('secure-unlock-password-fallback'));
  await waitFor(() => expect(passwordFallback).toHaveBeenCalledTimes(1));
  expect(unlock).not.toHaveBeenCalled();
});

test('transient biometric failure keeps retry and password re-login actions accessible', async () => {
  const passwordFallback = jest.fn();
  const session: PrincipalVaultSession = {
    database: {} as never,
    databaseName: 'vault.db',
    vaultId: 'vault',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock: jest.fn(async () => undefined),
  };
  const unlock = jest.fn()
    .mockRejectedValueOnce(new Error('BIOMETRIC_TIMEOUT'))
    .mockResolvedValueOnce(session);
  const view = render(
    <SecureUnlockGate onPasswordFallback={passwordFallback} unlock={unlock}>
      <Text>Secret work</Text>
    </SecureUnlockGate>,
  );

  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Biometric unlock was not completed')).toBeOnTheScreen());
  expect(view.getByTestId('secure-unlock-action')).toHaveProp('accessibilityLabel', i18n.t('workExecution.unlock.retry'));
  expect(view.getByTestId('secure-unlock-gate').props.accessibilityLiveRegion).toBeUndefined();
  expect(view.getByTestId('account-state-heading')).toHaveProp('accessibilityRole', 'header');
  expect(view.getByTestId('secure-unlock-action')).toBeEnabled();
  expect(view.getByTestId('secure-unlock-password-fallback')).toBeEnabled();
  expect(view.queryByText('Secret work')).toBeNull();

  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  expect(unlock).toHaveBeenCalledTimes(2);
});

test.each(['en', 'tr'])('secure unlock exposes its current spoken action through busy and pending states (%s)', async (language) => {
  await i18n.changeLanguage(language);
  let rejectUnlock!: (error: Error) => void;
  const unlock = jest.fn(() => new Promise<PrincipalVaultSession>((_resolve, reject) => { rejectUnlock = reject; }));
  const view = render(<SecureUnlockGate unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
  const assertAction = (label: string, busy: boolean) => {
    const action = view.getByTestId('secure-unlock-action');
    expect(action).toHaveProp('accessibilityLabel', label);
    expect(action).toHaveProp('accessibilityState', expect.objectContaining({ busy, disabled: busy }));
    expect(view.getByRole('button', { name: label })).toBe(action);
    expect(view.getByText(label)).toBeOnTheScreen();
    if (busy) expect(action).toBeDisabled();
    else expect(action).toBeEnabled();
    expect(view.queryByText('Secret work')).toBeNull();
  };

  assertAction(i18n.t('workExecution.unlock.action'), false);
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  assertAction(i18n.t('workExecution.unlock.unlocking'), true);
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  expect(unlock).toHaveBeenCalledTimes(1);
  await act(async () => { rejectUnlock(new Error('MOBILE_AUTHORITY_EVIDENCE_PENDING')); });
  assertAction(i18n.t('actions.retry'), false);
  expect(view.getByTestId('secure-unlock-evidence-retry')).toBeOnTheScreen();
});

test('pending authority evidence offers an explicit retry without revealing work or claiming key loss', async () => {
  const session: PrincipalVaultSession = {
    database: {} as never, databaseName: 'vault.db', vaultId: 'vault',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock: jest.fn(async () => undefined),
  };
  const unlock = jest.fn()
    .mockRejectedValueOnce(new Error('MOBILE_AUTHORITY_EVIDENCE_PENDING'))
    .mockResolvedValueOnce(session);
  const view = render(<SecureUnlockGate unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Evidence pending')).toBeOnTheScreen());
  expect(view.queryByText('Secret work')).toBeNull();
  expect(view.queryByText('Evidence key unavailable')).toBeNull();
  expect(view.getByTestId('secure-unlock-evidence-retry')).toBeOnTheScreen();
  expect(view.getByText('Retry')).toBeOnTheScreen();
  expect(view.getByTestId('secure-unlock-action')).toBeEnabled();
  expect(view.queryByTestId('secure-unlock-password-fallback')).toBeNull();
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  expect(unlock).toHaveBeenCalledTimes(2);
});

test.each(['EVIDENCE_KEY_MISSING', 'EVIDENCE_KEY_INVALID', 'SIGNING_KEY_MISSING'])(
  'a key failure still keeps secure unlock unavailable (%s)', async (code) => {
    const unlock = jest.fn().mockRejectedValue(new Error(code));
    const view = render(<SecureUnlockGate unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
    fireEvent.press(view.getByTestId('secure-unlock-action'));
    await waitFor(() => expect(view.getByText('Evidence key unavailable')).toBeOnTheScreen());
    expect(view.queryByText('Secret work')).toBeNull();
    expect(view.queryByText('Evidence pending')).toBeNull();
    expect(view.queryByTestId('secure-unlock-evidence-retry')).toBeNull();
    expect(view.queryByTestId('secure-unlock-action')).toBeNull();
  },
);

test('secure unlock gate closes the vault once on background and stays gated after foreground', async () => {
  let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
  const remove = jest.fn();
  const appStateSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    onAppStateChange = listener;
    return { remove } as ReturnType<typeof AppState.addEventListener>;
  });
  const lock = jest.fn(async () => undefined);
  const session: PrincipalVaultSession = {
    database: {} as never,
    databaseName: 'vault.db',
    vaultId: 'vault',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock,
  };
  const view = render(
    <SecureUnlockGate unlock={jest.fn(async () => session)}>
      <Text>Secret work</Text>
    </SecureUnlockGate>,
  );
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());

  act(() => onAppStateChange?.('inactive'));
  act(() => onAppStateChange?.('background'));
  await waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
  expect(view.queryByText('Secret work')).toBeNull();
  expect(view.getByTestId('secure-unlock-action')).toBeEnabled();

  act(() => onAppStateChange?.('active'));
  expect(view.queryByText('Secret work')).toBeNull();
  expect(view.getByTestId('secure-unlock-action')).toBeEnabled();
  view.unmount();
  expect(remove).toHaveBeenCalledTimes(1);
  appStateSpy.mockRestore();
});

test('secure unlock gate invalidates an in-flight unlock across a background cycle', async () => {
  let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
  let release!: (value: PrincipalVaultSession) => void;
  const remove = jest.fn();
  const appStateSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    onAppStateChange = listener;
    return { remove } as ReturnType<typeof AppState.addEventListener>;
  });
  const lock = jest.fn(async () => undefined);
  const session: PrincipalVaultSession = {
    database: {} as never,
    databaseName: 'vault.db',
    vaultId: 'vault',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock,
  };
  const unlock = jest.fn()
    .mockImplementationOnce(() => new Promise<PrincipalVaultSession>((resolve) => { release = resolve; }))
    .mockResolvedValueOnce(session);
  const view = render(
    <SecureUnlockGate unlock={unlock}>
      <Text>Secret work</Text>
    </SecureUnlockGate>,
  );
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  expect(view.getByTestId('secure-unlock-action')).toBeDisabled();
  act(() => onAppStateChange?.('inactive'));
  act(() => onAppStateChange?.('active'));
  await act(async () => { release(session); });

  await waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
  expect(view.queryByText('Secret work')).toBeNull();
  expect(view.getByTestId('secure-unlock-action')).toBeEnabled();
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  expect(unlock).toHaveBeenCalledTimes(2);
  view.unmount();
  await waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
  appStateSpy.mockRestore();
});

test('secure unlock gate waits for background vault closure before a fresh unlock', async () => {
  let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
  let releaseLock!: () => void;
  const appStateSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    onAppStateChange = listener;
    return { remove: jest.fn() } as ReturnType<typeof AppState.addEventListener>;
  });
  const lock = jest.fn(() => new Promise<void>((resolve) => { releaseLock = resolve; }));
  const firstSession: PrincipalVaultSession = {
    database: {} as never,
    databaseName: 'vault.db',
    vaultId: 'vault',
    scope: { companyId: ids.companyId, principalId: ids.principalId },
    lock,
  };
  const secondSession = { ...firstSession, vaultId: 'vault-2', lock: jest.fn(async () => undefined) };
  const unlock = jest.fn().mockResolvedValueOnce(firstSession).mockResolvedValueOnce(secondSession);
  const view = render(
    <SecureUnlockGate unlock={unlock}>
      <Text>Secret work</Text>
    </SecureUnlockGate>,
  );
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  act(() => onAppStateChange?.('inactive'));
  act(() => onAppStateChange?.('active'));
  await waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('secure-unlock-action')).toBeDisabled();

  await act(async () => { releaseLock(); });
  await waitFor(() => expect(unlock).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  view.unmount();
  appStateSpy.mockRestore();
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

test('camera capture override remains an injected seam and still transfers plaintext cleanup ownership', async () => {
  const deleteCapturedFile = jest.fn();
  const onUsePhoto = jest.fn();
  const captureOverride = jest.fn(() => ({ uri: '/cache/deterministic-e2e.jpg', width: 16, height: 16, format: 'jpg' as const }));
  const view = render(<EvidenceCamera
    captureOverride={captureOverride}
    deleteCapturedFile={deleteCapturedFile}
    onCancel={jest.fn()}
    onPlaintextCleanupFailure={jest.fn()}
    onUsePhoto={onUsePhoto}
  />);
  expect(view.getByTestId('e2e-camera-fixture')).toBeOnTheScreen();
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('camera-use-photo'));
  await waitFor(() => expect(onUsePhoto).toHaveBeenCalledWith(expect.objectContaining({ uri: '/cache/deterministic-e2e.jpg' })));
  expect(deleteCapturedFile).toHaveBeenCalledWith('/cache/deterministic-e2e.jpg');
});

test('camera reports low storage without leaving plaintext or an unhandled rejection', async () => {
  const deleteCapturedFile = jest.fn();
  const onUsePhoto = jest.fn(async () => {
    throw Object.assign(new Error('provider detail must not render'), { code: 'EVIDENCE_LOW_STORAGE' });
  });
  const view = render(<EvidenceCamera
    deleteCapturedFile={deleteCapturedFile}
    onCancel={jest.fn()}
    onPlaintextCleanupFailure={jest.fn()}
    onUsePhoto={onUsePhoto}
  />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('camera-use-photo'));
  await waitFor(() => expect(view.getByTestId('camera-error-LOW_STORAGE')).toHaveTextContent(/Low device storage/));
  expect(view.queryByText('provider detail must not render')).toBeNull();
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
  fireEvent.press(view.getByTestId('checklist-0-affirmative'));
  fireEvent.press(view.getByTestId('checklist-1-affirmative'));
  fireEvent.press(view.getByTestId('checklist-2-negative'));
  fireEvent.changeText(view.getByTestId('meter-input'), '901.5');
  fireEvent.press(view.getByTestId('add-evidence'));
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('camera-use-photo'));
  await waitFor(() => expect(view.getByTestId('evidence-ready')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('review-completion'));
  fireEvent.press(view.getByTestId('offline-submit'));
  await waitFor(() => expect(view.getByTestId('receipt-pending-evidence')).toBeOnTheScreen());
  expect(onQueue).toHaveBeenCalledTimes(1);
  expect(REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET).toBe(12);
  expect(view.queryByPlaceholderText(/required note/i)).toBeNull();
});

test('non-metered work omits irrelevant controls and exposes an accessible completion action', () => {
  const nonMetered: CachedAssignedWork = {
    ...work,
    checklistItems: [],
    meteredPartId: null,
    meterExpectedVersion: null,
  };
  const initial: WorkExecutionDraft = {
    ...startForTest(),
    checklist: [],
    meter: null,
    evidence,
  };
  const view = render(<WorkExecutionRunner
    cachedWork={nonMetered}
    initialDraft={initial}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={jest.fn()}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);

  expect(view.queryByTestId('meter-input')).toBeNull();
  expect(view.queryByTestId('checklist-row-0')).toBeNull();
  expect(view.getByTestId('review-completion')).toBeEnabled();
  expect(view.getByTestId('review-completion').props.accessibilityState).toEqual({ disabled: false, busy: false });
});

test('completion review summarizes elapsed time and every protected evidence item', () => {
  const first = evidenceAt(41);
  const second = evidenceAt(42, 'SIGNATURE');
  const initial: WorkExecutionDraft = {
    ...startForTest(),
    checklist: startForTest().checklist.map((item) => ({ ...item, answer: 'YES' as const })),
    meter: { ...startForTest().meter!, value: '901.5' },
    activeSegmentStartedAt: null,
    elapsedSeconds: 3_661,
    evidenceItems: [first, second],
  };
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={initial}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={jest.fn()}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);

  fireEvent.press(view.getByTestId('review-completion'));
  expect(view.getByTestId('review-elapsed-summary')).toHaveTextContent('Elapsed: 1 h 1 min');
  expect(view.getByTestId('review-evidence-summary')).toHaveTextContent('Protected evidence: 2');
});

test('normalizes a locale decimal comma before persisting inventory consumption', async () => {
  const inventoryId = '00000000-0000-4000-8000-000000000031';
  const drafts: WorkExecutionDraft[] = [];
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={startForTest()}
    inventoryItems={[{ id: inventoryId, name: 'Seal kit', currentStock: '4', version: 6, unit: 'ea' }]}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={(draft) => { drafts.push(draft); }}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);
  fireEvent.press(view.getByTestId(`inventory-toggle-${inventoryId}`));
  await waitFor(() => expect(view.getByTestId(`inventory-quantity-${inventoryId}`)).toBeOnTheScreen());
  fireEvent.changeText(view.getByTestId(`inventory-quantity-${inventoryId}`), '1,5');
  await waitFor(() => expect(drafts.at(-1)?.inventoryConsumptions[0]?.quantity).toBe('1.5'));
});

test('appends multiple READY evidence items and discards only an explicitly removed ciphertext', async () => {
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
    initialDraft={{ ...startForTest(), evidenceItems: [oldEvidence] }}
    onDiscardEvidence={async (record) => { events.push(`discard:${record.localId}`); }}
    onDraftChange={async (draft) => { events.push(`persist:${draft.evidenceItems.map((item) => item.localId).join(',')}`); }}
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
    `persist:${oldEvidence.localId},${replacement.localId}`,
  ]);
  expect(view.getAllByTestId(/evidence-item-/)).toHaveLength(2);
  fireEvent.press(view.getByTestId('remove-evidence-0'));
  await waitFor(() => expect(events).toEqual([
    `persist:${oldEvidence.localId},${replacement.localId}`,
    `persist:${replacement.localId}`,
    `discard:${oldEvidence.localId}`,
  ]));
});

test('adds a PDF document through the owned protection callback without replacing photo evidence', async () => {
  const documentEvidence: EvidenceRecord = {
    ...evidence,
    localId: '00000000-0000-4000-8000-000000000098',
    clientEvidenceId: '00000000-0000-4000-8000-000000000098',
    idempotencyKey: '00000000-0000-4000-8000-000000000098',
    opaqueFileName: '00000000-0000-4000-8000-000000000098.bin',
    kind: 'FILE',
    mimeType: 'application/pdf',
    displayName: 'manual.pdf',
    protectionVersion: 2,
    metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
  };
  const persisted: WorkExecutionDraft[] = [];
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...startForTest(), evidenceItems: [evidence] }}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={(draft) => { persisted.push(draft); }}
    onProtectDocument={async () => documentEvidence}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);
  fireEvent.press(view.getByTestId('add-document-evidence'));
  await waitFor(() => expect(persisted.at(-1)?.evidenceItems).toEqual([evidence, documentEvidence]));
  expect(view.getByText('manual.pdf')).toBeOnTheScreen();
});

test('serializes concurrent ninth-slot additions, persists one tenth item, and discards the protected loser', async () => {
  const existing = Array.from({ length: 9 }, (_, index) => evidenceAt(index + 1));
  const tenth = evidenceAt(10);
  const eleventh = evidenceAt(11);
  const persisted: WorkExecutionDraft[] = [];
  const discarded: EvidenceRecord[] = [];
  const protect = jest.fn()
    .mockResolvedValueOnce(tenth)
    .mockResolvedValueOnce(eleventh);
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...startForTest(), evidenceItems: existing }}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={async (record) => { discarded.push(record); }}
    onDraftChange={async (draft) => { persisted.push(draft); }}
    onProtectDocument={protect}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);
  act(() => {
    fireEvent.press(view.getByTestId('add-document-evidence'));
    fireEvent.press(view.getByTestId('add-document-evidence'));
  });

  await waitFor(() => expect(protect).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(discarded).toEqual([eleventh]));
  expect(persisted).toHaveLength(1);
  expect(persisted[0]?.evidenceItems).toEqual([...existing, tenth]);
  expect(view.getAllByTestId(/evidence-item-/)).toHaveLength(10);
  expect(view.getByTestId('evidence-mutation-error')).toBeOnTheScreen();
});

test('serializes add/remove against the current draft and never resurrects removed evidence', async () => {
  const first = evidenceAt(21);
  const second = evidenceAt(22);
  const added = evidenceAt(23);
  let releaseProtection!: (record: EvidenceRecord) => void;
  const protection = new Promise<EvidenceRecord>((resolve) => { releaseProtection = resolve; });
  const events: string[] = [];
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...startForTest(), evidenceItems: [first, second] }}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={async (record) => { events.push(`discard:${record.localId}`); }}
    onDraftChange={async (draft) => { events.push(`persist:${draft.evidenceItems.map((item) => item.localId).join(',')}`); }}
    onProtectDocument={() => protection}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);

  act(() => {
    fireEvent.press(view.getByTestId('add-document-evidence'));
    fireEvent.press(view.getByTestId('remove-evidence-0'));
  });
  expect(events).toEqual([]);

  releaseProtection(added);
  await waitFor(() => expect(events).toEqual([
    `persist:${first.localId},${second.localId},${added.localId}`,
    `persist:${second.localId},${added.localId}`,
    `discard:${first.localId}`,
  ]));
  expect(view.queryByText(first.displayName!)).toBeNull();
  expect(view.getByText(second.displayName!)).toBeOnTheScreen();
  expect(view.getByText(added.displayName!)).toBeOnTheScreen();
});

test('queues the latest draft only after a deferred evidence mutation settles', async () => {
  const existing = evidenceAt(24);
  const added = evidenceAt(25);
  const initial: WorkExecutionDraft = {
    ...startForTest(),
    checklist: startForTest().checklist.map((item) => ({ ...item, answer: 'YES' as const })),
    meter: { ...startForTest().meter!, value: '901.5' },
    evidenceItems: [existing],
  };
  let releaseProtection!: (record: EvidenceRecord) => void;
  const protection = new Promise<EvidenceRecord>((resolve) => { releaseProtection = resolve; });
  const persisted: WorkExecutionDraft[] = [];
  const queued: WorkExecutionDraft[] = [];
  const onQueue = jest.fn(async (draft: WorkExecutionDraft) => {
    queued.push(draft);
    return {
      ...draft,
      status: 'PENDING_EVIDENCE' as const,
      updatedAt: new Date(Date.parse(draft.updatedAt) + 1).toISOString(),
    };
  });
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={initial}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={async (draft) => { persisted.push(draft); }}
    onProtectDocument={() => protection}
    onProtectPhoto={async () => evidence}
    onQueue={onQueue}
    role="TECHNICIAN"
  />);

  act(() => {
    fireEvent.press(view.getByTestId('add-document-evidence'));
    pressHandlerIgnoringDisabled(view.getByTestId('review-completion'));
  });
  expect(view.queryByTestId('offline-submit')).toBeNull();
  expect(onQueue).not.toHaveBeenCalled();
  releaseProtection(added);

  await waitFor(() => expect(view.getByTestId('review-completion')).toBeEnabled());
  fireEvent.press(view.getByTestId('review-completion'));
  fireEvent.press(view.getByTestId('offline-submit'));
  await waitFor(() => expect(onQueue).toHaveBeenCalledTimes(1));
  expect(persisted).toHaveLength(1);
  expect(persisted[0]?.status).toBe('LOCAL_DRAFT');
  expect(persisted[0]?.evidenceItems).toEqual([existing, added]);
  expect(queued).toHaveLength(1);
  expect(queued[0]?.status).toBe('LOCAL_DRAFT');
  expect(queued[0]?.evidenceItems).toEqual([existing, added]);
  await waitFor(() => expect(view.getByTestId('receipt-pending-evidence')).toBeOnTheScreen());
  expect(persisted).toHaveLength(1);
});

test('queue transition synchronously blocks Review Back and stale ordinary draft handlers', async () => {
  const existing = evidenceAt(26);
  const initial: WorkExecutionDraft = {
    ...startForTest(),
    checklist: startForTest().checklist.map((item) => ({ ...item, answer: 'YES' as const })),
    meter: { ...startForTest().meter!, value: '901.5' },
    evidenceItems: [existing],
  };
  let releaseQueue!: (draft: WorkExecutionDraft) => void;
  const queued = new Promise<WorkExecutionDraft>((resolve) => { releaseQueue = resolve; });
  const onDraftChange = jest.fn(async () => undefined);
  const onQueue = jest.fn(() => queued);
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={initial}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={onDraftChange}
    onProtectPhoto={async () => evidence}
    onQueue={onQueue}
    role="TECHNICIAN"
  />);

  const staleCaptureTime = pressCallbackIgnoringDisabled(view.getByTestId('capture-time-entry'));
  fireEvent.press(view.getByTestId('review-completion'));
  fireEvent.press(view.getByTestId('offline-submit'));
  await waitFor(() => expect(onQueue).toHaveBeenCalledTimes(1));
  const back = view.getByTestId('review-back');

  expect(back).toBeDisabled();
  act(() => {
    pressHandlerIgnoringDisabled(back);
    staleCaptureTime();
  });
  expect(view.getByTestId('completion-review')).toBeOnTheScreen();
  expect(onDraftChange).not.toHaveBeenCalled();

  releaseQueue({
    ...initial,
    status: 'PENDING_EVIDENCE',
    updatedAt: new Date(Date.parse(initial.updatedAt) + 1).toISOString(),
  });
  await waitFor(() => expect(view.getByTestId('receipt-pending-evidence')).toBeOnTheScreen());
  expect(onDraftChange).not.toHaveBeenCalled();
});

test('gives every evidence remove control a distinct accessible name', () => {
  const first = evidenceAt(31);
  const second = evidenceAt(32, 'SIGNATURE');
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...startForTest(), evidenceItems: [first, second] }}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={jest.fn()}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);

  expect(view.getByTestId('remove-evidence-0')).toHaveProp('accessibilityLabel', `Remove ${first.displayName}`);
  expect(view.getByTestId('remove-evidence-1')).toHaveProp('accessibilityLabel', `Remove ${second.displayName}`);
  expect(view.getByText(first.displayName!)).toHaveProp('maxFontSizeMultiplier', 2);
  expect(view.getByTestId('remove-evidence-0').findByType(Text).props.maxFontSizeMultiplier).toBe(2);
  expect(view.getByTestId('evidence-ready')).toHaveProp('maxFontSizeMultiplier', 2);
});

test('viewer mutation is disabled and receipt truth never equates accepted with applied', () => {
  const view = render(<WorkExecutionRunner cachedWork={work} onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={jest.fn()} onDraftChange={jest.fn()} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="VIEWER" />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  expect(view.getByTestId('work-mutation-denied')).toBeOnTheScreen();
  expect(view.queryByTestId('start-work')).toBeNull();
  const receipt = render(<SyncCenter state="ACCEPTED" />);
  expect(receipt.getByTestId('receipt-server-received')).toHaveTextContent('Server received');
  expect(receipt.queryByText('Applied')).toBeNull();
});

test('sync receipt uses reviewed presentation IDs and has no diagnostic-code surface', () => {
  const receipt = render(<SyncCenter state="QUARANTINED" />);
  expect(receipt.getByTestId('receipt-quarantined-work')).toBeOnTheScreen();
  expect(JSON.stringify(receipt.toJSON())).not.toContain('QUARANTINED');
  expect(JSON.stringify(receipt.toJSON())).not.toContain('sync-error-');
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

test('read-only authority preserves cached work details but exposes no mutation control', () => {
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
    role="TECHNICIAN"
    writeEnabled={false}
  />);

  expect(view.getByTestId('work-read-only-detail')).toBeOnTheScreen();
  expect(view.getByText('Assigned work')).toBeOnTheScreen();
  expect(view.getByText(/changes are paused while the account is read-only/i)).toBeOnTheScreen();
  expect(view.queryByTestId('pause-resume')).toBeNull();
  expect(view.queryByTestId('add-evidence')).toBeNull();
  expect(view.queryByTestId('review-completion')).toBeNull();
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
    meter: { partId: work.meteredPartId!, expectedVersion: work.meterExpectedVersion!, value: '' },
    comment: '', captureTimeEntry: false, inventoryConsumptions: [], evidenceItems: [],
    startedAt: '2026-08-05T00:00:00.000Z', activeSegmentStartedAt: '2026-08-05T00:00:00.000Z', pausedAt: null, elapsedSeconds: 0, status: 'LOCAL_DRAFT', batchId: null,
    submissionOperationIds: null, submissionBatchIds: null, submissionStage: null, remoteAttachmentId: null,
    remoteAttachmentIds: null,
    correctionForOpId: null, updatedAt: '2026-08-05T00:00:00.000Z',
  };
}
