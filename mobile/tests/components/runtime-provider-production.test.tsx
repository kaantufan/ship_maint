import { act, render, waitFor } from '@testing-library/react-native';
import NetInfo from '@react-native-community/netinfo';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { ACTIVE_REFRESH_TOKEN_KEY } from '@/runtime/sessionLocator';
import { ProductionMobileRuntime } from '@/runtime/composition';
import { MobileRuntimeProvider } from '@/runtime/context';
import i18n from '@/i18n';

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: { addEventListener: jest.fn(() => jest.fn()), configure: jest.fn() },
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: null },
}));

jest.mock('expo-linking', () => ({
  __esModule: true,
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  getInitialURL: jest.fn(async () => null),
}));

const appStateDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const accountAccess = {
  state: 'ACTIVE' as const,
  mode: 'FULL' as const,
  dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
  support: { email: 'support@neryth.com', url: 'https://neryth.com/support' },
  checkoutEnabled: false as const,
};
const accountAccessRevision = 'a'.repeat(64);
const principal = {
  protocolVersion: 2,
  schemaVersion: 1,
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  email: 'tech@example.com',
  displayName: 'Tech',
  role: 'TECHNICIAN' as const,
  assignedFacilityIds: ['00000000-0000-4000-8000-000000000003'],
  authzVersion: 7,
  issuedAt: '2026-08-05T00:00:00.000Z',
};
const me = {
  accountAccess,
  accountAccessRevision,
  principal,
  facilities: [],
  authorizationRevision: 'fingerprint',
  protocolSupport: { current: 2, minimum: 1, supported: [1, 2] },
  killSwitches: {
    mobileAccessDisabled: false,
    offlineWritesDisabled: false,
    pushRegistrationDisabled: false,
    pushDeliveryDisabled: false,
    fieldOperationsDisabled: false,
    realtimeDisabled: false,
  },
  deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
  offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
};
const bootstrap = { ...me, leases: [] };

function setCurrentState(state: AppStateStatus | null): void {
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    value: state,
  });
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  setCurrentState('active');
  jest.mocked(NetInfo.addEventListener).mockReset().mockImplementation(() => jest.fn());
});

afterEach(() => {
  jest.restoreAllMocks();
  if (appStateDescriptor) Object.defineProperty(AppState, 'currentState', appStateDescriptor);
});

test('provider gates a real production runtime in background and resumes one startup after active', async () => {
  setCurrentState('background');
  const slot = '10000000-0000-4000-8000-000000000001';
  const secrets = new Map([
    [ACTIVE_REFRESH_TOKEN_KEY, 'refresh-old'],
    ['neryth.active-vault-slot.v1', JSON.stringify({
      version: 2, slot, slots: [slot], offlineDeny: null,
    })],
  ]);
  const getSecret = jest.fn(async (key: string) => secrets.get(key) ?? null);
  const secretStore = {
    get: getSecret,
    set: jest.fn(async (key: string, value: string) => { secrets.set(key, value); }),
    remove: jest.fn(async (key: string) => { secrets.delete(key); }),
  };
  const refresh = jest.fn(async () => ({
    accessToken: 'access-rotated',
    refreshToken: 'refresh-rotated',
    tokenType: 'Bearer' as const,
    expiresInSeconds: 900,
    accountAccess,
    accountAccessRevision,
  }));
  const apiMe = jest.fn(async () => me);
  const apiBootstrap = jest.fn(async () => bootstrap);
  const openVault = jest.fn(async () => { throw new Error('vault must not open in this lifecycle test'); });
  const removeAppStateListener = jest.fn();
  let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    onAppStateChange = listener;
    return { remove: removeAppStateListener } as ReturnType<typeof AppState.addEventListener>;
  });
  const runtime = new ProductionMobileRuntime({
    authGateway: { refresh } as never,
    secretStore,
    logoutIntentFence: {
      begin: jest.fn(async () => ({ version: 1 as const, nonce: '20000000-0000-4000-8000-000000000002' })),
      read: jest.fn(async () => null),
      clear: jest.fn(async () => undefined),
    },
    openVault,
    createApi: () => ({ me: apiMe, bootstrap: apiBootstrap }) as never,
    platform: 'IOS',
    deviceName: 'Test iPhone',
  });

  const view = render(
    <MobileRuntimeProvider runtime={runtime}>
      <Text testID="provider-child">Provider child</Text>
    </MobileRuntimeProvider>,
  );
  await act(async () => { await Promise.resolve(); });

  expect(getSecret).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(openVault).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().phase).toBe('STARTING');

  act(() => onAppStateChange?.('active'));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(runtime.getSnapshot().phase).toBe('LOCKED'));
  expect(apiMe).toHaveBeenCalledTimes(1);
  expect(apiBootstrap).toHaveBeenCalledTimes(1);
  expect(openVault).not.toHaveBeenCalled();

  view.unmount();
  expect(removeAppStateListener).toHaveBeenCalledTimes(1);
});
