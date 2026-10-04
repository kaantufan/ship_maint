import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';

import { LogoutRecoveryGate } from '@/components/LogoutRecoveryGate';
import i18n from '@/i18n';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';

const mockRuntime = {
  retryLogoutRecovery: jest.fn<Promise<void>, []>(async () => undefined),
};
let mockSnapshot: MobileRuntimeSnapshot;
const mockFocusAccountStateHeading = jest.fn();

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

jest.mock('@/presentation/accountStateAccessibility', () => ({
  focusAccountStateHeading: (target: unknown) => mockFocusAccountStateHeading(target),
}));

const snapshot = (phase: MobileRuntimeSnapshot['phase']): MobileRuntimeSnapshot => ({
  phase,
  online: true,
  principal: null,
  activeFacility: null,
  facilitySelection: {
    status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null,
  },
  workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
  cachedWork: null,
  draft: null,
  draftOrigin: 'NONE',
  lastSuccessfulSync: null,
  errorCode: null,
  leaseState: 'NO_LEASE', leaseExpiresAt: null,
  devices: [], deviceListState: 'IDLE', deviceActionDeviceId: null,
  accountAccess: null,
  accountAccessRevision: null,
  writeAuthority: 'FROZEN',
  biometricState: 'OFF',
  terminalWorkReceipt: null,
  privacyStatus: null,
  logout: null,
});

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mockSnapshot = snapshot('SIGNED_OUT');
  jest.clearAllMocks();
});

test('SIGNING_OUT blocks descendants and moves focus without exposing an early retry', async () => {
  mockSnapshot = {
    ...snapshot('SIGNING_OUT'),
    logout: {
      state: 'IN_PROGRESS', pendingSteps: [], pendingPreserved: null, serverStatus: null,
    },
  };
  const view = render(<LogoutRecoveryGate><>{'SECRET_TAB_SHELL'}</></LogoutRecoveryGate>);

  expect(view.queryByText('SECRET_TAB_SHELL')).toBeNull();
  expect(view.getByText('Signing out')).toBeOnTheScreen();
  expect(view.queryByTestId('logout-recovery-action')).toBeNull();
  await waitFor(() => expect(mockFocusAccountStateHeading).toHaveBeenCalledWith(expect.anything()));
  expect(mockFocusAccountStateHeading).toHaveBeenCalledTimes(1);
});

test('a durable fence failure stays in SIGNING_OUT but exposes a bounded retry action', () => {
  mockSnapshot = {
    ...snapshot('SIGNING_OUT'),
    logout: {
      state: 'LOCAL_RECOVERY_REQUIRED',
      pendingSteps: ['SESSION'],
      pendingPreserved: false,
      serverStatus: null,
    },
  };
  const view = render(<LogoutRecoveryGate><>{'SECRET_TAB_SHELL'}</></LogoutRecoveryGate>);

  expect(view.queryByText('SECRET_TAB_SHELL')).toBeNull();
  expect(view.getByText('Sign-out needs attention')).toBeOnTheScreen();
  expect(view.getByText('Remove device session')).toBeOnTheScreen();
  expect(view.getByTestId('logout-recovery-action')).toBeOnTheScreen();
});

test('local recovery renders only reviewed steps and a single 48pt retry action', async () => {
  let resolveRetry!: () => void;
  mockRuntime.retryLogoutRecovery.mockReturnValueOnce(
    new Promise<void>((resolve) => { resolveRetry = resolve; }),
  );
  mockSnapshot = {
    ...snapshot('LOGOUT_RECOVERY_REQUIRED'),
    errorCode: 'RAW_SECURE_STORE_FAILURE',
    logout: {
      state: 'LOCAL_RECOVERY_REQUIRED',
      pendingSteps: ['PENDING_OPERATIONS', 'EVIDENCE', 'SESSION', 'SIGNING', 'LOCAL_CACHE', 'VAULT'],
      pendingPreserved: false,
      serverStatus: 'CONFIRMED',
    },
  };
  const view = render(<LogoutRecoveryGate><>{'SECRET_TAB_SHELL'}</></LogoutRecoveryGate>);

  expect(view.queryByText('SECRET_TAB_SHELL')).toBeNull();
  expect(view.getByText('Sign-out needs attention')).toBeOnTheScreen();
  expect(view.getByText('Protect pending operations')).toBeOnTheScreen();
  expect(view.getByText('Protect saved evidence')).toBeOnTheScreen();
  expect(view.getByText('Remove device session')).toBeOnTheScreen();
  expect(view.getByText('Close signing access')).toBeOnTheScreen();
  expect(view.getByText('Clear local account cache')).toBeOnTheScreen();
  expect(view.getByText('Lock secure storage')).toBeOnTheScreen();
  expect(JSON.stringify(view.toJSON())).not.toContain('RAW_SECURE_STORE_FAILURE');

  const action = view.getByTestId('logout-recovery-action');
  expect(StyleSheet.flatten(action.props.style).minHeight).toBeGreaterThanOrEqual(48);
  fireEvent.press(action);
  fireEvent.press(action);
  expect(mockRuntime.retryLogoutRecovery).toHaveBeenCalledTimes(1);
  expect(view.getByText('Retrying secure sign-out')).toBeOnTheScreen();
  await act(async () => { resolveRetry(); });
  await waitFor(() => expect(view.getByText('Retry secure sign-out')).toBeOnTheScreen());
});

test.each([
  [
    'REJECTED',
    'Server rejected sign-out confirmation',
    'This device is signed out. Reconnect and retry the server revocation. Contact support if it is rejected again.',
    'Retry server revocation',
  ],
  [
    'TIMED_OUT',
    'Server sign-out timed out',
    'This device is signed out. Check your connection, then retry the server confirmation.',
    'Retry after checking connection',
  ],
] as const)(
  'server-only %s recovery stays isolated with distinct safe presentation state',
  (serverStatus, title, description, action) => {
    mockSnapshot = {
      ...snapshot('SERVER_REVOKE_UNCONFIRMED'),
      errorCode: `RAW_${serverStatus}_DETAIL`,
      logout: {
        state: 'SERVER_UNCONFIRMED',
        pendingSteps: ['SERVER'],
        pendingPreserved: true,
        serverStatus,
      },
    };
    const view = render(<LogoutRecoveryGate><>{'SECRET_TAB_SHELL'}</></LogoutRecoveryGate>);

    expect(view.queryByText('SECRET_TAB_SHELL')).toBeNull();
    expect(view.getByText(title)).toBeOnTheScreen();
    expect(view.getByText(description)).toBeOnTheScreen();
    expect(view.getByText(action)).toBeOnTheScreen();
    expect(view.getByText('Confirm server sign-out')).toBeOnTheScreen();
    expect(view.getByTestId('logout-recovery-gate').props.accessibilityLiveRegion).toBeUndefined();
    expect(mockFocusAccountStateHeading).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(view.toJSON())).not.toContain(`RAW_${serverStatus}_DETAIL`);
  },
);

test('non-logout phases pass descendants through unchanged', () => {
  mockSnapshot = snapshot('SIGNED_OUT');
  const view = render(<LogoutRecoveryGate><Text>{'SIGN_IN_SHELL'}</Text></LogoutRecoveryGate>);

  expect(view.getByText('SIGN_IN_SHELL')).toBeOnTheScreen();
  expect(view.queryByTestId('logout-recovery-gate')).toBeNull();
});
