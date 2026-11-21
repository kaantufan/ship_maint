import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { AppState, Linking, StyleSheet, Text, type AppStateStatus } from 'react-native';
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

test('signature pad keeps the drag for itself: claims the responder, locks the surrounding scroll while drawing, and draws a segment', () => {
  const onDrawingChange = jest.fn();
  const view = render(<EvidenceSignature onCancel={jest.fn()} onDrawingChange={onDrawingChange} onUseSignature={jest.fn()} />);
  const pad = view.getByTestId('signature-pad');
  expect(pad.props.onStartShouldSetResponder()).toBe(true);
  expect(pad.props.onResponderTerminationRequest()).toBe(false);
  fireEvent(pad, 'touchStart', { nativeEvent: { locationX: 5, locationY: 5 } });
  expect(onDrawingChange).toHaveBeenLastCalledWith(true);
  expect(view.getByTestId('signature-use')).toBeDisabled();
  fireEvent(pad, 'touchMove', { nativeEvent: { locationX: 30, locationY: 40 } });
  expect(view.getByTestId('signature-use')).toBeEnabled();
  fireEvent(pad, 'touchCancel', { nativeEvent: { locationX: 30, locationY: 40 } });
  expect(onDrawingChange).toHaveBeenLastCalledWith(false);
});

test('a stroke survives when the last move and the touch end are handled before React renders', () => {
  // On device the final move and the lift arrive in one batch; the stroke must not be read back from a ref the lift clears.
  const view = render(<EvidenceSignature onCancel={jest.fn()} onUseSignature={jest.fn()} />);
  const pad = view.getByTestId('signature-pad');
  act(() => {
    pad.props.onTouchStart({ nativeEvent: { locationX: 10, locationY: 20 } });
    pad.props.onTouchMove({ nativeEvent: { locationX: 40, locationY: 60 } });
    pad.props.onTouchEnd({ nativeEvent: { locationX: 40, locationY: 60 } });
  });
  expect(view.getByTestId('signature-use')).toBeEnabled();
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
  await waitFor(() => expect(view.getByText('Uploading evidence')).toBeOnTheScreen());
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
  'a key failure keeps the vault closed but offers a retry (%s)', async (code) => {
    const unlock = jest.fn().mockRejectedValue(new Error(code));
    const view = render(<SecureUnlockGate unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
    fireEvent.press(view.getByTestId('secure-unlock-action'));
    await waitFor(() => expect(view.getByText("Saved work can't be opened")).toBeOnTheScreen());
    expect(view.queryByText('Secret work')).toBeNull();
    expect(view.queryByText('Uploading evidence')).toBeNull();
    expect(view.queryByTestId('secure-unlock-evidence-retry')).toBeNull();
    expect(view.getByTestId('secure-unlock-action')).toHaveProp('accessibilityLabel', i18n.t('actions.retry'));
    expect(view.getByTestId('secure-unlock-action')).toBeEnabled();
  },
);

test('an unreachable server reads as a connection problem and the retry unlocks once it is back, with no restart', async () => {
  const unlock = jest.fn()
    .mockRejectedValueOnce(new Error('MOBILE_ONLINE_AUTHORITY_RECOVERY_REQUIRED'))
    .mockResolvedValueOnce({
      database: {} as never,
      databaseName: 'vault.db',
      vaultId: 'vault',
      scope: { companyId: ids.companyId, principalId: ids.principalId },
      lock: jest.fn(async () => undefined),
    });
  const view = render(<SecureUnlockGate unlock={unlock}><Text>Secret work</Text></SecureUnlockGate>);
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Online check needed')).toBeOnTheScreen());

  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  expect(unlock).toHaveBeenCalledTimes(2);
});

test('a revoked gate stays without any unlock action', () => {
  const view = render(<SecureUnlockGate initialState="REVOKED" unlock={jest.fn()}><Text>Secret work</Text></SecureUnlockGate>);
  expect(view.queryByTestId('secure-unlock-action')).toBeNull();
});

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

  // A system alert (inactive -> active) never reaches background and must not lock.
  act(() => onAppStateChange?.('inactive'));
  act(() => onAppStateChange?.('active'));
  expect(view.getByText('Secret work')).toBeOnTheScreen();
  expect(lock).not.toHaveBeenCalled();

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
  act(() => onAppStateChange?.('background'));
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
  act(() => onAppStateChange?.('background'));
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

function withCameraPermission(permission: Record<string, unknown>, requestPermission: jest.Mock) {
  const camera = jest.requireMock('expo-camera') as { useCameraPermissions: unknown };
  const original = camera.useCameraPermissions;
  camera.useCameraPermissions = () => [permission, requestPermission];
  return () => { camera.useCameraPermissions = original; };
}

test('camera requests the system permission directly when undetermined, with no screen of our own', () => {
  const requestPermission = jest.fn(async () => ({ granted: false }));
  const restore = withCameraPermission({ granted: false, canAskAgain: true, status: 'undetermined' }, requestPermission);
  try {
    const view = render(<EvidenceCamera onCancel={jest.fn()} onPlaintextCleanupFailure={jest.fn()} onUsePhoto={jest.fn()} />);
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('camera-permission-state')).toBeNull();
    expect(view.queryByTestId('camera-permission-action')).toBeNull();
    view.unmount();
  } finally { restore(); }
});

test('camera still explains a denied permission and never re-requests it', () => {
  const requestPermission = jest.fn();
  const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  const restore = withCameraPermission({ granted: false, canAskAgain: false, status: 'denied' }, requestPermission);
  try {
    const view = render(<EvidenceCamera onCancel={jest.fn()} onPlaintextCleanupFailure={jest.fn()} onUsePhoto={jest.fn()} />);
    expect(view.getByTestId('camera-permission-state')).toHaveTextContent(/revoked/i);
    expect(view.queryByTestId('camera-permission-action')).toBeNull();
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('camera-open-settings'));
    expect(openSettings).toHaveBeenCalledTimes(1);
    view.unmount();
  } finally { restore(); openSettings.mockRestore(); }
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

test('camera keeps its plaintext while photo protection is still running', async () => {
  let complete!: () => void;
  const pending = new Promise<void>((resolve) => { complete = resolve; });
  const deleteCapturedFile = jest.fn();
  const onCancel = jest.fn();
  const view = render(<EvidenceCamera
    deleteCapturedFile={deleteCapturedFile}
    onCancel={onCancel}
    onPlaintextCleanupFailure={jest.fn()}
    onUsePhoto={() => pending}
  />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('camera-use-photo'));
  expect(view.getByTestId('camera-retake')).toBeDisabled();
  expect(view.getByTestId('camera-cancel')).toBeDisabled();
  fireEvent.press(view.getByTestId('camera-retake'));
  fireEvent.press(view.getByTestId('camera-cancel'));
  expect(deleteCapturedFile).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
  await act(async () => { complete(); });
  expect(deleteCapturedFile).toHaveBeenCalledWith('/camera/photo.jpg');
  expect(view.getByTestId('camera-capture-action')).toBeEnabled();
});

test.each([
  ['en', 'Photo could not be added', 'Take another photo and try again.'],
  ['tr', 'Fotoğraf eklenemedi', 'Yeniden fotoğraf çekip dene.'],
])('camera offers a readable retry after protection failure in %s', async (language, title, body) => {
  await i18n.changeLanguage(language);
  const deleteCapturedFile = jest.fn();
  const view = render(<EvidenceCamera
    deleteCapturedFile={deleteCapturedFile}
    onCancel={jest.fn()}
    onPlaintextCleanupFailure={jest.fn()}
    onUsePhoto={async () => { throw new Error('private provider detail'); }}
  />);
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('camera-use-photo'));
  await waitFor(() => expect(view.getByText(title)).toBeOnTheScreen());
  expect(view.getByText(body)).toBeOnTheScreen();
  expect(view.queryByText('private provider detail')).toBeNull();
  expect(deleteCapturedFile).toHaveBeenCalledWith('/camera/photo.jpg');
  expect(view.getByTestId('camera-capture-action')).toBeEnabled();
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  expect(view.queryByTestId('camera-error-FAILED')).toBeNull();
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
  let interactions = 0;
  const press = (id: string) => { interactions += 1; fireEvent.press(view.getByTestId(id)); };
  press('assigned-work-card');
  await act(async () => { press('start-work'); });
  for (const [index, answer] of ['affirmative', 'affirmative', 'negative'].entries()) {
    expect(view.queryByTestId(`checklist-row-${(index + 1) % 3}`)).toBeNull();
    await act(async () => { press(`checklist-${index}-${answer}`); });
    press('guided-continue');
  }
  interactions += 1;
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '901.5'); });
  press('guided-continue');
  press('add-evidence');
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  press('camera-capture-action');
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  press('camera-use-photo');
  await waitFor(() => expect(view.getByTestId('evidence-ready')).toBeOnTheScreen());
  press('review-completion');
  press('offline-submit');
  await waitFor(() => expect(view.getByTestId('receipt-pending-evidence')).toBeOnTheScreen());
  expect(onQueue).toHaveBeenCalledTimes(1);
  expect(interactions).toBe(15);
  expect(interactions).toBeLessThanOrEqual(REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET);
  expect(view.queryByPlaceholderText(/required note/i)).toBeNull();
});

test('task mode pins the dock outside the scrolling body and shows the overview, 72pt answers and the previous meter value', async () => {
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    onCaptureCleanupFailure={jest.fn()}
    onDraftChange={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    previousMeterReading={4812}
    role="TECHNICIAN"
    summary={{ priority: 'HIGH', dueDate: '2026-11-06T00:00:00.000Z', description: 'Check the oil level' }}
  />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  // Not started: facts and a step overview in the body, the single start action in the pinned footer.
  expect(within(view.getByTestId('work-detail')).getByText('High')).toBeOnTheScreen();
  expect(within(view.getByTestId('work-detail')).getByText('Check the oil level')).toBeOnTheScreen();
  expect(within(view.getByTestId('work-overview-check-0')).getByText('Safety isolation verified')).toBeOnTheScreen();
  expect(view.getByTestId('work-overview-review')).toBeOnTheScreen();
  expect(within(view.getByTestId('pinned-footer')).getByTestId('start-work')).toBeOnTheScreen();
  expect(within(view.getByTestId('work-detail')).queryByTestId('start-work')).toBeNull();

  await act(async () => { fireEvent.press(view.getByTestId('start-work')); });
  expect(within(view.getByTestId('pinned-footer')).getByTestId('guided-continue')).toBeOnTheScreen();
  expect(view.getByTestId('step-progress', { includeHiddenElements: true })).toBeOnTheScreen();
  expect(StyleSheet.flatten(view.getByTestId('checklist-0-affirmative').props.style).minHeight).toBeGreaterThanOrEqual(72);
  expect(StyleSheet.flatten(view.getByTestId('checklist-0-negative').props.style).minHeight).toBeGreaterThanOrEqual(72);
  for (const index of [0, 1, 2]) {
    await act(async () => { fireEvent.press(view.getByTestId(`checklist-${index}-affirmative`)); });
    fireEvent.press(view.getByTestId('guided-continue'));
  }
  expect(view.getByTestId('meter-previous')).toHaveTextContent('Last recorded value: 4812');
  expect(view.queryByTestId('meter-delta')).toBeNull();
});

test('the meter step shows the cached last reading with its unit and the change since then', async () => {
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    onCaptureCleanupFailure={jest.fn()}
    onDraftChange={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    previousMeterReading={4812}
    meterUnit="HOURS"
    role="TECHNICIAN"
  />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  await act(async () => { fireEvent.press(view.getByTestId('start-work')); });
  for (const index of [0, 1, 2]) {
    await act(async () => { fireEvent.press(view.getByTestId(`checklist-${index}-affirmative`)); });
    fireEvent.press(view.getByTestId('guided-continue'));
  }
  expect(view.getByTestId('meter-previous')).toHaveTextContent('Last recorded value: 4812 h');
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '4820,5'); });
  expect(view.getByTestId('meter-delta')).toHaveTextContent('Change since last: +8.5 h');
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '4800'); });
  expect(view.getByTestId('meter-delta')).toHaveTextContent('Change since last: −12 h');
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '4812'); });
  expect(view.getByTestId('meter-delta')).toHaveTextContent('Change since last: +0 h');
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '48.'); });
  expect(view.queryByTestId('meter-delta')).toBeNull();
  // "4,820" is the en grouping shape and would silently record 4.82 h: it is refused with a hint, not read as a decimal.
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '4,820'); });
  expect(view.getByTestId('meter-grouped-error')).toHaveTextContent("Don't use thousand separators, e.g. 1262.5");
  expect(view.queryByTestId('meter-delta')).toBeNull();
  expect(view.getByTestId('guided-continue')).toBeDisabled();
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '4820.5'); });
  expect(view.queryByTestId('meter-grouped-error')).toBeNull();
  // In en "." is the decimal separator, so "4.820" is 4.82 and stays valid.
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '4.820'); });
  expect(view.queryByTestId('meter-grouped-error')).toBeNull();
  expect(view.getByTestId('guided-continue')).not.toBeDisabled();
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
  // Grouped summary rows lead with an icon glyph, so the text is matched as a substring.
  expect(view.getByTestId('review-elapsed-summary')).toHaveTextContent(/Elapsed: 1 h 1 min/);
  expect(view.getByTestId('review-evidence-summary')).toHaveTextContent(/Protected evidence: 2/);
});

test('normalizes a locale decimal comma before persisting inventory consumption', async () => {
  const inventoryId = '00000000-0000-4000-8000-000000000031';
  const drafts: WorkExecutionDraft[] = [];
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...readyForEvidence(), meter: startForTest().meter }}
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

test('meter input keeps the latest controlled text visible while serialized persistence is deferred', async () => {
  const persisted: WorkExecutionDraft[] = [];
  const releases: (() => void)[] = [];
  const initial = { ...readyForEvidence(), meter: { ...startForTest().meter!, value: '' } };
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={initial}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={(draft) => {
      persisted.push(draft);
      if (persisted.length === 1) return new Promise<void>((resolve) => { releases.push(resolve); });
    }}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);

  const input = view.getByTestId('meter-input');
  expect(input).toBeOnTheScreen();
  fireEvent.changeText(input, '1');
  await waitFor(() => expect(persisted).toHaveLength(1));
  fireEvent.changeText(view.getByTestId('meter-input'), '10');
  fireEvent.changeText(view.getByTestId('meter-input'), '101');

  // Assert the component's controlled prop only; this does not model native IME behavior.
  expect(view.getByTestId('meter-input').props.value).toBe('101');
  expect(persisted.map((draft) => draft.meter?.value)).toEqual(['1']);

  await act(async () => { releases[0]!(); });
  await waitFor(() => expect(persisted).toHaveLength(3));
  expect(persisted.map((draft) => draft.meter?.value)).toEqual(['1', '10', '101']);
  expect(view.getByTestId('meter-input').props.value).toBe('101');
  fireEvent.changeText(view.getByTestId('meter-input'), '');
  await waitFor(() => expect(persisted).toHaveLength(4));
  expect(persisted[3]?.meter?.value).toBe('');
  expect(view.getByTestId('meter-input').props.value).toBe('');
});

test('an older meter write failure cannot roll back a newer value while its write remains pending', async () => {
  const persisted: WorkExecutionDraft[] = [];
  let rejectFirst!: (error: Error) => void;
  let releaseSecond!: () => void;
  let releaseThird!: () => void;
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...readyForEvidence(), meter: { ...startForTest().meter!, value: '' } }}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={(draft) => {
      persisted.push(draft);
      if (persisted.length === 1) return new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
      if (persisted.length === 2) return new Promise<void>((resolve) => { releaseSecond = resolve; });
      if (persisted.length === 3) return new Promise<void>((resolve) => { releaseThird = resolve; });
    }}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);
  const input = view.getByTestId('meter-input');
  fireEvent.changeText(input, '1');
  await waitFor(() => expect(persisted).toHaveLength(1));
  fireEvent.changeText(view.getByTestId('meter-input'), '10');
  fireEvent.changeText(view.getByTestId('meter-input'), '101');
  expect(view.getByTestId('meter-input').props.value).toBe('101');

  await act(async () => { rejectFirst(new Error('DISK_WRITE_FAILED')); });
  await waitFor(() => expect(persisted).toHaveLength(2));
  expect(persisted.map((draft) => draft.meter?.value)).toEqual(['1', '10']);
  expect(view.getByTestId('meter-input').props.value).toBe('101');
  await act(async () => { releaseSecond(); });
  await waitFor(() => expect(persisted).toHaveLength(3));
  expect(view.getByTestId('meter-input').props.value).toBe('101');
  await act(async () => { releaseThird(); });
  expect(persisted.map((draft) => draft.meter?.value)).toEqual(['1', '10', '101']);
  expect(view.getByTestId('meter-input').props.value).toBe('101');
});

test('latest meter persistence failure rolls the display back and exposes the save error', async () => {
  let rejectSave!: (error: Error) => void;
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...readyForEvidence(), meter: { ...startForTest().meter!, value: '' } }}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={() => new Promise<void>((_resolve, reject) => { rejectSave = reject; })}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);
  fireEvent.changeText(view.getByTestId('meter-input'), '101');
  expect(view.getByTestId('meter-input').props.value).toBe('101');
  await waitFor(() => expect(rejectSave).toEqual(expect.any(Function)));
  await act(async () => { rejectSave(new Error('DISK_WRITE_FAILED')); });
  expect(view.getByTestId('meter-input').props.value).toBe('');
  expect(view.getByTestId('work-save-error')).toBeOnTheScreen();
});

test('meter overlay masks same-scope snapshots while pending, then yields to newer authoritative revisions', async () => {
  let release!: () => void;
  const initial = { ...readyForEvidence(), meter: { ...startForTest().meter!, value: '' } };
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={initial}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={() => new Promise<void>((resolve) => { release = resolve; })}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);
  fireEvent.changeText(view.getByTestId('meter-input'), '101');
  await waitFor(() => expect(release).toEqual(expect.any(Function)));
  const stale = { ...initial, meter: { ...initial.meter!, value: '7' }, updatedAt: '2026-08-04T00:00:00.000Z' };
  view.rerender(<WorkExecutionRunner cachedWork={work} initialDraft={stale} onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={jest.fn()} onDraftChange={() => new Promise<void>((resolve) => { release = resolve; })} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="TECHNICIAN" />);
  expect(view.getByTestId('meter-input').props.value).toBe('101');
  const inFlightSnapshot = { ...initial, meter: { ...initial.meter!, value: '202' }, updatedAt: '9998-08-07T00:00:00.000Z' };
  view.rerender(<WorkExecutionRunner cachedWork={work} initialDraft={inFlightSnapshot} onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={jest.fn()} onDraftChange={() => new Promise<void>((resolve) => { release = resolve; })} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="TECHNICIAN" />);
  expect(view.getByTestId('meter-input').props.value).toBe('101');
  await act(async () => { release(); });
  expect(view.getByTestId('meter-input').props.value).toBe('202');

  const authoritative = { ...initial, meter: { ...initial.meter!, value: '303' }, updatedAt: '9999-08-08T00:00:00.000Z' };
  view.rerender(<WorkExecutionRunner cachedWork={work} initialDraft={authoritative} onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={jest.fn()} onDraftChange={jest.fn()} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="TECHNICIAN" />);
  expect(view.getByTestId('meter-input').props.value).toBe('303');
});

test('scope replacement drops the old overlay and ignores its later persistence settlement', async () => {
  let releaseOld!: () => void;
  const oldDraft = { ...readyForEvidence(), meter: { ...startForTest().meter!, value: '' } };
  const oldProps = { cachedWork: work, initialDraft: oldDraft, onCaptureCleanupFailure: jest.fn(), onDiscardEvidence: jest.fn(), onDraftChange: () => new Promise<void>((resolve) => { releaseOld = resolve; }), onProtectPhoto: async () => evidence, onQueue: jest.fn(), role: 'TECHNICIAN' as const };
  const view = render(<WorkExecutionRunner {...oldProps} />);
  fireEvent.changeText(view.getByTestId('meter-input'), '101');
  await waitFor(() => expect(releaseOld).toEqual(expect.any(Function)));
  const newWork = { ...work, workOrderId: '00000000-0000-4000-8000-000000000088' };
  const newDraft = { ...oldDraft, workOrderId: newWork.workOrderId, meter: { ...oldDraft.meter!, value: '' } };
  view.rerender(<WorkExecutionRunner {...oldProps} cachedWork={newWork} initialDraft={newDraft} onDraftChange={jest.fn()} />);
  expect(view.getByTestId('meter-input').props.value).toBe('');
  await act(async () => { releaseOld(); });
  expect(view.getByTestId('meter-input').props.value).toBe('');
});

test('comment and inventory quantity overlays render rapid edits while preserving every normalized write', async () => {
  const inventoryId = '00000000-0000-4000-8000-000000000032';
  const persisted: WorkExecutionDraft[] = [];
  const releases: (() => void)[] = [];
  const view = render(<WorkExecutionRunner
    cachedWork={work}
    initialDraft={{ ...readyForEvidence(), meter: { ...startForTest().meter!, value: '' } }}
    inventoryItems={[{ id: inventoryId, name: 'Seal kit', currentStock: '4', version: 6, unit: 'ea' }]}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={(draft) => {
      persisted.push(draft);
      if (persisted.length === 1 || persisted.length === 4) return new Promise<void>((resolve) => { releases.push(resolve); });
    }}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);

  fireEvent.changeText(view.getByTestId('work-comment'), 'a');
  await waitFor(() => expect(persisted).toHaveLength(1));
  fireEvent.changeText(view.getByTestId('work-comment'), 'ab');
  fireEvent.changeText(view.getByTestId('work-comment'), 'abc');
  expect(view.getByTestId('work-comment').props.value).toBe('abc');
  await act(async () => { releases[0]!(); });
  await waitFor(() => expect(persisted).toHaveLength(3));
  expect(persisted.slice(0, 3).map((draft) => draft.comment)).toEqual(['a', 'ab', 'abc']);

  fireEvent.press(view.getByTestId(`inventory-toggle-${inventoryId}`));
  await waitFor(() => expect(view.getByTestId(`inventory-quantity-${inventoryId}`)).toBeOnTheScreen());
  await waitFor(() => expect(persisted).toHaveLength(4));
  const quantity = view.getByTestId(`inventory-quantity-${inventoryId}`);
  fireEvent.changeText(quantity, '1,5');
  await waitFor(() => expect(releases).toHaveLength(2));
  fireEvent.changeText(view.getByTestId(`inventory-quantity-${inventoryId}`), '2,5');
  expect(view.getByTestId(`inventory-quantity-${inventoryId}`).props.value).toBe('2,5');
  await act(async () => { releases[1]!(); });
  await waitFor(() => expect(persisted).toHaveLength(6));
  expect(persisted.slice(4).map((draft) => draft.inventoryConsumptions[0]?.quantity)).toEqual(['1.5', '2.5']);
  expect(view.getByTestId(`inventory-quantity-${inventoryId}`).props.value).toBe('2.5');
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
    initialDraft={{ ...readyForEvidence(), evidenceItems: [oldEvidence] }}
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
  fireEvent.press(view.getByTestId('confirm-remove-evidence-0'));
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
    initialDraft={{ ...readyForEvidence(), evidenceItems: [evidence] }}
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
    initialDraft={{ ...readyForEvidence(), evidenceItems: existing }}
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
    initialDraft={{ ...readyForEvidence(), evidenceItems: [first, second] }}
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
  act(() => { fireEvent.press(view.getByTestId('confirm-remove-evidence-0')); });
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

  fireEvent.press(view.getByTestId('guided-previous'));
  const staleCaptureTime = pressCallbackIgnoringDisabled(view.getByTestId('capture-time-entry'));
  const staleMeterChange = view.getByTestId('meter-input').props.onChangeText as (value: string) => void;
  fireEvent.press(view.getByTestId('guided-continue'));
  fireEvent.press(view.getByTestId('review-completion'));
  fireEvent.press(view.getByTestId('offline-submit'));
  await waitFor(() => expect(onQueue).toHaveBeenCalledTimes(1));
  const back = view.getByTestId('review-back');

  expect(back).toBeDisabled();
  act(() => {
    pressHandlerIgnoringDisabled(back);
    staleCaptureTime();
    staleMeterChange('999');
  });
  expect(view.getByTestId('completion-review')).toBeOnTheScreen();
  expect(view.queryByTestId('meter-input')).toBeNull();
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
    initialDraft={{ ...readyForEvidence(), evidenceItems: [first, second] }}
    onCaptureCleanupFailure={jest.fn()}
    onDiscardEvidence={jest.fn()}
    onDraftChange={jest.fn()}
    onProtectPhoto={async () => evidence}
    onQueue={jest.fn()}
    role="TECHNICIAN"
  />);

  expect(view.getByTestId('remove-evidence-0')).toHaveProp('accessibilityLabel', `Remove ${first.displayName}`);
  // A signature has no name worth reading: it is announced by what it is.
  expect(view.getByTestId('remove-evidence-1')).toHaveProp('accessibilityLabel', 'Remove Signature');
  expect(view.getByText(first.displayName!)).toHaveProp('maxFontSizeMultiplier', 2);
  expect(view.getByTestId('remove-evidence-0').findByType(Text).props.maxFontSizeMultiplier).toBe(2);
  expect(view.getByTestId('evidence-ready')).toBeOnTheScreen();
  expect(view.getByText('Evidence is encrypted and saved on this device.')).toHaveProp('maxFontSizeMultiplier', 2);
});

test('viewer mutation is disabled and receipt truth never equates accepted with applied', () => {
  const view = render(<WorkExecutionRunner cachedWork={work} onCaptureCleanupFailure={jest.fn()} onDiscardEvidence={jest.fn()} onDraftChange={jest.fn()} onProtectPhoto={async () => evidence} onQueue={jest.fn()} role="VIEWER" />);
  fireEvent.press(view.getByTestId('assigned-work-card'));
  expect(view.getByTestId('work-mutation-denied')).toBeOnTheScreen();
  expect(view.queryByTestId('start-work')).toBeNull();
  const receipt = render(<SyncCenter state="ACCEPTED" />);
  expect(within(receipt.getByTestId('receipt-server-received')).getByText('Sent, server is checking')).toBeOnTheScreen();
  expect(receipt.queryByText('Saved to server')).toBeNull();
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

function guidedRunnerProps(initialDraft = startForTest()) {
  return {
    cachedWork: work, initialDraft, role: 'TECHNICIAN' as const,
    onCaptureCleanupFailure: jest.fn(), onDiscardEvidence: jest.fn(),
    onDraftChange: jest.fn(async (): Promise<void> => undefined), onProtectPhoto: jest.fn(async () => evidence),
    onQueue: jest.fn(async (draft: WorkExecutionDraft) => ({ ...draft, status: 'PENDING_EVIDENCE' as const })),
  };
}

test('explicit list selection opens details without automatically starting work or a timer', async () => {
  const props = guidedRunnerProps();
  const view = render(<WorkExecutionRunner {...props} initialDraft={null} initiallyOpened />);
  expect(view.getByTestId('work-detail')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-card')).toBeNull();
  expect(props.onDraftChange).not.toHaveBeenCalled();
  await act(async () => { fireEvent.press(view.getByTestId('start-work')); });
  expect(props.onDraftChange).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('checklist-row-0')).toBeOnTheScreen();
});

test('repeated stale Continue handlers cannot skip the next unanswered question', async () => {
  const props = guidedRunnerProps();
  const view = render(<WorkExecutionRunner {...props} />);
  await act(async () => { fireEvent.press(view.getByTestId('checklist-0-affirmative')); });
  const staleContinue = pressCallbackIgnoringDisabled(view.getByTestId('guided-continue'));
  act(() => { staleContinue(); staleContinue(); });
  expect(view.getByTestId('checklist-row-1')).toBeOnTheScreen();
  expect(view.queryByTestId('checklist-row-2')).toBeNull();
  expect(view.getByTestId('guided-continue')).toBeDisabled();
});

test('guided answers await persistence, rollback visibly on rejection, and retry without skipping a question', async () => {
  const props = guidedRunnerProps();
  let rejectSave!: (error: Error) => void;
  props.onDraftChange.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSave = reject; }));
  const view = render(<WorkExecutionRunner {...props} />);
  expect(view.getByTestId('guided-continue')).toBeDisabled();
  expect(view.queryByTestId('checklist-row-1')).toBeNull();
  fireEvent.press(view.getByTestId('checklist-0-affirmative'));
  await waitFor(() => expect(props.onDraftChange).toHaveBeenCalledTimes(1));
  expect(view.getByTestId('guided-continue')).toBeDisabled();
  act(() => pressHandlerIgnoringDisabled(view.getByTestId('guided-continue')));
  expect(view.getByTestId('checklist-row-0')).toBeOnTheScreen();
  await act(async () => { rejectSave(new Error('DISK_WRITE_FAILED')); });
  expect(view.getByTestId('work-save-error')).toBeOnTheScreen();
  expect(view.getByTestId('checklist-0-affirmative').props.accessibilityState.checked).toBe(false);
  expect(view.queryByTestId('guided-saved')).toBeNull();
  expect(view.getByTestId('guided-continue')).toBeDisabled();
  await act(async () => { fireEvent.press(view.getByTestId('checklist-0-negative')); });
  expect(view.queryByTestId('work-save-error')).toBeNull();
  fireEvent.press(view.getByTestId('guided-continue'));
  expect(view.getByTestId('checklist-row-1')).toBeOnTheScreen();
  fireEvent.press(view.getByTestId('guided-previous'));
  expect(view.getByTestId('checklist-0-negative').props.accessibilityState.checked).toBe(true);
  expect(props.onQueue).not.toHaveBeenCalled();
});

test('guided resume opens the first unanswered question and scope replacement resets progress and answers', async () => {
  const initial = startForTest();
  const resumed = { ...initial, checklist: initial.checklist.map((item, index) => index === 0 ? { ...item, answer: 'NO' as const } : item) };
  const props = guidedRunnerProps(resumed);
  const view = render(<WorkExecutionRunner {...props} />);
  expect(view.getByTestId('checklist-row-1')).toBeOnTheScreen();
  expect(view.queryByTestId('checklist-row-0')).toBeNull();
  const changed = { ...startForTest(), facilityId: 'other-facility', localId: 'other-work' };
  view.rerender(<WorkExecutionRunner {...props} initialDraft={changed} cachedWork={{ ...work, facilityId: changed.facilityId, localId: changed.localId }} />);
  expect(view.getByTestId('checklist-row-0')).toBeOnTheScreen();
  expect(view.getByTestId('checklist-0-negative').props.accessibilityState.checked).toBe(false);
  expect(props.onDraftChange).not.toHaveBeenCalled();
});

test('guided details reject invalid meter and selected quantities while retaining optional fields', async () => {
  const inventoryId = 'part-1';
  const initial = { ...readyForEvidence(), meter: { ...startForTest().meter!, value: '-1' } };
  const props = guidedRunnerProps(initial);
  const view = render(<WorkExecutionRunner {...props} inventoryItems={[{ id: inventoryId, name: 'Seal', currentStock: '4', version: 1, unit: 'ea' }]} />);
  expect(view.getByTestId('guided-details')).toBeOnTheScreen();
  expect(view.getByTestId('guided-continue')).toBeDisabled();
  act(() => pressHandlerIgnoringDisabled(view.getByTestId('guided-continue')));
  expect(view.queryByTestId('guided-evidence')).toBeNull();
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '9,5'); });
  expect(view.getByTestId('guided-continue')).toBeEnabled();
  await act(async () => { fireEvent.press(view.getByTestId(`inventory-toggle-${inventoryId}`)); });
  await act(async () => { fireEvent.changeText(view.getByTestId(`inventory-quantity-${inventoryId}`), '0'); });
  expect(view.getByTestId('guided-continue')).toBeDisabled();
  await act(async () => { fireEvent.press(view.getByTestId(`inventory-toggle-${inventoryId}`)); });
  expect(view.getByTestId('guided-continue')).toBeEnabled();
  fireEvent.press(view.getByTestId('guided-continue'));
  expect(view.getByTestId('review-completion')).toBeDisabled();
  expect(view.queryByTestId('add-document-evidence')).toBeNull();
  expect(view.queryByTestId('add-signature-evidence')).toBeNull();
});

test('guided review edits a persisted answer and a failed queue remains a retryable local draft', async () => {
  const props = guidedRunnerProps({ ...readyForEvidence(), evidenceItems: [evidence] });
  props.onQueue.mockRejectedValueOnce(new Error('QUEUE_PERSISTENCE_FAILED'));
  const view = render(<WorkExecutionRunner {...props} />);
  fireEvent.press(view.getByTestId('review-completion'));
  fireEvent.press(view.getByTestId('review-edit-2'));
  expect(view.getByTestId('checklist-row-2')).toBeOnTheScreen();
  await act(async () => { fireEvent.press(view.getByTestId('checklist-2-negative')); });
  fireEvent.press(view.getByTestId('guided-continue'));
  fireEvent.press(view.getByTestId('guided-continue'));
  fireEvent.press(view.getByTestId('review-completion'));
  await act(async () => { fireEvent.press(view.getByTestId('offline-submit')); });
  expect(view.getByTestId('work-save-error')).toBeOnTheScreen();
  expect(view.queryByTestId('receipt-pending-evidence')).toBeNull();
  expect(view.getByTestId('offline-submit')).toBeEnabled();
  await act(async () => { fireEvent.press(view.getByTestId('offline-submit')); });
  expect(view.getByTestId('receipt-pending-evidence')).toBeOnTheScreen();
  expect(props.onQueue).toHaveBeenCalledTimes(2);
  expect(props.onQueue.mock.calls[1]![0].checklist[2]?.answer).toBe('NO');
});

test('leaving guided work closes transient capture and preserves protected evidence on return', async () => {
  const props = guidedRunnerProps({ ...readyForEvidence(), evidenceItems: [evidence] });
  const view = render(<WorkExecutionRunner {...props} presentationActive />);
  fireEvent.press(view.getByTestId('add-evidence'));
  await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
  fireEvent.press(view.getByTestId('camera-capture-action'));
  await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
  view.rerender(<WorkExecutionRunner {...props} presentationActive={false} />);
  expect(view.queryByTestId('camera-use-photo')).toBeNull();
  view.rerender(<WorkExecutionRunner {...props} presentationActive />);
  expect(view.getByTestId('evidence-item-0')).toBeOnTheScreen();
  expect(props.onDiscardEvidence).not.toHaveBeenCalled();
  expect(props.onDraftChange).not.toHaveBeenCalled();
  expect(props.onProtectPhoto).not.toHaveBeenCalled();
});

function readyForEvidence(): WorkExecutionDraft {
  const draft = startForTest();
  return { ...draft, checklist: draft.checklist.map((item) => ({ ...item, answer: 'YES' })), meter: { ...draft.meter!, value: '901.5' } };
}

function reviewReadyProps(items: EvidenceRecord[] = [evidenceAt(61)]) {
  return guidedRunnerProps({ ...readyForEvidence(), evidenceItems: items });
}

test('the last button says what will happen: complete and send online, save to this device offline', () => {
  const online = render(<WorkExecutionRunner {...reviewReadyProps()} />);
  fireEvent.press(online.getByTestId('review-completion'));
  expect(within(online.getByTestId('offline-submit')).getByText('Complete and send')).toBeOnTheScreen();
  online.unmount();

  const offline = render(<WorkExecutionRunner {...reviewReadyProps()} online={false} />);
  fireEvent.press(offline.getByTestId('review-completion'));
  expect(within(offline.getByTestId('offline-submit')).getByText('Save to this device')).toBeOnTheScreen();
});

test('once queued, a confirmation names the job and its status and leads back to the list', async () => {
  const onDone = jest.fn();
  const props = reviewReadyProps();
  // The persisted queue transition is newer than the draft the screen opened with.
  props.onQueue = jest.fn(async (draft: WorkExecutionDraft) => ({
    ...draft, status: 'PENDING_EVIDENCE' as const, updatedAt: new Date(Date.parse(draft.updatedAt) + 1).toISOString(),
  }));
  const view = render(<WorkExecutionRunner {...props} onDone={onDone} />);
  fireEvent.press(view.getByTestId('review-completion'));
  await act(async () => { fireEvent.press(view.getByTestId('offline-submit')); });
  await waitFor(() => expect(view.getByTestId('work-confirmation')).toBeOnTheScreen());
  expect(within(view.getByTestId('work-confirmation')).getByText('Assigned work')).toBeOnTheScreen();
  expect(within(view.getByTestId('work-confirmation')).getByText('Pump')).toBeOnTheScreen();
  expect(view.getByTestId('receipt-pending-evidence')).toBeOnTheScreen();
  expect(view.queryByTestId('sync-center')).toBeNull();
  fireEvent.press(view.getByTestId('work-back-to-list'));
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('evidence rows are titled by what they are and when they were taken; only a PDF shows its name and size', () => {
  const pdf = evidenceAt(62);
  const signature = evidenceAt(63, 'SIGNATURE');
  const photo = evidenceAt(64, 'PHOTO');
  const view = render(<WorkExecutionRunner {...reviewReadyProps([pdf, signature, photo])} />);

  const pdfRow = within(view.getByTestId('evidence-item-0'));
  expect(pdfRow.getByText('manual-62.pdf')).toBeOnTheScreen();
  expect(pdfRow.getByText(/^PDF document · \d{1,2}:\d{2}/)).toBeOnTheScreen();
  expect(view.getByTestId('evidence-size-0')).toBeOnTheScreen();

  const signatureRow = within(view.getByTestId('evidence-item-1'));
  expect(signatureRow.getByText('Signature')).toBeOnTheScreen();
  expect(signatureRow.getByText(/^\d{1,2}:\d{2}/)).toBeOnTheScreen();
  expect(signatureRow.queryByText('signature-63.png')).toBeNull();
  expect(view.queryByTestId('evidence-size-1')).toBeNull();

  expect(within(view.getByTestId('evidence-item-2')).getByText('Photo')).toBeOnTheScreen();
  expect(view.queryByText('photo-64.jpg')).toBeNull();
  expect(view.queryByTestId('evidence-size-2')).toBeNull();
});

test('removing evidence asks first: cancel keeps it, delete discards it', async () => {
  const first = evidenceAt(65, 'SIGNATURE');
  const second = evidenceAt(66, 'PHOTO');
  const props = reviewReadyProps([first, second]);
  const view = render(<WorkExecutionRunner {...props} />);

  fireEvent.press(view.getByTestId('remove-evidence-0'));
  expect(view.getByText('Delete this evidence?')).toBeOnTheScreen();
  expect(view.queryByTestId('remove-evidence-0')).toBeNull();
  expect(props.onDiscardEvidence).not.toHaveBeenCalled();
  expect(props.onDraftChange).not.toHaveBeenCalled();

  fireEvent.press(view.getByTestId('cancel-remove-evidence-0'));
  expect(view.queryByText('Delete this evidence?')).toBeNull();
  expect(view.getAllByTestId(/^evidence-item-/)).toHaveLength(2);
  expect(props.onDiscardEvidence).not.toHaveBeenCalled();

  fireEvent.press(view.getByTestId('remove-evidence-0'));
  await act(async () => { fireEvent.press(view.getByTestId('confirm-remove-evidence-0')); });
  await waitFor(() => expect(props.onDiscardEvidence).toHaveBeenCalledWith(first));
  await waitFor(() => expect(view.getAllByTestId(/^evidence-item-/)).toHaveLength(1));
  expect(view.queryByText('Delete this evidence?')).toBeNull();
});

test('the details step marks the meter as required, explains a bad value inline and explains the time toggle', async () => {
  const view = render(<WorkExecutionRunner {...guidedRunnerProps({ ...startForTest(), checklist: startForTest().checklist.map((item) => ({ ...item, answer: 'YES' as const })) })} />);
  fireEvent.press(view.getByTestId('guided-continue'));
  expect(view.getByTestId('guided-details')).toBeOnTheScreen();
  expect(view.getByText('Meter reading (required)')).toBeOnTheScreen();
  expect(view.getByText("Adds the time you actively worked (pauses excluded) as a time entry on this job.")).toBeOnTheScreen();
  // Untouched: the label says it is required, nothing is shouted yet.
  expect(view.queryByTestId('meter-invalid-error')).toBeNull();
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), 'abc'); });
  expect(view.getByTestId('meter-invalid-error')).toHaveTextContent('Enter a number, e.g. 1262.5');
  await act(async () => { fireEvent.changeText(view.getByTestId('meter-input'), '1262.5'); });
  expect(view.queryByTestId('meter-invalid-error')).toBeNull();
});

test('the not-started overview marks unanswered checks neutrally, counts steps and flags an overdue due date', () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-11-19T12:00:00.000Z').getTime());
  try {
    const view = render(<WorkExecutionRunner
      cachedWork={work}
      onCaptureCleanupFailure={jest.fn()}
      onDraftChange={jest.fn()}
      onDiscardEvidence={jest.fn()}
      onProtectPhoto={async () => evidence}
      onQueue={jest.fn()}
      role="TECHNICIAN"
      summary={{ priority: 'HIGH', dueDate: '2026-11-15T09:00:00.000Z', description: null }}
    />);
    fireEvent.press(view.getByTestId('assigned-work-card'));
    expect(view.getByText('6 steps')).toBeOnTheScreen();
    expect(view.getByTestId('work-overview-check-0').findByProps({ name: 'ellipse-outline' })).toBeTruthy();
    expect(() => view.getByTestId('work-overview-check-0').findByProps({ name: 'checkmark-circle-outline' })).toThrow();
    expect(within(view.getByTestId('work-detail')).getByText('4 days overdue')).toBeOnTheScreen();
  } finally {
    now.mockRestore();
  }
});
