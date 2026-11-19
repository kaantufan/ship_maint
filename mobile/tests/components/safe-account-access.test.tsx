import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { MobileAccountAccess } from '@neryth/shared/mobile';
import { StyleSheet } from 'react-native';

import { AccountAccessPanel } from '@/components/AccountAccessPanel';
import { AccountStateGate } from '@/components/AccountStateGate';
import { MobileSignIn } from '@/components/MobileSignIn';
import { SubscriptionStatusCard } from '@/components/SubscriptionStatusCard';
import i18n from '@/i18n';
import { resolveAccountAccessPresentation } from '@/presentation/accountAccess';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';

let mockSegments: string[] = ['sign-in'];
const mockBack = jest.fn();
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, push: mockPush }),
  useSegments: () => mockSegments,
}));

jest.mock('@/components/SecureUnlockGate', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    SecureUnlockGate: ({ children }: { children?: import('react').ReactNode }) => React.createElement(
      Native.View, { testID: 'read-only-secure-gate' }, children,
    ),
  };
});

jest.mock('@/components/DeviceRecoveryPanel', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    DeviceRecoveryPanel: ({ onBack }: { onBack?(): void }) => React.createElement(
      Native.View,
      { testID: 'read-only-device-recovery' },
      React.createElement(Native.Pressable, { onPress: onBack, testID: 'read-only-device-back' }),
      React.createElement(Native.Pressable, { onPress: mockRuntime.logout, testID: 'read-only-device-sign-out' }),
    ),
  };
});

const ACCESS_REVISION = 'a'.repeat(64);
const dates = { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null };
const support = { email: null, url: null };
const mockRuntime = {
  logout: jest.fn(async () => undefined),
  exitPrivacyStatus: jest.fn(async () => undefined),
  refreshPrivacyStatus: jest.fn(async () => undefined),
  signIn: jest.fn(async () => undefined),
};
let mockSnapshot: MobileRuntimeSnapshot;
const mockFocusAccountStateHeading = jest.fn();

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

jest.mock('@/presentation/accountStateAccessibility', () => ({
  focusAccountStateHeading: (target: unknown) => mockFocusAccountStateHeading(target),
}));

const signedOut = (): MobileRuntimeSnapshot => ({
  phase: 'SIGNED_OUT',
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
  writeAuthority: 'UNKNOWN',
  biometricState: 'OFF',
  terminalWorkReceipt: null,
  privacyStatus: null,
  logout: null,
});

const blocked = (state: Extract<MobileAccountAccess, { mode: 'BLOCKED' }>['state']): MobileAccountAccess => ({
  state,
  mode: 'BLOCKED',
  checkoutEnabled: false,
  dates,
  support,
});

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mockSnapshot = signedOut();
  mockSegments = ['sign-in'];
  jest.clearAllMocks();
});

const readOnlyAccess = (): MobileAccountAccess => ({
  state: 'READ_ONLY_GRACE',
  mode: 'READ_ONLY',
  checkoutEnabled: false,
  dates: { ...dates, readOnlyEndsAt: '2026-09-07T00:00:00.000Z' },
  support,
});

test('offers trusted-device recovery only for read-only access and keeps the route vault-gated', async () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'ACCOUNT_ACTION_REQUIRED',
    accountAccess: readOnlyAccess(),
    accountAccessRevision: ACCESS_REVISION,
    writeAuthority: 'FROZEN',
  };
  const boundary = () => <AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>;
  const view = render(boundary());

  fireEvent.press(view.getByTestId('account-manage-devices'));
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/more/devices');

  mockSegments = ['(tabs)', 'devices'];
  view.rerender(boundary());
  expect(view.getByTestId('read-only-secure-gate')).toBeOnTheScreen();
  expect(view.getByTestId('read-only-device-recovery')).toBeOnTheScreen();
  expect(view.queryByTestId('account-access-panel')).toBeNull();
  fireEvent.press(view.getByTestId('read-only-device-back'));
  expect(mockBack).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByTestId('read-only-device-sign-out'));
  await waitFor(() => expect(mockRuntime.logout).toHaveBeenCalledTimes(1));
});

test.each([
  ['EMAIL_UNVERIFIED', 'BLOCKED'],
  ['PENDING_ADMIN_APPROVAL', 'BLOCKED'],
  ['TRIAL_ENDED', 'BLOCKED'],
  ['SUSPENDED', 'BLOCKED'],
  ['USER_INACTIVE', 'BLOCKED'],
  ['PRIVACY_STATUS_ONLY', 'PRIVACY'],
] as const)('does not expose device recovery for restricted state %s', (state, kind) => {
  mockSegments = ['(tabs)', 'devices'];
  mockSnapshot = kind === 'PRIVACY'
    ? {
      ...signedOut(),
      phase: 'PRIVACY_STATUS_ONLY',
      privacyStatus: {
        access: 'PRIVACY_STATUS_ONLY', expiresAt: '2026-08-27T00:00:00.000Z',
        receiptSource: 'EPHEMERAL',
        requestState: 'READY', deletionRequestStatus: null,
      },
    }
    : {
      ...signedOut(),
      phase: 'ACCOUNT_ACTION_REQUIRED',
      accountAccess: blocked(state),
      accountAccessRevision: ACCESS_REVISION,
      writeAuthority: 'FROZEN',
    };
  const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);
  expect(view.queryByTestId('account-manage-devices')).toBeNull();
  expect(view.queryByTestId('read-only-device-recovery')).toBeNull();
  expect(view.queryByTestId('read-only-secure-gate')).toBeNull();
});

afterEach(() => jest.restoreAllMocks());

test.each([
  ['EMAIL_UNVERIFIED', 'Verify your email'],
  ['PENDING_ADMIN_APPROVAL', 'Approval is pending'],
  ['TRIAL_ENDED', 'Trial access ended'],
  ['SUSPENDED', 'Account access suspended'],
  ['USER_INACTIVE', 'User access inactive'],
] as const)('renders safe, localized account guidance for %s without exposing protocol values', (state, title) => {
  const access = blocked(state);
  const view = render(<AccountAccessPanel access={access} onSignOut={mockRuntime.logout} />);

  expect(view.getByText(title)).toBeOnTheScreen();
  expect(view.getByTestId('account-access-panel')).toBeOnTheScreen();
  expect(JSON.stringify(view.toJSON())).not.toContain(state);
  expect(view.queryByText(state)).toBeNull();
  expect(view.queryByText(/checkout|purchase|price/i)).toBeNull();
});

test('the exhaustive account presentation map fails closed for unknown or mismatched values', () => {
  expect(resolveAccountAccessPresentation(blocked('SUSPENDED')).id).toBe('accountSuspended');
  expect(resolveAccountAccessPresentation({ state: 'FUTURE_SERVER_STATE', mode: 'BLOCKED' })).toEqual(
    expect.objectContaining({ id: 'accessUnavailable', restricted: true }),
  );
  expect(resolveAccountAccessPresentation({ state: 'ACTIVE', mode: 'BLOCKED' })).toEqual(
    expect.objectContaining({ id: 'accessUnavailable', restricted: true }),
  );
});

test.each(['ACCOUNT_ACTION_REQUIRED', 'PRIVACY_STATUS_ONLY'] as const)(
  'never mounts authenticated children for %s',
  (phase) => {
    mockSnapshot = {
      ...signedOut(),
      phase,
      writeAuthority: 'FROZEN',
      ...(phase === 'ACCOUNT_ACTION_REQUIRED'
        ? { accountAccess: blocked('SUSPENDED'), accountAccessRevision: ACCESS_REVISION }
        : { privacyStatus: {
          access: 'PRIVACY_STATUS_ONLY', expiresAt: '2026-08-27T00:00:00.000Z',
          receiptSource: 'EPHEMERAL',
          requestState: 'READY', deletionRequestStatus: null,
        } }),
    };
    const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);

    expect(view.queryByText('SECRET_TAB_SHELL')).toBeNull();
    expect(view.getByTestId(phase === 'ACCOUNT_ACTION_REQUIRED' ? 'account-access-panel' : 'privacy-access-panel'))
      .toBeOnTheScreen();
  },
);

test.each([
  [null, 'No active deletion request'],
  ['PSEUDONYMIZATION_PENDING', 'Deletion request received'],
  ['PROCESSING', 'Deletion request in progress'],
  ['COMPLETED', 'Pseudonymization completed'],
  ['REJECTED', 'Deletion request needs attention'],
] as const)('renders reviewed privacy status copy without exposing %s', (status, title) => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'PRIVACY_STATUS_ONLY',
    writeAuthority: 'FROZEN',
    privacyStatus: {
      access: 'PRIVACY_STATUS_ONLY',
      receiptSource: 'EPHEMERAL',
      expiresAt: '2026-08-27T00:00:00.000Z',
      requestState: 'READY',
      deletionRequestStatus: status,
    },
  };

  const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);

  expect(view.getByText(title)).toBeOnTheScreen();
  expect(view.queryByText('SECRET_TAB_SHELL')).toBeNull();
  if (status !== null) expect(view.queryByText(status)).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('privacy-secret');
  if (status === 'COMPLETED') {
    expect(view.getByText(/identifying account data has been pseudonymized/i)).toBeOnTheScreen();
  } else {
    expect(view.queryByText(/identifying account data has been pseudonymized/i)).toBeNull();
  }
});

test('privacy status transport failure exposes accessible retry and exit without duplicate announcements', async () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'PRIVACY_STATUS_ONLY',
    writeAuthority: 'FROZEN',
    errorCode: 'PRIVATE_NATIVE_DIAGNOSTIC',
    privacyStatus: {
      access: 'PRIVACY_STATUS_ONLY',
      receiptSource: 'EPHEMERAL',
      expiresAt: '2026-08-27T00:00:00.000Z',
      requestState: 'RETRYABLE_ERROR',
      deletionRequestStatus: 'PROCESSING',
      deletionRequestId: 'unbound-server-request',
      requestedAt: '2026-08-05T10:00:00.000Z',
      lastVerifiedAt: '2026-08-06T10:00:00.000Z',
      stale: true,
    },
  };
  const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);

  expect(view.getByText('Status temporarily unavailable')).toHaveProp('accessibilityRole', 'alert');
  expect(view.getByTestId('privacy-retry-action')).toBeEnabled();
  expect(view.getByTestId('privacy-exit-action')).toBeEnabled();
  expect(StyleSheet.flatten(view.getByTestId('privacy-retry-action').props.style).minHeight).toBeGreaterThanOrEqual(48);
  expect(StyleSheet.flatten(view.getByTestId('privacy-exit-action').props.style).minHeight).toBeGreaterThanOrEqual(48);
  expect(view.getByTestId('privacy-access-panel')).not.toHaveProp('accessibilityLiveRegion');
  expect(view.getByTestId('account-state-heading')).not.toHaveProp('accessibilityLiveRegion');
  expect(view.queryByText(/last verified receipt saved on this device/i)).toBeNull();
  expect(view.queryByTestId('privacy-last-verified')).toBeNull();
  expect(view.queryByTestId('privacy-requested-at')).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('PRIVATE_NATIVE_DIAGNOSTIC');

  fireEvent.press(view.getByTestId('privacy-retry-action'));
  await waitFor(() => expect(mockRuntime.refreshPrivacyStatus).toHaveBeenCalledTimes(1));
  fireEvent.press(view.getByTestId('privacy-exit-action'));
  await waitFor(() => expect(mockRuntime.exitPrivacyStatus).toHaveBeenCalledTimes(1));
  expect(mockRuntime.logout).not.toHaveBeenCalled();
});

test('privacy status recovery shows the stale verified receipt and never falls through to no request', () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'PRIVACY_STATUS_ONLY',
    writeAuthority: 'FROZEN',
    privacyStatus: {
      access: 'PRIVACY_STATUS_ONLY',
      receiptSource: 'DURABLE',
      expiresAt: '2026-08-27T00:00:00.000Z',
      requestState: 'STATUS_RECOVERY_REQUIRED',
      deletionRequestStatus: 'PROCESSING',
      deletionRequestId: 'deletion-request-1',
      requestedAt: '2026-08-05T10:00:00.000Z',
      lastVerifiedAt: '2026-08-06T10:00:00.000Z',
      stale: true,
    },
  };

  const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);

  expect(view.getByText('Status recovery required')).toHaveProp('accessibilityRole', 'alert');
  expect(view.getByText(/last verified receipt saved on this device/i)).toBeOnTheScreen();
  expect(view.getByTestId('privacy-last-verified')).toHaveTextContent(/Last verified:/);
  expect(view.getByTestId('privacy-requested-at')).toHaveTextContent(/Deletion requested:/);
  expect(view.getByTestId('privacy-deletion-status-PROCESSING')).toBeOnTheScreen();
  expect(view.getByTestId('privacy-deletion-request-deletion-request-1')).toBeOnTheScreen();
  expect(view.getByTestId('privacy-retry-action')).toBeEnabled();
  expect(view.queryByText('No active deletion request')).toBeNull();
  expect(view.queryByText('STATUS_RECOVERY_REQUIRED')).toBeNull();
});

test('privacy recovery without durable receipt provenance never claims a saved receipt', () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'PRIVACY_STATUS_ONLY',
    writeAuthority: 'FROZEN',
    privacyStatus: {
      access: 'PRIVACY_STATUS_ONLY',
      receiptSource: 'EPHEMERAL',
      expiresAt: '2026-08-27T00:00:00.000Z',
      requestState: 'STATUS_RECOVERY_REQUIRED',
      deletionRequestStatus: 'PROCESSING',
      deletionRequestId: 'unbound-server-request',
      requestedAt: '2026-08-05T10:00:00.000Z',
      lastVerifiedAt: '2026-08-06T10:00:00.000Z',
      stale: true,
    },
  };

  const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);

  expect(view.getByText('Status temporarily unavailable')).toHaveProp('accessibilityRole', 'alert');
  expect(view.queryByText(/last verified receipt saved on this device/i)).toBeNull();
  expect(view.queryByTestId('privacy-last-verified')).toBeNull();
  expect(view.queryByTestId('privacy-requested-at')).toBeNull();
  expect(view.queryByText('No active deletion request')).toBeNull();
  expect(view.getByTestId('privacy-retry-action')).toBeEnabled();
});

test('announces only a newly loaded privacy result through one polite region', () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'PRIVACY_STATUS_ONLY',
    writeAuthority: 'FROZEN',
    privacyStatus: {
      access: 'PRIVACY_STATUS_ONLY',
      receiptSource: 'EPHEMERAL',
      expiresAt: '2026-08-27T00:00:00.000Z',
      requestState: 'LOADING',
      deletionRequestStatus: null,
    },
  };
  const boundary = () => <AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>;
  const view = render(boundary());
  expect(view.getByTestId('privacy-status-result')).not.toHaveProp('accessibilityLiveRegion', 'polite');

  mockSnapshot = {
    ...mockSnapshot,
    privacyStatus: {
      ...mockSnapshot.privacyStatus!,
      requestState: 'READY',
      deletionRequestStatus: 'PROCESSING',
    },
  };
  view.rerender(boundary());

  expect(view.getByTestId('privacy-status-result')).toHaveProp('accessibilityLiveRegion', 'polite');
  expect(view.getByTestId('account-state-heading')).not.toHaveProp('accessibilityLiveRegion');
  expect(view.queryAllByRole('alert')).toHaveLength(0);

  view.rerender(boundary());
  expect(view.getByTestId('privacy-status-result')).toHaveProp('accessibilityLiveRegion', 'polite');
});

test('read-only grace announces a safe banner without rendering account enums or commercial CTAs', () => {
  const access: MobileAccountAccess = {
    state: 'READ_ONLY_GRACE',
    mode: 'READ_ONLY',
    checkoutEnabled: false,
    dates: { ...dates, readOnlyEndsAt: '2026-09-07T00:00:00.000Z' },
    support,
  };
  const view = render(<SubscriptionStatusCard access={access} />);

  const banner = view.getByTestId('read-only-access-banner');
  expect(banner.props.accessible).not.toBe(true);
  expect(banner.props.accessibilityLabel).toBeUndefined();
  expect(banner.props.accessibilityValue).toBeUndefined();
  expect(view.getByText('Read-only access')).toHaveProp('accessibilityRole', 'alert');
  expect(view.getByText('Your saved information remains available. Work changes, requests, recovery actions, and notification setup are paused.')).toBeOnTheScreen();
  expect(view.getByText('You can review cached information, manage privacy choices, request account deletion, or sign out.')).toBeOnTheScreen();
  expect(view.queryByText('READ_ONLY_GRACE')).toBeNull();
  expect(view.queryByText(/checkout|purchase|price/i)).toBeNull();
});

test.each(['ACCOUNT_ACTION_REQUIRED', 'PRIVACY_STATUS_ONLY'] as const)(
  '%s moves screen-reader focus to its reviewed state heading',
  async (phase) => {
    mockSnapshot = {
      ...signedOut(),
      phase,
      writeAuthority: 'FROZEN',
      ...(phase === 'ACCOUNT_ACTION_REQUIRED'
        ? { accountAccess: blocked('SUSPENDED'), accountAccessRevision: ACCESS_REVISION }
        : { privacyStatus: {
          access: 'PRIVACY_STATUS_ONLY', expiresAt: '2026-08-27T00:00:00.000Z',
          receiptSource: 'EPHEMERAL',
          requestState: 'READY', deletionRequestStatus: null,
        } }),
    };

    const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);
    await waitFor(() => expect(mockFocusAccountStateHeading).toHaveBeenCalledWith(expect.anything()));
    expect(mockFocusAccountStateHeading).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('account-state-heading')).not.toHaveProp('accessibilityLiveRegion');
    expect(view.getByTestId(phase === 'ACCOUNT_ACTION_REQUIRED' ? 'account-access-panel' : 'privacy-access-panel'))
      .not.toHaveProp('accessibilityLiveRegion');
    if (phase === 'ACCOUNT_ACTION_REQUIRED') {
      expect(view.getByTestId('account-access-state-accountSuspended')).toBeOnTheScreen();
    }
    expect(view.queryAllByRole('alert')).toHaveLength(0);
  },
);

test('sign-in failures expose only reviewed copy across text and accessibility props', async () => {
  mockSnapshot = { ...signedOut(), errorCode: 'SECRET_BACKEND_REASON' };
  const view = render(<MobileSignIn />);

  expect(view.getByTestId('sign-in-error')).toHaveTextContent('Sign-in could not be completed. Check your details and try again.');
  expect(view.queryByText(/SECRET_BACKEND_REASON/)).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('SECRET_BACKEND_REASON');

  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'workspace');
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'person@example.com');
  fireEvent.changeText(view.getByTestId('sign-in-password'), 'password');
  fireEvent.press(view.getByTestId('sign-in-submit'));
  await waitFor(() => expect(mockRuntime.signIn).toHaveBeenCalledTimes(1));
});
