import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { MobileSignIn } from '@/components/MobileSignIn';
import { ProductionMyWork } from '@/components/ProductionMyWork';
import { RequestComposer } from '@/components/RequestComposer';
import { DeliveryBridge } from '@/delivery/DeliveryBridge';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';
import i18n from '@/i18n';
import { useDeliveryStore } from '@/store/deliveryStore';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockNotificationReceived: ((notification: any) => void | Promise<void>) | null = null;
let mockLinkListener: ((event: { url: string }) => void) | null = null;
let mockInitialUrl: string | null = null;

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => mockRouter,
}));

jest.mock('expo-notifications', () => ({
  addNotificationReceivedListener: (listener: (notification: any) => void | Promise<void>) => {
    mockNotificationReceived = listener;
    return { remove: jest.fn() };
  },
  addNotificationResponseReceivedListener: () => ({ remove: jest.fn() }),
  addPushTokenListener: () => ({ remove: jest.fn() }),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ granted: false })),
}));

jest.mock('expo-linking', () => ({
  addEventListener: (_event: string, listener: (event: { url: string }) => void) => {
    mockLinkListener = listener;
    return { remove: jest.fn() };
  },
  getInitialURL: jest.fn(async () => mockInitialUrl),
}));

const mockRuntime = {
  signIn: jest.fn(async () => undefined),
  unlock: jest.fn(async () => ({
    database: {} as never,
    databaseName: 'opaque.db',
    vaultId: '10000000-0000-4000-8000-000000000001',
    scope: {
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
    },
    lock: jest.fn(async () => undefined),
  })),
  discardEvidence: jest.fn(),
  persistDraft: jest.fn(),
  protectPhoto: jest.fn(),
  queueWork: jest.fn(),
  lockVault: jest.fn(async () => undefined),
  resumeOnline: jest.fn(async () => undefined),
  requireAuthorityRefresh: jest.fn(),
  handleAuthorityEvent: jest.fn(async () => undefined),
  registerQueryScopeCleaner: jest.fn(() => jest.fn()),
  getSnapshot: jest.fn(() => mockSnapshot),
  deliveryAccessToken: jest.fn(async () => 'mobile-access-token'),
  field: {
    createRequest: jest.fn(),
    authorizeDeepLink: jest.fn(async () => ({ authorized: true, path: '/inbox' })),
    context: jest.fn(() => ({
      deviceId: '00000000-0000-4000-8000-000000000004',
      principal: mockSnapshot.principal,
      facility: mockSnapshot.activeFacility,
      killSwitches: {
        mobileAccessDisabled: mockSnapshot.phase === 'ACCESS_DISABLED',
        fieldOperationsDisabled: false,
        pushDeliveryDisabled: false,
        pushRegistrationDisabled: false,
        realtimeDisabled: true,
      },
    })),
  },
};

let mockSnapshot: MobileRuntimeSnapshot;

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
  isDevelopmentPreviewEnabled: () => false,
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
  privacyStatus: null,
  logout: null,
});

beforeEach(async () => {
  mockSnapshot = signedOut();
  jest.clearAllMocks();
  mockNotificationReceived = null;
  mockLinkListener = null;
  mockInitialUrl = null;
  mockRuntime.field.authorizeDeepLink.mockReset().mockResolvedValue({ authorized: true, path: '/inbox' });
  useDeliveryStore.getState().reset();
  await i18n.changeLanguage('en');
});

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity, retry: false } },
  });
  const element = (child: ReactElement) => <QueryClientProvider client={client}>{child}</QueryClientProvider>;
  const view = render(element(ui));
  return { client, element, view };
}

test('production sign-in validates and submits workspace credentials without persisting them in UI state', async () => {
  const view = render(<MobileSignIn />);
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'acme-fleet');
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'tech@example.com');
  fireEvent.changeText(view.getByTestId('sign-in-password'), 'private-password');
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-submit')); });
  await waitFor(() => expect(mockRuntime.signIn).toHaveBeenCalledWith({
    workspace: 'acme-fleet', identifier: 'tech@example.com', password: 'private-password',
  }));
});

test.each([
  ['ASSIGNED_WORK_UNAVAILABLE', 'assigned-work-unavailable', 'Assigned work unavailable'],
  ['STARTING', 'assigned-work-list-loading', 'Loading assigned work…'],
  ['READY', 'assigned-work-list-empty', 'No work is assigned to this facility.'],
  ['OFFLINE_NO_CACHE', 'assigned-work-list-stale', 'Assigned work could not be refreshed. Reconnect before relying on this list.'],
] as const)('production My Work renders honest %s state inside the global vault boundary', async (phase, testID, text) => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  mockSnapshot = phase === 'READY' ? {
    ...signedOut(),
    phase,
    principal: {
      protocolVersion: 2, schemaVersion: 1,
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN',
      assignedFacilityIds: [facilityId], authzVersion: 7, issuedAt: '2026-08-05T09:00:00.000Z',
    },
    activeFacility: {
      id: facilityId,
      name: 'Vessel A',
      manifest: {
        protocolVersion: 2,
        schemaVersion: 1,
        companyId: '00000000-0000-4000-8000-000000000001',
        facilityId,
        sector: 'MARITIME',
        capabilities: { 'work-orders.read': true },
        terminology: {},
        authzVersion: 7,
        issuedAt: '2026-08-05T09:00:00.000Z',
      },
    },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
  } : { ...signedOut(), phase };
  const { view } = renderWithQuery(<ProductionMyWork />);
  expect(view.getByTestId(testID)).toBeOnTheScreen();
  expect(view.getByText(text)).toBeOnTheScreen();
  expect(view.queryByText('Inspect emergency bilge pump')).toBeNull();
});

test('request retries reuse one idempotency ID and mint a new one only after confirmed success', async () => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  mockSnapshot = {
    ...signedOut(),
    phase: 'READY',
    online: true,
    principal: {
      protocolVersion: 2, schemaVersion: 1,
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN',
      assignedFacilityIds: [facilityId], authzVersion: 7, issuedAt: '2026-08-05T09:00:00.000Z',
    },
    activeFacility: {
      id: facilityId,
      name: 'Vessel A',
      manifest: {
        protocolVersion: 2, schemaVersion: 1,
        companyId: '00000000-0000-4000-8000-000000000001', facilityId,
        sector: 'MARITIME', capabilities: { 'work-orders.read': true }, terminology: {},
        authzVersion: 7, issuedAt: '2026-08-05T09:00:00.000Z',
      },
    },
    accountAccess: {
      state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
  };
  mockRuntime.field.createRequest
    .mockRejectedValueOnce(new Error('ambiguous transport'))
    .mockResolvedValueOnce({ id: 'server-request-1' })
    .mockResolvedValueOnce({ id: 'server-request-2' });
  const { view } = renderWithQuery(<RequestComposer />);
  fireEvent.changeText(view.getByTestId('request-title'), 'Pump leak');
  fireEvent.changeText(view.getByTestId('request-description'), 'Leak near the aft seal');

  fireEvent.press(view.getByTestId('request-submit'));
  await waitFor(() => expect(mockRuntime.field.createRequest).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(view.getByText('Needs action')).toBeOnTheScreen());
  const firstId = mockRuntime.field.createRequest.mock.calls[0]![0].requestId;

  fireEvent.press(view.getByTestId('request-submit'));
  await waitFor(() => expect(mockRuntime.field.createRequest).toHaveBeenCalledTimes(2));
  expect(mockRuntime.field.createRequest.mock.calls[1]![0].requestId).toBe(firstId);
  await waitFor(() => expect(view.getByText('Request created and received by the server.')).toBeOnTheScreen());

  fireEvent.changeText(view.getByTestId('request-title'), 'Second issue');
  fireEvent.changeText(view.getByTestId('request-description'), 'A different request');
  fireEvent.press(view.getByTestId('request-submit'));
  await waitFor(() => expect(mockRuntime.field.createRequest).toHaveBeenCalledTimes(3));
  expect(mockRuntime.field.createRequest.mock.calls[2]![0].requestId).not.toBe(firstId);
});

test('system delivery events refresh authority and refuse navigation after access revocation', async () => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  mockSnapshot = {
    ...signedOut(),
    phase: 'READY',
    principal: {
      protocolVersion: 2, schemaVersion: 1,
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN',
      assignedFacilityIds: [facilityId], authzVersion: 7, issuedAt: '2026-08-05T09:00:00.000Z',
    },
    activeFacility: { id: facilityId, name: 'Vessel A' },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
  };
  mockRuntime.handleAuthorityEvent.mockImplementationOnce(async () => {
    mockSnapshot = { ...mockSnapshot, phase: 'ACCESS_DISABLED' };
  });
  renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockNotificationReceived).not.toBeNull());

  await act(async () => {
    await mockNotificationReceived!({ request: { content: { data: {
      protocolVersion: 2,
      eventId: '00000000-0000-4000-8000-000000000011',
      eventType: 'DEVICE_REVOKED',
      deepLinkHint: { target: 'INBOX' },
    } } } });
  });

  await waitFor(() => expect(mockRuntime.handleAuthorityEvent).toHaveBeenCalledWith('DEVICE_REVOKED'));
  expect(mockRuntime.requireAuthorityRefresh).not.toHaveBeenCalled();
  expect(mockRuntime.resumeOnline).not.toHaveBeenCalled();
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});

test('shows a localized denial only for owned malformed, offline, or server-denied deep links', async () => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  mockSnapshot = {
    ...signedOut(),
    phase: 'READY',
    principal: {
      protocolVersion: 2, schemaVersion: 1,
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN',
      assignedFacilityIds: [facilityId], authzVersion: 7, issuedAt: '2026-08-05T09:00:00.000Z',
    },
    activeFacility: { id: facilityId, name: 'Vessel A' },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
  };
  const { view } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());

  act(() => mockLinkListener!({ url: 'https://example.com/work' }));
  expect(view.queryByTestId('delivery-notice')).toBeNull();
  act(() => mockLinkListener!({ url: 'neryth://work/not-a-uuid' }));
  await waitFor(() => expect(view.getByText('This Neryth link is invalid and was not opened.')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('dismiss-delivery-notice'));

  mockSnapshot = { ...mockSnapshot, phase: 'OFFLINE_READY', online: false };
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  await waitFor(() => expect(view.getByText(/Connect before opening this link/)).toBeOnTheScreen());
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('dismiss-delivery-notice'));

  mockSnapshot = { ...mockSnapshot, phase: 'READY', online: true };
  mockRuntime.field.authorizeDeepLink.mockRejectedValueOnce(new Error('safe deny'));
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  await waitFor(() => expect(view.getByText(/current access could not be verified/)).toBeOnTheScreen());
  expect(mockRouter.push).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('dismiss-delivery-notice'));
});

test.each([
  'AUTHORIZATION_CHANGED',
  'DEVICE_REVOKED',
  'KILL_SWITCH_CHANGED',
] as const)('never drops %s while a facility switch is VERIFYING', async (eventType) => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  const targetId = '00000000-0000-4000-8000-000000000004';
  mockSnapshot = {
    ...signedOut(),
    phase: 'READY',
    principal: {
      protocolVersion: 2, schemaVersion: 1,
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN',
      assignedFacilityIds: [facilityId, targetId], authzVersion: 7, issuedAt: '2026-08-05T09:00:00.000Z',
    },
    activeFacility: { id: facilityId, name: 'Vessel A' },
    facilitySelection: {
      status: 'VERIFYING', selectedFacilityId: facilityId, pendingFacilityId: targetId, revision: 1,
    },
    writeAuthority: 'VERIFYING',
  };
  renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockNotificationReceived).not.toBeNull());

  await act(async () => {
    await mockNotificationReceived!({ request: { content: { data: {
      protocolVersion: 2,
      eventId: eventType === 'AUTHORIZATION_CHANGED'
        ? '00000000-0000-4000-8000-000000000021'
        : eventType === 'DEVICE_REVOKED'
          ? '00000000-0000-4000-8000-000000000022'
          : '00000000-0000-4000-8000-000000000023',
      eventType,
      deepLinkHint: { target: 'INBOX' },
    } } } });
  });

  await waitFor(() => expect(mockRuntime.handleAuthorityEvent).toHaveBeenCalledWith(eventType));
  expect(mockRuntime.requireAuthorityRefresh).not.toHaveBeenCalled();
  expect(mockRuntime.resumeOnline).not.toHaveBeenCalled();
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});

test.each([
  'LOCKED', 'LOCKED_OFFLINE', 'UNLOCKING', 'OFFLINE_NO_CACHE',
  'STALE_AUTHORIZATION', 'ACCESS_DISABLED', 'ERROR',
] as const)(
  'purges only in-memory field queries in unsafe runtime phase %s',
  async (phase) => {
    mockSnapshot = { ...signedOut(), phase: 'READY' };
    const { client, element, view } = renderWithQuery(<DeliveryBridge />);
    const key = ['mobile-field', 'requests', 'company', 'principal', 'facility', 7];
    client.setQueryData(key, { requests: [{ id: 'sensitive' }] });
    expect(client.getQueryData(key)).toBeDefined();
    mockSnapshot = { ...signedOut(), phase };
    view.rerender(element(<DeliveryBridge />));
    await waitFor(() => expect(client.getQueryData(key)).toBeUndefined());
  },
);
