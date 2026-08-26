import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { MobileAccountAccess } from '@neryth/shared/mobile';

import { AccountAccessPanel } from '@/components/AccountAccessPanel';
import { AccountStateGate } from '@/components/AccountStateGate';
import { MobileSignIn } from '@/components/MobileSignIn';
import { SubscriptionStatusCard } from '@/components/SubscriptionStatusCard';
import i18n from '@/i18n';
import { resolveAccountAccessPresentation } from '@/presentation/accountAccess';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';

const ACCESS_REVISION = 'a'.repeat(64);
const dates = { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null };
const support = { email: null, url: null };
const mockRuntime = {
  logout: jest.fn(async () => undefined),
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
  cachedWork: null,
  draft: null,
  lastSuccessfulSync: null,
  errorCode: null,
  accountAccess: null,
  accountAccessRevision: null,
  writeAuthority: 'UNKNOWN',
  biometricState: 'OFF',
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
  jest.clearAllMocks();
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
        : { privacyStatus: { access: 'PRIVACY_STATUS_ONLY', expiresAt: '2026-08-27T00:00:00.000Z' } }),
    };
    const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);

    expect(view.queryByText('SECRET_TAB_SHELL')).toBeNull();
    expect(view.getByTestId(phase === 'ACCOUNT_ACTION_REQUIRED' ? 'account-access-panel' : 'privacy-access-panel'))
      .toBeOnTheScreen();
  },
);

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
        : { privacyStatus: { access: 'PRIVACY_STATUS_ONLY', expiresAt: '2026-08-27T00:00:00.000Z' } }),
    };

    const view = render(<AccountStateGate><>{'SECRET_TAB_SHELL'}</></AccountStateGate>);
    await waitFor(() => expect(mockFocusAccountStateHeading).toHaveBeenCalledWith(expect.anything()));
    expect(mockFocusAccountStateHeading).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('account-state-heading')).not.toHaveProp('accessibilityLiveRegion');
    expect(view.getByTestId(phase === 'ACCOUNT_ACTION_REQUIRED' ? 'account-access-panel' : 'privacy-access-panel'))
      .not.toHaveProp('accessibilityLiveRegion');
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
