import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { MobileSignIn } from '@/components/MobileSignIn';
import * as evidenceNative from '@/evidence/native';
import { ProductionMyWork } from '@/components/ProductionMyWork';
import { RequestComposer } from '@/components/RequestComposer';
import { DeliveryBridge } from '@/delivery/DeliveryBridge';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';
import { ConnectivityRecheckContext } from '@/runtime/connectivity';
import i18n from '@/i18n';
import { useDeliveryStore } from '@/store/deliveryStore';
import { useNavigationStore } from '@/store/navigationStore';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockNotificationReceived: ((notification: any) => void | Promise<void>) | null = null;
let mockNotificationResponse: ((response: any) => void | Promise<void>) | null = null;
let mockLinkListener: ((event: { url: string }) => void) | null = null;
let mockInitialUrl: string | null = null;
let mockPushDeliveryDisabled: boolean | undefined = false;

jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
  useRouter: () => mockRouter,
}));

jest.mock('expo-notifications', () => ({
  addNotificationReceivedListener: (listener: (notification: any) => void | Promise<void>) => {
    mockNotificationReceived = listener;
    return { remove: jest.fn() };
  },
  addNotificationResponseReceivedListener: (listener: (response: any) => void | Promise<void>) => {
    mockNotificationResponse = listener;
    return { remove: jest.fn() };
  },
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
  selectWork: jest.fn(async () => undefined),
  lockVault: jest.fn(async () => undefined),
  resumeOnline: jest.fn(async () => undefined),
  requireAuthorityRefresh: jest.fn(),
  handleAuthorityEvent: jest.fn(async () => undefined),
  registerQueryScopeCleaner: jest.fn(() => jest.fn()),
  subscribe: (listener: () => void) => {
    mockRuntimeListeners.add(listener);
    return () => { mockRuntimeListeners.delete(listener); };
  },
  getSnapshot: jest.fn(() => mockSnapshot),
  deliveryAccessToken: jest.fn(async () => 'mobile-access-token'),
  field: {
    createRequest: jest.fn(),
    getWorkOrder: jest.fn(async () => ({ inventoryItems: [] })),
    authorizeDeepLink: jest.fn(async () => ({ authorized: true, path: '/inbox' })),
    context: jest.fn(() => ({
      deviceId: '00000000-0000-4000-8000-000000000004',
      principal: mockSnapshot.principal,
      facility: mockSnapshot.activeFacility,
      killSwitches: {
        mobileAccessDisabled: mockSnapshot.phase === 'ACCESS_DISABLED',
        fieldOperationsDisabled: false,
        pushDeliveryDisabled: mockPushDeliveryDisabled,
        pushRegistrationDisabled: false,
        realtimeDisabled: true,
      },
    })),
  },
};

let mockSnapshot: MobileRuntimeSnapshot;
let mockRuntimeInstance = Object.create(mockRuntime) as typeof mockRuntime;
const mockRuntimeListeners = new Set<() => void>();

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntimeInstance, snapshot: mockSnapshot }),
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
  onlineSyncState: 'IDLE',
  onlineStage: null,
  onlineAttemptId: null,
  assignedProjectionState: 'UNAVAILABLE',
  terminalWorkReceipt: null,
  leaseState: 'NO_LEASE', leaseExpiresAt: null,
  devices: [], deviceListState: 'IDLE', deviceActionDeviceId: null,
  accountAccess: null,
  accountAccessRevision: null,
  writeAuthority: 'UNKNOWN',
  biometricState: 'OFF',
  privacyStatus: null,
  logout: null,
});

const requesterSnapshot = (
  overrides: Partial<MobileRuntimeSnapshot> = {},
): MobileRuntimeSnapshot => ({
  ...signedOut(),
  phase: 'READY',
  online: true,
  principal: {
    protocolVersion: 2,
    schemaVersion: 1,
    companyId: '00000000-0000-4000-8000-000000000001',
    principalId: '00000000-0000-4000-8000-000000000002',
    email: 'requester@example.com',
    displayName: 'Requester',
    role: 'REQUESTER',
    assignedFacilityIds: ['00000000-0000-4000-8000-000000000004'],
    authzVersion: 7,
    issuedAt: '2026-08-05T09:00:00.000Z',
  },
  activeFacility: { id: '00000000-0000-4000-8000-000000000004', name: 'Vessel B' },
  facilitySelection: {
    status: 'SELECTED', selectedFacilityId: '00000000-0000-4000-8000-000000000004',
    pendingFacilityId: null, revision: 2,
  },
  assignedProjectionState: 'CURRENT',
  ...overrides,
});

const technicianWork = (): MobileRuntimeSnapshot['workItems'][number] => ({
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  localId: '00000000-0000-4000-8000-000000000010',
  workOrderId: '00000000-0000-4000-8000-000000000010',
  baseVersion: '1',
  title: 'Inspect emergency bilge pump',
  assetName: 'Bilge pump BP-04',
  checklistItems: [],
  meteredPartId: null,
  meterExpectedVersion: null,
  updatedAt: '2026-08-30T09:00:00.000Z',
});

const terminalReceipt = (): NonNullable<MobileRuntimeSnapshot['terminalWorkReceipt']> => ({
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  authorizationRevision: 'wire-revision-a',
  facilityId: '00000000-0000-4000-8000-000000000003',
  localId: '00000000-0000-4000-8000-000000000010',
  workOrderId: '00000000-0000-4000-8000-000000000010',
  correctionForOperationId: null,
  batchId: '00000000-0000-4000-8000-000000000011',
  schemaVersion: 1,
  createdAt: '2026-08-30T09:00:00.000Z',
});

const technicianSnapshot = (
  overrides: Partial<MobileRuntimeSnapshot> = {},
): MobileRuntimeSnapshot => {
  const work = technicianWork();
  return {
    ...signedOut(),
    phase: 'READY',
    online: true,
    principal: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      email: 'tech@example.com',
      displayName: 'Technician',
      role: 'TECHNICIAN',
      assignedFacilityIds: ['00000000-0000-4000-8000-000000000003'],
      authzVersion: 7,
      issuedAt: '2026-08-05T09:00:00.000Z',
    },
    activeFacility: { id: work.facilityId, name: 'Vessel A' },
    facilitySelection: {
      status: 'SELECTED',
      selectedFacilityId: work.facilityId,
      pendingFacilityId: null,
      revision: 1,
    },
    workItems: [work],
    selectedWorkLocalId: work.localId,
    cachedWork: work,
    assignedProjectionState: 'CURRENT',
    onlineSyncState: 'COMPLETE',
    onlineStage: 'COMPLETE',
    onlineAttemptId: null,
    accountAccess: {
      state: 'ACTIVE',
      mode: 'FULL',
      checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
    leaseState: 'VALID',
    leaseExpiresAt: '2026-09-01T00:00:00.000Z',
    lastSuccessfulSync: '2026-08-30T09:00:00.000Z',
    ...overrides,
  };
};

beforeEach(async () => {
  mockSnapshot = signedOut();
  mockRuntimeInstance = Object.create(mockRuntime) as typeof mockRuntime;
  mockRuntimeListeners.clear();
  jest.clearAllMocks();
  mockNotificationReceived = null;
  mockNotificationResponse = null;
  mockLinkListener = null;
  mockInitialUrl = null;
  mockPushDeliveryDisabled = false;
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

test('sign-in supports autofill, keyboard continuation and reversible password visibility', async () => {
  const focusInput = jest.fn();
  const view = render(<MobileSignIn focusInput={focusInput} />);
  expect(view.getByTestId('sign-in-identifier').props.autoComplete).toBe('username');
  expect(view.getByTestId('sign-in-password').props.textContentType).toBe('password');
  expect(view.getByTestId('sign-in-workspace').props.importantForAutofill).toBe('no');
  fireEvent(view.getByTestId('sign-in-workspace'), 'submitEditing');
  expect(focusInput).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('sign-in-password').props.secureTextEntry).toBe(true);
  fireEvent.press(view.getByTestId('sign-in-password-visibility'));
  expect(view.getByTestId('sign-in-password').props.secureTextEntry).toBe(false);
  fireEvent.press(view.getByTestId('sign-in-password-visibility'));
  expect(view.getByTestId('sign-in-password').props.secureTextEntry).toBe(true);
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), '  acme-fleet  ');
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), '  tech@example.com  ');
  fireEvent.changeText(view.getByTestId('sign-in-password'), '  private-password  ');
  await act(async () => { fireEvent(view.getByTestId('sign-in-password'), 'submitEditing'); });
  expect(mockRuntime.signIn).toHaveBeenCalledWith({
    workspace: 'acme-fleet', identifier: 'tech@example.com', password: '  private-password  ',
  });
});

test('sign-in exposes connectivity only for the exact safe transport code', () => {
  mockSnapshot = { ...signedOut(), errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE' };
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-error').props.children).toBe(i18n.t('runtime.signIn.connectionFailed'));
  mockSnapshot = { ...signedOut(), errorCode: 'unknown-workspace-private-detail' };
  view.rerender(<MobileSignIn />);
  expect(view.getByTestId('sign-in-error').props.children).toBe(i18n.t('errors.signInFailed'));
  expect(view.queryByText('unknown-workspace-private-detail')).toBeNull();
});

test('the facility summary counts agree in number', () => {
  const en = i18n.getFixedT('en');
  expect(en('field.work.approvalsCount', { count: 1 })).toBe('1 approval');
  expect(en('field.work.approvalsCount', { count: 2 })).toBe('2 approvals');
  expect(en('field.work.syncAttentionCount', { count: 1 })).toBe('1 sync item needs attention');
  expect(en('field.work.syncAttentionCount', { count: 0 })).toBe('0 sync items need attention');
  expect(en('field.work.operationalSummary', { approvals: '1 approval', sync: '0 sync items need attention', stock: 0 }))
    .toBe('1 approval · 0 sync items need attention · 0 out of stock');
});

test.each(['MOBILE_AUTH_RATE_LIMITED', 'MOBILE_RATE_LIMITED'])('sign-in shows a distinct rate-limit message for %s', (errorCode) => {
  mockSnapshot = { ...signedOut(), errorCode };
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-error').props.children).toBe(i18n.t('runtime.signIn.rateLimited'));
  expect(i18n.t('runtime.signIn.rateLimited')).not.toBe(i18n.t('errors.signInFailed'));
});

test('sign-in explains the device limit instead of the generic failure', () => {
  mockSnapshot = { ...signedOut(), errorCode: 'MOBILE_DEVICE_LIMIT_REACHED' };
  const view = render(<MobileSignIn />);
  expect(view.getByTestId('sign-in-error').props.children).toBe(i18n.t('runtime.signIn.deviceLimit'));
  expect(i18n.t('runtime.signIn.deviceLimit')).toMatch(/2 devices/);
});

test('sign-in catches rejected runtime calls without leaking the exception or retrying automatically', async () => {
  mockRuntime.signIn.mockRejectedValueOnce(new Error('private-credential-detail') as never);
  const view = render(<MobileSignIn />);
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'acme-fleet');
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'tech@example.com');
  fireEvent.changeText(view.getByTestId('sign-in-password'), 'private-password');
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-submit')); });
  expect(view.getByTestId('sign-in-error').props.children).toBe(i18n.t('errors.signInFailed'));
  expect(view.queryByText('private-credential-detail')).toBeNull();
  expect(mockRuntime.signIn).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('sign-in-submit').props.accessibilityState.disabled).toBe(false);
});

test.each([
  ['ASSIGNED_WORK_UNAVAILABLE', 'assigned-work-unavailable', 'Assigned work unavailable'],
  ['READY', 'assigned-work-list-empty', 'No work is assigned to this facility.'],
  ['OFFLINE_NO_CACHE', 'assigned-work-list-stale', 'Assigned work could not be refreshed. Reconnect before relying on this list.'],
] as const)('production My Work renders honest %s state inside the global vault boundary', async (phase, testID, text) => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  mockSnapshot = phase === 'READY' ? {
    ...signedOut(),
    phase,
    lastSuccessfulSync: '2026-08-30T09:00:00.000Z',
    assignedProjectionState: 'CURRENT',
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

test.each(['STARTING', 'UNLOCKING'] as const)('production My Work keeps INITIAL-like %s snapshots loading before unavailable', (phase) => {
  mockSnapshot = { ...signedOut(), phase };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-list-loading')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-unavailable')).toBeNull();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
});

test.each(['STARTING', 'UNLOCKING'] as const)('production My Work keeps %s loading when a blocked attempt has not reached a ready-like phase', (phase) => {
  mockSnapshot = {
    ...signedOut(), phase, onlineSyncState: 'BLOCKED', onlineStage: 'FACILITY_RESOLVE',
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-list-loading')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-runtime-error')).toBeNull();
  expect(view.queryByTestId('assigned-work-unavailable')).toBeNull();
});

test.each([
  ['RUNNING', 'CACHE_POST_LEASE', 'mobile-online-sync-state-running-stage-cache-post-lease'],
  ['FAILED', 'AUTHORIZATION_LOAD', 'mobile-online-sync-state-failed-stage-authorization-load'],
  ['BLOCKED', 'AUTHORIZATION_LOAD', 'mobile-online-sync-state-blocked-stage-authorization-load'],
] as const)('production My Work exposes bounded native sync diagnostics for %s/%s without sensitive values', (
  onlineSyncState,
  onlineStage,
  expectedTestID,
) => {
  const attemptId = 'opaque-attempt-id-must-not-leak';
  const errorCode = 'PRIVATE_ERROR_CODE_MUST_NOT_LEAK';
  mockSnapshot = {
    ...signedOut(), onlineSyncState, onlineStage, onlineAttemptId: attemptId, errorCode,
  };
  const { view } = renderWithQuery(<ProductionMyWork />);
  const marker = view.getByTestId(expectedTestID);

  expect(marker.props).toMatchObject({
    accessible: false,
    collapsable: false,
    pointerEvents: 'none',
  });
  expect(marker.props.style).toEqual(expect.objectContaining({
    height: 1, opacity: 0, position: 'absolute', width: 1,
  }));
  expect(marker.props.testID).not.toContain(attemptId);
  expect(marker.props.testID).not.toContain(errorCode);
  expect(JSON.stringify(marker.props)).not.toContain(attemptId);
  expect(JSON.stringify(marker.props)).not.toContain(errorCode);
});

test('keeps the bounded completion diagnostic native-visible without exposing a user surface', () => {
  mockSnapshot = {
    ...technicianSnapshot(),
  };
  const { view } = renderWithQuery(<ProductionMyWork />);
  const marker = view.getByTestId('mobile-online-sync-state-complete-stage-complete');

  expect(marker.props).toMatchObject({
    accessible: false,
    collapsable: false,
    pointerEvents: 'none',
  });
  expect(marker.props.style).toEqual(expect.objectContaining({
    height: 1, left: 0, opacity: 0.01, position: 'absolute', top: 0, width: 1,
  }));
});

test.each([
  ['missing principal', technicianSnapshot({ principal: null })],
  ['missing facility', technicianSnapshot({ activeFacility: null })],
  ['unavailable projection', technicianSnapshot({
    phase: 'ASSIGNED_WORK_UNAVAILABLE',
    assignedProjectionState: 'UNAVAILABLE',
    errorCode: 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE',
  })],
  ['stale completion', technicianSnapshot({ assignedProjectionState: 'STALE' })],
] as const)('keeps the completion diagnostic hidden for %s', (_state, snapshot) => {
  mockSnapshot = snapshot;
  const { view } = renderWithQuery(<ProductionMyWork />);
  const marker = view.getByTestId('mobile-online-sync-state-complete-stage-complete');

  expect(marker.props.style).toEqual(expect.objectContaining({
    height: 1, left: 0, opacity: 0, position: 'absolute', top: 0, width: 1,
  }));
});

test('production My Work exposes a generic runtime error with an accessible retry and no false empty state', async () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'ERROR',
    errorCode: 'MOBILE_INTERNAL_ERROR',
    assignedProjectionState: 'STALE',
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-runtime-error')).toBeOnTheScreen();
  expect(view.getByText('Data temporarily unavailable')).toBeOnTheScreen();
  expect(view.getByRole('button', { name: 'Retry' })).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();

  await act(async () => {
    fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  });
  expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1);
});

test('production My Work keeps assigned-work unavailability specific when the online attempt failed', () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'ASSIGNED_WORK_UNAVAILABLE',
    onlineSyncState: 'FAILED',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'UNAVAILABLE',
    errorCode: 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE',
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-unavailable')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-runtime-error')).toBeNull();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
});

test('production My Work keeps offline no-cache stale semantics when the online attempt failed', () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'OFFLINE_NO_CACHE',
    online: false,
    onlineSyncState: 'FAILED',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'STALE',
    errorCode: 'MOBILE_TRANSPORT_UNAVAILABLE',
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-list-stale')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-runtime-error')).toBeNull();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
});

test.each([
  ['ACCESS_DISABLED', 'runtime-authorization-blocked'],
  ['STALE_AUTHORIZATION', 'runtime-authorization-blocked'],
] as const)('production My Work keeps %s blocked when the online attempt failed', (phase, testID) => {
  mockSnapshot = {
    ...signedOut(), phase, onlineSyncState: 'FAILED', assignedProjectionState: 'UNAVAILABLE',
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId(testID)).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-runtime-error')).toBeNull();
});

test('production My Work keeps cached work visible when a generic BLOCKED attempt has stale projection data', () => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  const workOrderId = '00000000-0000-4000-8000-000000000010';
  mockSnapshot = {
    ...signedOut(),
    phase: 'READY',
    online: true,
    onlineSyncState: 'BLOCKED',
    onlineStage: 'AUTHORIZATION_LOAD',
    assignedProjectionState: 'STALE',
    workItems: [{
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      authzVersion: 7,
      facilityId,
      localId: workOrderId,
      workOrderId,
      baseVersion: '1',
      title: 'Inspect emergency bilge pump',
      assetName: 'Bilge pump BP-04',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-30T09:00:00.000Z',
    }],
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('mobile-online-sync-state-blocked-stage-authorization-load')).toBeOnTheScreen();
  expect(view.getByTestId('assigned-work-runtime-error')).toBeOnTheScreen();
  expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
  expect(view.getByTestId(`assigned-work-item-${workOrderId}`)).toBeOnTheScreen();
  expect(view.getByText('Inspect emergency bilge pump')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
});

test('production My Work exposes a retry error for an empty generic BLOCKED attempt', () => {
  mockSnapshot = {
    ...signedOut(),
    phase: 'READY',
    online: true,
    onlineSyncState: 'BLOCKED',
    onlineStage: 'FACILITY_RESOLVE',
    assignedProjectionState: 'UNCONFIRMED',
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('mobile-online-sync-state-blocked-stage-facility-resolve')).toBeOnTheScreen();
  expect(view.getByTestId('assigned-work-runtime-error')).toBeOnTheScreen();
  expect(view.getByRole('button', { name: 'Retry' })).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
  expect(view.queryByTestId('assigned-work-list-loading')).toBeNull();
});

test('production My Work keeps an online empty view in loading until its first projection is authoritative', () => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  mockSnapshot = {
    ...signedOut(),
    phase: 'READY',
    online: true,
    onlineSyncState: 'RUNNING',
    onlineStage: 'FACILITY_RESOLVE',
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
    assignedProjectionState: 'UNCONFIRMED',
    lastSuccessfulSync: null,
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-list-loading')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
  expect(view.queryByText('No work is assigned to this facility.')).toBeNull();
});

test('production My Work does not reuse facility A sync authority for a fresh empty facility B view', () => {
  const facilityA = '00000000-0000-4000-8000-000000000003';
  const facilityB = '00000000-0000-4000-8000-000000000004';
  const syncedAtA = '2026-08-30T09:00:00.000Z';
  const principal = {
    protocolVersion: 2, schemaVersion: 1,
    companyId: '00000000-0000-4000-8000-000000000001',
    principalId: '00000000-0000-4000-8000-000000000002',
    email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN' as const,
    assignedFacilityIds: [facilityA, facilityB], authzVersion: 7,
    issuedAt: '2026-08-05T09:00:00.000Z',
  };
  const activeFacility = (id: string) => ({ id, name: id === facilityA ? 'Vessel A' : 'Vessel B' });
  const selection = (id: string, revision: number) => ({
    status: 'SELECTED' as const, selectedFacilityId: id, pendingFacilityId: null, revision,
  });
  mockSnapshot = {
    ...signedOut(), phase: 'READY', online: true, principal,
    activeFacility: activeFacility(facilityA), facilitySelection: selection(facilityA, 1),
    assignedProjectionState: 'CURRENT',
    lastSuccessfulSync: syncedAtA,
  };
  const { element, view } = renderWithQuery(<ProductionMyWork />);
  expect(view.getByTestId('assigned-work-list-empty')).toBeOnTheScreen();

  mockSnapshot = {
    ...mockSnapshot,
    activeFacility: activeFacility(facilityB), facilitySelection: selection(facilityB, 2),
    workItems: [], assignedProjectionState: 'UNCONFIRMED', lastSuccessfulSync: syncedAtA,
    onlineSyncState: 'RUNNING', onlineStage: 'FACILITY_RESOLVE',
  };
  view.rerender(element(<ProductionMyWork />));

  expect(view.getByTestId('assigned-work-list-loading')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
  expect(view.queryByText('No work is assigned to this facility.')).toBeNull();
});

test('production My Work shows an authoritative synced empty view as empty', () => {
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
    activeFacility: { id: facilityId, name: 'Vessel A' },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
    assignedProjectionState: 'CURRENT',
    lastSuccessfulSync: '2026-08-30T09:00:00.000Z',
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-list-empty')).toBeOnTheScreen();
  expect(view.getByText('No work is assigned to this facility.')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-loading')).toBeNull();
});

test.each(['OFFLINE_READY', 'OFFLINE_NO_CACHE'] as const)(
  'production My Work does not spin or infer an empty view after an offline facility switch with no cache (%s)',
  (phase) => {
    const facilityA = '00000000-0000-4000-8000-000000000003';
    const facilityB = '00000000-0000-4000-8000-000000000004';
    const previousSync = '2026-08-30T09:00:00.000Z';
    mockSnapshot = {
      ...requesterSnapshot(),
      phase,
      online: false,
      principal: {
        ...requesterSnapshot().principal!,
        role: 'TECHNICIAN',
        assignedFacilityIds: [facilityA, facilityB],
      },
      activeFacility: { id: facilityB, name: 'Vessel B' },
      facilitySelection: {
        status: 'SELECTED', selectedFacilityId: facilityB, pendingFacilityId: null, revision: 2,
      },
      assignedProjectionState: 'UNAVAILABLE',
      lastSuccessfulSync: previousSync,
      workItems: [],
    };
    const { view } = renderWithQuery(<ProductionMyWork />);

    expect(view.queryByTestId('assigned-work-list-loading')).toBeNull();
    expect(view.getByTestId('assigned-work-list-stale')).toBeOnTheScreen();
    expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
    expect(view.queryByTestId('request-composer')).toBeNull();
    expect(view.queryByTestId('requests')).toBeNull();
    if (phase === 'OFFLINE_READY') {
      expect(view.getByTestId('offline-cached-work-label')).toBeOnTheScreen();
    } else {
      expect(view.queryByTestId('offline-cached-work-label')).toBeNull();
    }
  },
);

test('production My Work keeps cached technician work visibly stale after an offline facility switch', () => {
  const facilityA = '00000000-0000-4000-8000-000000000003';
  const facilityB = '00000000-0000-4000-8000-000000000004';
  const workOrderId = '00000000-0000-4000-8000-000000000010';
  mockSnapshot = {
    ...requesterSnapshot(),
    phase: 'OFFLINE_READY',
    online: false,
    principal: {
      ...requesterSnapshot().principal!,
      role: 'TECHNICIAN',
      assignedFacilityIds: [facilityA, facilityB],
    },
    activeFacility: { id: facilityB, name: 'Vessel B' },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityB, pendingFacilityId: null, revision: 2,
    },
    assignedProjectionState: 'STALE',
    lastSuccessfulSync: '2026-08-30T09:00:00.000Z',
    workItems: [{
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      authzVersion: 7,
      facilityId: facilityB,
      localId: workOrderId,
      workOrderId,
      baseVersion: '1',
      title: 'Inspect emergency bilge pump',
      assetName: 'Bilge pump BP-04',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-30T09:00:00.000Z',
    }],
  };
  const recheck = jest.fn(async () => undefined);
  const { view } = renderWithQuery(<ConnectivityRecheckContext.Provider value={recheck}><ProductionMyWork /></ConnectivityRecheckContext.Provider>);

  expect(view.getByTestId('offline-cached-work-label')).toBeOnTheScreen();
  // The offline banner can re-probe by hand: a stale offline state no longer needs a force-quit.
  fireEvent.press(view.getByTestId('offline-check-connection'));
  expect(recheck).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
  expect(view.getByTestId(`assigned-work-item-${workOrderId}`)).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
  expect(view.queryByTestId('request-composer')).toBeNull();
  expect(view.queryByTestId('requests')).toBeNull();
});

test.each(['READY', 'OFFLINE_READY', 'OFFLINE_NO_CACHE'] as const)(
  'production My Work keeps a nonblocked offline REQUESTER on the offline WorkBoard (%s)',
  (phase) => {
    mockSnapshot = requesterSnapshot({
      phase,
      online: false,
      onlineSyncState: 'IDLE',
      onlineStage: null,
      assignedProjectionState: 'UNAVAILABLE',
      accountAccess: {
        state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
        dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
        support: { email: null, url: null },
      },
      accountAccessRevision: 'a'.repeat(64),
      writeAuthority: 'FULL',
    });
    const { view } = renderWithQuery(<ProductionMyWork />);

    // The composer moved to the request/new screen; the board itself only tracks requests.
    expect(view.queryByTestId('request-composer')).toBeNull();
    expect(view.getByTestId('requests-loading')).toBeOnTheScreen();
    expect(view.queryByTestId('assigned-work-list')).toBeNull();
    expect(view.queryByTestId('assigned-work-list-loading')).toBeNull();
    expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
    expect(view.queryByTestId('assigned-work-list-stale')).toBeNull();
    expect(view.queryByTestId('assigned-work-runtime-error')).toBeNull();
    expect(view.queryByTestId('runtime-authorization-blocked')).toBeNull();
  },
);

test('the request composer states that creation needs a connection and cannot be submitted offline', () => {
  mockSnapshot = requesterSnapshot({
    phase: 'OFFLINE_READY',
    online: false,
    accountAccess: {
      state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
  });
  const { view } = renderWithQuery(<RequestComposer />);
  expect(view.getByText('Request creation requires a connection in this protocol version. Nothing will be queued silently.')).toBeOnTheScreen();
  expect(view.getByTestId('request-submit')).toBeDisabled();
});

test('a request started from an asset names that asset, sends its id, and drops an id that is not a UUID', async () => {
  mockSnapshot = requesterSnapshot({
    accountAccess: {
      state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
  });
  mockRuntime.field.createRequest.mockReset().mockResolvedValue({ id: 'server-request-asset' });
  const assetId = '00000000-0000-4000-8000-000000000010';
  const submit = async (view: ReturnType<typeof renderWithQuery>['view']) => {
    fireEvent.changeText(view.getByTestId('request-title'), 'Pump leak');
    fireEvent.changeText(view.getByTestId('request-description'), 'Leak near the aft seal');
    fireEvent.press(view.getByTestId('request-submit'));
    await waitFor(() => expect(mockRuntime.field.createRequest).toHaveBeenCalled());
  };

  const linked = renderWithQuery(<RequestComposer assetId={assetId} assetName="Bilge pump" />);
  expect(linked.view.getByTestId('request-asset')).toHaveTextContent('For asset: Bilge pump');
  await submit(linked.view);
  expect(mockRuntime.field.createRequest.mock.calls[0]![0]).toEqual(expect.objectContaining({ assetId }));
  linked.view.unmount();

  mockRuntime.field.createRequest.mockClear();
  const unlinked = renderWithQuery(<RequestComposer assetId="not-a-uuid" assetName="Bilge pump" />);
  expect(unlinked.view.queryByTestId('request-asset')).toBeNull();
  await submit(unlinked.view);
  expect(mockRuntime.field.createRequest.mock.calls[0]![0]).toEqual(expect.objectContaining({ assetId: null }));
});

test.each([
  ['ACCESS_DISABLED', 'BLOCKED', 'runtime-authorization-blocked'],
  ['STALE_AUTHORIZATION', 'FAILED', 'runtime-authorization-blocked'],
] as const)(
  'production My Work does not let a REQUESTER bypass %s with WorkBoard',
  (phase, onlineSyncState, expectedTestID) => {
    mockSnapshot = requesterSnapshot({
      phase,
      onlineSyncState,
      onlineStage: 'AUTHORIZATION_LOAD',
      assignedProjectionState: 'UNAVAILABLE',
    });
    const { view } = renderWithQuery(<ProductionMyWork />);

    expect(view.getByTestId(expectedTestID)).toBeOnTheScreen();
    expect(view.queryByTestId('assigned-work-runtime-error')).toBeNull();
    expect(view.queryByTestId('request-composer')).toBeNull();
    expect(view.queryByTestId('request-read-only')).toBeNull();
    expect(view.queryByTestId('requests')).toBeNull();
  },
);

test.each(['FAILED', 'BLOCKED'] as const)(
  'production My Work does not let a REQUESTER bypass generic %s with WorkBoard',
  (onlineSyncState) => {
    mockSnapshot = requesterSnapshot({
      phase: 'READY',
      onlineSyncState,
      onlineStage: 'ASSIGNED_PULL',
      assignedProjectionState: 'UNAVAILABLE',
    });
    const { view } = renderWithQuery(<ProductionMyWork />);

    expect(view.getByTestId('assigned-work-runtime-error')).toBeOnTheScreen();
    expect(view.getByRole('button', { name: 'Retry' })).toBeOnTheScreen();
    expect(view.queryByTestId('request-composer')).toBeNull();
    expect(view.queryByTestId('request-read-only')).toBeNull();
    expect(view.queryByTestId('requests')).toBeNull();
  },
);

test('production My Work does not let a REQUESTER bypass online reconciliation loading with WorkBoard', () => {
  mockSnapshot = requesterSnapshot({
    phase: 'READY',
    onlineSyncState: 'RUNNING',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'LOADING',
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-list-loading')).toBeOnTheScreen();
  expect(view.queryByTestId('request-composer')).toBeNull();
  expect(view.queryByTestId('request-read-only')).toBeNull();
  expect(view.queryByTestId('requests')).toBeNull();
});

test('production My Work does not let a REQUESTER bypass assigned-work unavailability with WorkBoard', () => {
  mockSnapshot = requesterSnapshot({
    phase: 'READY',
    onlineSyncState: 'COMPLETE',
    onlineStage: 'COMPLETE',
    assignedProjectionState: 'UNAVAILABLE',
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-unavailable')).toBeOnTheScreen();
  expect(view.queryByTestId('request-composer')).toBeNull();
  expect(view.queryByTestId('request-read-only')).toBeNull();
  expect(view.queryByTestId('requests')).toBeNull();
});

test.each([
  ['READY', true, 'RUNNING', 'LOADING', 'assigned-work-list-loading'],
  ['READY', true, 'RUNNING', 'UNCONFIRMED', 'assigned-work-list-loading'],
  ['READY', true, 'CANCELLED_STALE', 'STALE', 'assigned-work-retained-stale'],
  ['OFFLINE_READY', true, 'RUNNING', 'LOADING', 'assigned-work-list-loading'],
  ['OFFLINE_READY', true, 'COMPLETE', 'STALE', 'assigned-work-retained-stale'],
  ['READY', true, 'COMPLETE', undefined, 'assigned-work-retained-stale'],
] as const)(
  'production My Work fails closed for a REQUESTER retained same-scope work item during %s/%s/%s/%s transition',
  (phase, online, onlineSyncState, assignedProjectionState, boundedStateTestID) => {
    const work = { ...technicianWork(), facilityId: '00000000-0000-4000-8000-000000000004' };
    const snapshotOverrides: Partial<MobileRuntimeSnapshot> = {
      phase,
      online,
      onlineSyncState,
      onlineStage: 'ASSIGNED_PULL',
      workItems: [work],
      selectedWorkLocalId: work.localId,
      cachedWork: work,
    };
    if (assignedProjectionState !== undefined) snapshotOverrides.assignedProjectionState = assignedProjectionState;
    mockSnapshot = requesterSnapshot(snapshotOverrides);
    if (assignedProjectionState === undefined) delete mockSnapshot.assignedProjectionState;
    const { view } = renderWithQuery(<ProductionMyWork />);

    expect(view.getByTestId(boundedStateTestID)).toBeOnTheScreen();
    expect(view.queryByTestId('assigned-work-list')).toBeNull();
    expect(view.queryByTestId(`assigned-work-item-${work.workOrderId}`)).toBeNull();
    expect(view.queryByText(work.title)).toBeNull();
    expect(view.queryByText(work.assetName)).toBeNull();
    expect(view.queryByLabelText(`${work.title}, ${work.assetName}`)).toBeNull();
    expect(mockRuntime.selectWork).not.toHaveBeenCalled();
    expect(mockRuntime.field.getWorkOrder).not.toHaveBeenCalled();
  },
);

test('production My Work lets a REQUESTER use WorkBoard only in an online current projection', () => {
  mockSnapshot = requesterSnapshot({
    accountAccess: {
      state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
    phase: 'READY',
    online: true,
    onlineSyncState: 'COMPLETE',
    onlineStage: 'COMPLETE',
    assignedProjectionState: 'CURRENT',
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.queryByTestId('request-composer')).toBeNull();
  expect(view.getByTestId('requests-loading')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list')).toBeNull();
});

test('production My Work leaves an actual assigned work list visible', () => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  const workOrderId = '00000000-0000-4000-8000-000000000010';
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
    activeFacility: { id: facilityId, name: 'Vessel A' },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
    assignedProjectionState: 'CURRENT',
    workItems: [{
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      authzVersion: 7,
      facilityId,
      localId: workOrderId,
      workOrderId,
      baseVersion: '1',
      title: 'Inspect emergency bilge pump',
      assetName: 'Bilge pump BP-04',
      checklistItems: [],
      meteredPartId: null,
      meterExpectedVersion: null,
      updatedAt: '2026-08-30T09:00:00.000Z',
    }],
    selectedWorkLocalId: null,
    lastSuccessfulSync: null,
  };
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
  expect(view.getByTestId(`assigned-work-item-${workOrderId}`)).toBeOnTheScreen();
  expect(view.getByText('Inspect emergency bilge pump')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
});

test.each([
  ['READY', true, 'CURRENT'],
  ['OFFLINE_READY', false, 'STALE'],
] as const)('production My Work exposes an exact terminal receipt without assigned rows in safe %s scope', (
  phase,
  online,
  assignedProjectionState,
) => {
  mockSnapshot = technicianSnapshot({
    phase,
    online,
    assignedProjectionState,
    workItems: [],
    selectedWorkLocalId: null,
    cachedWork: null,
    draft: null,
    terminalWorkReceipt: terminalReceipt(),
    errorCode: null,
    onlineSyncState: 'COMPLETE',
    onlineStage: 'COMPLETE',
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('sync-center')).toBeOnTheScreen();
  expect(view.getByTestId('receipt-applied-work')).toBeOnTheScreen();
  expect(view.getByText('Saved to server')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-list')).toBeNull();
  expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();
  expect(view.queryByTestId('assigned-work-list-stale')).toBeNull();
  expect(view.queryByText('Inspect emergency bilge pump')).toBeNull();
  expect(mockRuntime.field.getWorkOrder).not.toHaveBeenCalled();
});

test.each([
  ['requester', requesterSnapshot({ terminalWorkReceipt: terminalReceipt() })],
  ['loading', technicianSnapshot({
    terminalWorkReceipt: terminalReceipt(),
    onlineSyncState: 'RUNNING', onlineStage: 'ASSIGNED_PULL', assignedProjectionState: 'LOADING',
    workItems: [], selectedWorkLocalId: null, cachedWork: null, draft: null,
  })],
  ['unavailable', technicianSnapshot({
    terminalWorkReceipt: terminalReceipt(), assignedProjectionState: 'UNAVAILABLE',
    workItems: [], selectedWorkLocalId: null, cachedWork: null, draft: null,
  })],
  ['stale-security', technicianSnapshot({
    terminalWorkReceipt: terminalReceipt(), assignedProjectionState: 'STALE',
    workItems: [], selectedWorkLocalId: null, cachedWork: null, draft: null,
  })],
  ['foreign-scope', technicianSnapshot({
    terminalWorkReceipt: { ...terminalReceipt(), facilityId: '00000000-0000-4000-8000-000000000004' },
    workItems: [], selectedWorkLocalId: null, cachedWork: null, draft: null,
  })],
  ['blocked', technicianSnapshot({
    terminalWorkReceipt: terminalReceipt(), phase: 'ACCESS_DISABLED', writeAuthority: 'FROZEN',
    workItems: [], selectedWorkLocalId: null, cachedWork: null, draft: null,
  })],
  ['error', technicianSnapshot({
    terminalWorkReceipt: terminalReceipt(), phase: 'ERROR', errorCode: 'MOBILE_INTERNAL_ERROR',
    workItems: [], selectedWorkLocalId: null, cachedWork: null, draft: null,
  })],
] as const)('production My Work hides a terminal receipt for %s state and never mounts execution surfaces', (_state, snapshot) => {
  mockSnapshot = snapshot;
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.queryByTestId('receipt-applied-work')).toBeNull();
  expect(view.queryByTestId('sync-center')).toBeNull();
  expect(view.queryByTestId('assigned-work-list')).toBeNull();
  expect(view.queryByText('Inspect emergency bilge pump')).toBeNull();
  expect(mockRuntime.field.getWorkOrder).not.toHaveBeenCalled();
});

test.each([
  ['ASSIGNED_WORK_UNAVAILABLE', 'FAILED', 'assigned-work-unavailable'],
  ['READY', 'COMPLETE', 'assigned-work-unavailable'],
  ['READY', 'FAILED', 'assigned-work-runtime-error'],
] as const)(
  'production My Work keeps retained assigned work unavailable and read-only for %s/%s',
  async (phase, onlineSyncState, unavailableTestID) => {
    mockSnapshot = technicianSnapshot({
      phase,
      online: true,
      onlineSyncState,
      onlineStage: 'ASSIGNED_PULL',
      assignedProjectionState: 'UNAVAILABLE',
      errorCode: onlineSyncState === 'FAILED' ? 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE' : null,
    });
    const { view } = renderWithQuery(<ProductionMyWork />);

    expect(view.getByTestId(unavailableTestID)).toBeOnTheScreen();
    expect(view.getByTestId('assigned-work-retained-stale')).toBeOnTheScreen();
    expect(view.queryByTestId('assigned-work-list')).toBeNull();
    expect(view.queryByTestId('assigned-work-list-loading')).toBeNull();
    expect(view.queryByTestId('assigned-work-list-empty')).toBeNull();

    expect(view.getByTestId('work-detail')).toBeOnTheScreen();
    expect(view.getByTestId('work-read-only')).toBeOnTheScreen();
    expect(view.queryByTestId('start-work')).toBeNull();
    fireEvent.press(view.getByTestId('assigned-work-browse'));
    expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
    expect(view.queryByTestId('work-detail')).toBeNull();
    await act(async () => fireEvent.press(view.getByTestId('assigned-work-item-00000000-0000-4000-8000-000000000010')));
    expect(view.getByTestId('work-read-only')).toBeOnTheScreen();
    expect(view.queryByTestId('start-work')).toBeNull();
  },
);

test('production My Work enables an authorized technician runner only for online READY/CURRENT authority', () => {
  mockSnapshot = technicianSnapshot();
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.queryByTestId('assigned-work-retained-stale')).toBeNull();
  expect(view.getByTestId('work-detail')).toBeOnTheScreen();
  expect(view.getByTestId('start-work')).toBeOnTheScreen();
  expect(view.queryByTestId('work-read-only')).toBeNull();
  expect(view.queryByTestId('work-read-only-detail')).toBeNull();
});

test.each(['LOADING', 'UNCONFIRMED'] as const)(
  'production My Work does not call the cached list stale while a normal online flight is %s',
  (assignedProjectionState) => {
    mockSnapshot = technicianSnapshot({
      phase: 'READY',
      online: true,
      onlineSyncState: 'RUNNING',
      onlineStage: 'ASSIGNED_PULL',
      assignedProjectionState,
    });
    const { view } = renderWithQuery(<ProductionMyWork />);

    expect(view.queryByTestId('assigned-work-retained-stale')).toBeNull();
    expect(view.queryByText('Local copy may be stale')).toBeNull();
    // The cached work stays on screen throughout the flight.
    expect(view.getByTestId('work-navigation-surface')).toBeOnTheScreen();
  },
);

test.each([
  ['a COMPLETE flight left the projection STALE', { onlineSyncState: 'COMPLETE', assignedProjectionState: 'STALE' }],
  ['the flight FAILED', { onlineSyncState: 'FAILED', assignedProjectionState: 'STALE', errorCode: 'MOBILE_ONLINE_FAILED' }],
  ['the projection is UNAVAILABLE', { onlineSyncState: 'COMPLETE', assignedProjectionState: 'UNAVAILABLE' }],
  ['a flight is cancelled stale', { onlineSyncState: 'CANCELLED_STALE', assignedProjectionState: 'STALE' }],
] as const)('production My Work still warns the cached list is stale when %s', (_case, patch) => {
  mockSnapshot = technicianSnapshot({ phase: 'READY', online: true, onlineStage: 'ASSIGNED_PULL', ...patch });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-retained-stale')).toBeOnTheScreen();
  expect(view.getByText('Local copy may be stale')).toBeOnTheScreen();
});

test('production My Work shows the offline cached-work notice, not a running flight, while offline', () => {
  mockSnapshot = technicianSnapshot({
    phase: 'OFFLINE_READY',
    online: false,
    onlineSyncState: 'FAILED',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'STALE',
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('offline-cached-work-label')).toBeOnTheScreen();
});

test('production My Work preserves offline execution only for a valid OFFLINE_READY lease', () => {
  mockSnapshot = technicianSnapshot({
    phase: 'OFFLINE_READY',
    online: false,
    onlineSyncState: 'FAILED',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'STALE',
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('offline-cached-work-label')).toBeOnTheScreen();
  expect(view.getByTestId('work-detail')).toBeOnTheScreen();
  expect(view.getByTestId('start-work')).toBeOnTheScreen();
  expect(view.queryByTestId('work-read-only')).toBeNull();
});

test('production My Work makes offline retained work read-only when the device lease is no longer valid', () => {
  mockSnapshot = technicianSnapshot({
    phase: 'OFFLINE_READY',
    online: false,
    onlineSyncState: 'FAILED',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'STALE',
    leaseState: 'EXPIRED',
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('work-detail')).toBeOnTheScreen();
  expect(view.getByTestId('work-read-only')).toBeOnTheScreen();
  expect(view.queryByTestId('start-work')).toBeNull();
});

test('production My Work does not expose retained unavailable assigned work to a REQUESTER', () => {
  const work = { ...technicianWork(), facilityId: '00000000-0000-4000-8000-000000000004' };
  mockSnapshot = requesterSnapshot({
    phase: 'ASSIGNED_WORK_UNAVAILABLE',
    online: true,
    onlineSyncState: 'FAILED',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'UNAVAILABLE',
    errorCode: 'ASSIGNED_WORK_PROJECTION_UNAVAILABLE',
    workItems: [work],
    selectedWorkLocalId: work.localId,
    cachedWork: work,
  });
  const { view } = renderWithQuery(<ProductionMyWork />);

  expect(view.getByTestId('assigned-work-unavailable')).toBeOnTheScreen();
  expect(view.queryByTestId('assigned-work-runtime-error')).toBeNull();
  expect(view.queryByTestId('assigned-work-retained-stale')).toBeNull();
  expect(view.queryByTestId('assigned-work-list')).toBeNull();
  expect(view.queryByTestId('assigned-work-card')).toBeNull();
  expect(view.queryByTestId('request-composer')).toBeNull();
  expect(view.queryByTestId('requests')).toBeNull();
  expect(view.queryByText('Inspect emergency bilge pump')).toBeNull();
});

test('production My Work does not fetch hidden selected work details for a REQUESTER retained-unavailable snapshot', async () => {
  const facilityId = '00000000-0000-4000-8000-000000000004';
  const work = { ...technicianWork(), facilityId };
  mockSnapshot = requesterSnapshot({
    phase: 'ASSIGNED_WORK_UNAVAILABLE',
    online: true,
    onlineSyncState: 'FAILED',
    onlineStage: 'ASSIGNED_PULL',
    assignedProjectionState: 'UNAVAILABLE',
    activeFacility: {
      id: facilityId,
      name: 'Vessel B',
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
    workItems: [work],
    selectedWorkLocalId: work.localId,
    cachedWork: work,
  });
  renderWithQuery(<ProductionMyWork />);

  await act(async () => { await Promise.resolve(); });
  expect(mockRuntime.field.getWorkOrder).not.toHaveBeenCalled();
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
  fireEvent.press(view.getByTestId('request-submit'));
  await waitFor(() => expect(view.getByTestId('request-title-error')).toHaveTextContent('Title required'));
  expect(view.getByTestId('request-description-error')).toHaveTextContent('Description required');
  expect(mockRuntime.field.createRequest).not.toHaveBeenCalled();
  fireEvent.changeText(view.getByTestId('request-title'), 'Pump leak');
  fireEvent.changeText(view.getByTestId('request-description'), 'Leak near the aft seal');

  fireEvent.press(view.getByTestId('request-submit'));
  await waitFor(() => expect(mockRuntime.field.createRequest).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(view.getByText('The request was not created. Review the connection and try again.')).toBeOnTheScreen());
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


test('browsing assigned work preserves the mounted draft during an in-flight local save', async () => {
  mockSnapshot = technicianSnapshot();
  let completeSave!: () => void;
  mockRuntime.persistDraft.mockImplementationOnce(() => new Promise<void>((resolve) => { completeSave = resolve; }));
  const { view } = renderWithQuery(<ProductionMyWork />);
  expect(view.queryByTestId('assigned-work-list')).toBeNull();
  await act(async () => fireEvent.press(view.getByTestId('start-work')));
  expect(mockRuntime.persistDraft).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('work-runner')).toBeOnTheScreen();
  fireEvent.press(view.getByTestId('assigned-work-browse'));
  expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
  expect(view.queryByTestId('work-runner')).toBeNull();
  await act(async () => fireEvent.press(view.getByTestId(`assigned-work-item-${technicianWork().workOrderId}`)));
  expect(view.getByTestId('work-runner')).toBeOnTheScreen();
  expect(view.queryByTestId('start-work')).toBeNull();
  expect(mockRuntime.selectWork).not.toHaveBeenCalled();
  expect(mockRuntime.persistDraft).toHaveBeenCalledTimes(1);
  await act(async () => completeSave());
  expect(view.getByTestId('work-runner')).toBeOnTheScreen();
});

test('a changed selected scope resets browsing and opens only that work session', async () => {
  mockSnapshot = technicianSnapshot();
  const { element, view } = renderWithQuery(<ProductionMyWork />);
  fireEvent.press(view.getByTestId('assigned-work-browse'));
  expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
  const next = { ...technicianWork(), localId: '00000000-0000-4000-8000-000000000099',
    workOrderId: '00000000-0000-4000-8000-000000000099', title: 'Second assigned work' };
  mockSnapshot = technicianSnapshot({ workItems: [next], cachedWork: next, selectedWorkLocalId: next.localId });
  view.rerender(element(<ProductionMyWork />));
  expect(view.queryByTestId('assigned-work-list')).toBeNull();
  expect(view.getByTestId('work-detail')).toHaveTextContent(/Second assigned work/);
  expect(view.queryByText('Inspect emergency bilge pump')).toBeNull();
});


test.each(['success', 'failure'] as const)('browse cannot delete a confirmed camera capture during %s protection', async (outcome) => {
  mockSnapshot = technicianSnapshot();
  let completeProtection!: () => void;
  let sourceDeleted = false;
  const deletion = jest.spyOn(evidenceNative, 'deleteCapturedPlaintext').mockImplementation(() => { sourceDeleted = true; });
  const work = technicianWork();
  const protection = new Promise<void>((resolve) => { completeProtection = resolve; });
  mockRuntime.protectPhoto.mockImplementationOnce(async () => {
    await protection;
    if (sourceDeleted) throw new Error('CAPTURE_SOURCE_DELETED_BEFORE_PROTECTION');
    if (outcome === 'failure') throw new Error('simulated protection failure');
    return {
      companyId: work.companyId, principalId: work.principalId, authzVersion: work.authzVersion,
      facilityId: work.facilityId, workOrderId: work.workOrderId,
      localId: '00000000-0000-4000-8000-000000000088',
      clientEvidenceId: '00000000-0000-4000-8000-000000000088',
      idempotencyKey: '00000000-0000-4000-8000-000000000088',
      opaqueFileName: '00000000-0000-4000-8000-000000000088.bin',
      mimeType: 'image/jpeg', plaintextSha256: 'a'.repeat(64), plaintextByteSize: 100,
      ciphertextByteSize: 128, state: 'READY', createdAt: '2026-09-05T12:00:00.000Z',
    };
  });
  const { view } = renderWithQuery(<ProductionMyWork />);
  try {
    await act(async () => fireEvent.press(view.getByTestId('start-work')));
    fireEvent.press(view.getByTestId('guided-continue'));
    fireEvent.press(view.getByTestId('add-evidence'));
    await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
    fireEvent.press(view.getByTestId('camera-capture-action'));
    await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
    let browseElement = view.getByTestId('assigned-work-browse');
    while (typeof browseElement.props.onPress !== 'function' && browseElement.parent) browseElement = browseElement.parent;
    const browseBeforeRender = browseElement.props.onPress as () => void;
    expect(typeof browseBeforeRender).toBe('function');
    await act(async () => {
      fireEvent.press(view.getByTestId('camera-use-photo'));
      browseBeforeRender();
    });
    expect(mockRuntime.protectPhoto).toHaveBeenCalledTimes(1);
    expect(deletion).not.toHaveBeenCalled();
    expect(view.getByTestId('assigned-work-browse')).toBeDisabled();
    expect(view.queryByTestId('assigned-work-list')).toBeNull();
    expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen();
    await act(async () => completeProtection());
    expect(view.getByTestId('assigned-work-browse')).toBeEnabled();
    if (outcome === 'success') expect(view.getByTestId('evidence-ready')).toBeOnTheScreen();
    else expect(view.queryByTestId('evidence-ready')).toBeNull();
    fireEvent.press(view.getByTestId('assigned-work-browse'));
    expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
  } finally {
    completeProtection();
    view.unmount();
    deletion.mockRestore();
  }
});


test('late evidence completion cannot unlock browse after an A to B to A scope cycle', async () => {
  mockSnapshot = technicianSnapshot();
  let failOldProtection!: (reason: Error) => void;
  let failCurrentProtection!: (reason: Error) => void;
  mockRuntime.protectPhoto
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { failOldProtection = reject; }))
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { failCurrentProtection = reject; }));
  const { element, view } = renderWithQuery(<ProductionMyWork />);
  const captureAndUse = async () => {
    fireEvent.press(view.getByTestId('add-evidence'));
    await waitFor(() => expect(view.getByTestId('camera-capture-action')).toBeEnabled());
    fireEvent.press(view.getByTestId('camera-capture-action'));
    await waitFor(() => expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen());
    await act(async () => fireEvent.press(view.getByTestId('camera-use-photo')));
  };
  await act(async () => fireEvent.press(view.getByTestId('start-work')));
  const savedDraft = mockRuntime.persistDraft.mock.calls[0]![0];
  fireEvent.press(view.getByTestId('guided-continue'));
  await captureAndUse();
  expect(view.getByTestId('assigned-work-browse')).toBeDisabled();
  const otherWork = { ...technicianWork(), localId: '00000000-0000-4000-8000-000000000099',
    workOrderId: '00000000-0000-4000-8000-000000000099', title: 'Other work' };
  mockSnapshot = technicianSnapshot({ workItems: [otherWork], cachedWork: otherWork, selectedWorkLocalId: otherWork.localId });
  view.rerender(element(<ProductionMyWork />));
  mockSnapshot = technicianSnapshot({ draft: savedDraft, draftOrigin: 'RESTORED' });
  view.rerender(element(<ProductionMyWork />));
  await captureAndUse();
  expect(mockRuntime.protectPhoto).toHaveBeenCalledTimes(2);
  await act(async () => failOldProtection(new Error('stale old capture')));
  expect(view.getByTestId('assigned-work-browse')).toBeDisabled();
  fireEvent.press(view.getByTestId('assigned-work-browse'));
  expect(view.queryByTestId('assigned-work-list')).toBeNull();
  expect(view.getByTestId('camera-use-photo')).toBeOnTheScreen();
  await act(async () => failCurrentProtection(new Error('current capture failed')));
  expect(view.getByTestId('assigned-work-browse')).toBeEnabled();
  fireEvent.press(view.getByTestId('assigned-work-browse'));
  expect(view.getByTestId('assigned-work-list')).toBeOnTheScreen();
});

const nativeRecordId = '10000000-0000-4000-8000-000000000001';

test.each([
  ['work', 'WORK_ORDER', '/(tabs)/(home)/work-order/[recordId]'], ['requests', 'REQUEST', '/(tabs)/(home)/request/[recordId]'],
  ['assets', 'ASSET', '/(tabs)/assets/[recordId]'], ['inbox', 'INBOX', '/(tabs)/inbox'],
])('authorizes a warm %s link before navigating', async (kind, target, pathname) => {
  mockSnapshot = requesterSnapshot();
  let finish!: () => void;
  mockRuntime.field.authorizeDeepLink.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ authorized: true, path: pathname });
  }));
  renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());
  act(() => mockLinkListener!({ url: `neryth://${kind}${kind === 'inbox' ? '' : `/${nativeRecordId}`}` }));
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledWith(
    kind === 'inbox' ? { target } : { target, recordId: nativeRecordId },
  );
  expect(mockRouter.push).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(mockRouter.push).toHaveBeenCalledWith(kind === 'inbox' ? pathname : {
    pathname, params: { recordId: nativeRecordId },
  });
});

test('retains a cold link through sign-in and facility selection and consumes it once', async () => {
  mockInitialUrl = `neryth://assets/${nativeRecordId}`;
  mockSnapshot = { ...signedOut(), phase: 'STARTING' };
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await act(async () => {});
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  mockSnapshot = requesterSnapshot({ phase: 'FACILITY_SELECTION_REQUIRED', activeFacility: null,
    facilitySelection: { status: 'UNAVAILABLE', selectedFacilityId: null, pendingFacilityId: null, revision: null } });
  view.rerender(element(<DeliveryBridge />));
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
  mockSnapshot = { ...mockSnapshot, lastSuccessfulSync: '2026-09-08T00:00:00.000Z' };
  view.rerender(element(<DeliveryBridge />));
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledTimes(1);
});

test('keeps only the latest locked link and authorizes it after unlock', async () => {
  mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());
  act(() => mockLinkListener!({ url: `neryth://work/${nativeRecordId}` }));
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/(tabs)/inbox'));
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledTimes(1);
});

test.each(['principal', 'facility', 'logout', 'expired'] as const)('discards pending links on %s', async (change) => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(10_000);
  try {
    mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
    const { view, element } = renderWithQuery(<DeliveryBridge />);
    await waitFor(() => expect(mockLinkListener).not.toBeNull());
    act(() => mockLinkListener!({ url: 'neryth://inbox' }));
    mockSnapshot = requesterSnapshot();
    if (change === 'principal') mockSnapshot.principal = { ...mockSnapshot.principal!, principalId: nativeRecordId };
    if (change === 'facility') mockSnapshot.activeFacility = { ...mockSnapshot.activeFacility!, id: nativeRecordId };
    if (change === 'logout') mockSnapshot = signedOut();
    if (change === 'expired') now.mockReturnValue(310_000);
    view.rerender(element(<DeliveryBridge />));
    mockSnapshot = requesterSnapshot();
    view.rerender(element(<DeliveryBridge />));
    expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  } finally { now.mockRestore(); }
});

test.each(['unmount', 'lock', 'scope', 'cleaner'] as const)('rejects an in-flight authorization retired by %s', async (change) => {
  mockSnapshot = requesterSnapshot();
  let finish!: () => void;
  mockRuntime.field.authorizeDeepLink.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ authorized: true, path: '/inbox' });
  }));
  const { view } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  if (change === 'unmount') view.unmount();
  if (change === 'lock') mockSnapshot = { ...mockSnapshot, phase: 'LOCKED' };
  if (change === 'scope') mockSnapshot.activeFacility = { ...mockSnapshot.activeFacility!, id: nativeRecordId };
  if (change === 'cleaner') {
    const cleaner = (mockRuntime.registerQueryScopeCleaner.mock.calls.at(-1) as unknown as [() => Promise<void>])[0];
    await act(async () => cleaner());
  }
  await act(async () => finish());
  expect(mockRouter.push).not.toHaveBeenCalled();
});

test('a newer warm link wins over a delayed initial URL', async () => {
  const linking = jest.requireMock('expo-linking');
  let initial!: (value: string) => void;
  linking.getInitialURL.mockImplementationOnce(() => new Promise<string>((resolve) => { initial = resolve; }));
  mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  await act(async () => initial(`neryth://work/${nativeRecordId}`));
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/(tabs)/inbox'));
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledTimes(1);
});

test('does not replay a consumed launch URL after logout and gate remount', async () => {
  mockInitialUrl = `neryth://assets/${nativeRecordId}`;
  mockSnapshot = requesterSnapshot();
  const first = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
  first.view.unmount();
  mockSnapshot = signedOut();
  const second = renderWithQuery(<DeliveryBridge />);
  await act(async () => {});
  mockSnapshot = requesterSnapshot();
  second.view.rerender(second.element(<DeliveryBridge />));
  await act(async () => {});
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledTimes(1);
});

test.each(['pending', 'in-flight'])('an unrendered A-B-A facility change retires %s navigation', async (phase) => {
  mockSnapshot = requesterSnapshot({ phase: phase === 'pending' ? 'LOCKED' : 'READY' });
  let finish!: () => void;
  mockRuntime.field.authorizeDeepLink.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ authorized: true, path: '/inbox' });
  }));
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  const original = mockSnapshot;
  act(() => {
    mockSnapshot = { ...original, activeFacility: { ...original.activeFacility!, id: nativeRecordId } };
    mockRuntimeListeners.forEach((listener) => listener());
    mockSnapshot = original;
    mockRuntimeListeners.forEach((listener) => listener());
  });
  if (phase === 'pending') {
    mockSnapshot = requesterSnapshot();
    view.rerender(element(<DeliveryBridge />));
    expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  } else await act(async () => finish());
  expect(mockRouter.push).not.toHaveBeenCalled();
});

test('a newer warm link retires an older authorization even if its response arrives last', async () => {
  mockSnapshot = requesterSnapshot();
  let older!: () => void;
  mockRuntime.field.authorizeDeepLink.mockImplementationOnce(() => new Promise((resolve) => {
    older = () => resolve({ authorized: true, path: '/work' });
  }));
  renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());
  act(() => mockLinkListener!({ url: `neryth://work/${nativeRecordId}` }));
  await act(async () => mockLinkListener!({ url: 'neryth://inbox' }));
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).toHaveBeenCalledWith('/(tabs)/inbox');
  await act(async () => older());
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
});


// A tap arrives through the response listener, which wraps the notification.
const tapped = (notification: unknown) => ({ notification });

const directRecordPush = (eventId = '10000000-0000-4000-8000-000000000002') => ({
  request: { content: { data: {
    protocolVersion: 2, eventId, eventType: 'RECORD_CHANGED',
    deepLinkHint: { target: 'WORK_ORDER', recordId: nativeRecordId },
  } } },
});

test('retains one direct push while locked and consumes the duplicate event only once after unlock', async () => {
  mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
  await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
  await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledWith({ target: 'WORK_ORDER', recordId: nativeRecordId });
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/(tabs)/(home)/work-order/[recordId]', params: { recordId: nativeRecordId } });
  await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledTimes(1);
});

test.each(['offline', 'disabled', 'unknown-switch'] as const)('does not queue a direct push received with %s access', async (state) => {
  mockSnapshot = requesterSnapshot({ phase: 'LOCKED', online: state !== 'offline' });
  if (state === 'disabled') mockPushDeliveryDisabled = true;
  if (state === 'unknown-switch') mockPushDeliveryDisabled = undefined;
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
  await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
  mockPushDeliveryDisabled = false;
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await act(async () => {});
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});

test.each(['principal', 'facility', 'logout', 'expired'] as const)('retires a pending direct push on %s', async (change) => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(10_000);
  try {
    mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
    const { view, element } = renderWithQuery(<DeliveryBridge />);
    await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
    await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
    mockSnapshot = requesterSnapshot();
    if (change === 'principal') mockSnapshot.principal = { ...mockSnapshot.principal!, principalId: nativeRecordId };
    if (change === 'facility') mockSnapshot.activeFacility = { ...mockSnapshot.activeFacility!, id: nativeRecordId };
    if (change === 'logout') mockSnapshot = signedOut();
    if (change === 'expired') now.mockReturnValue(310_000);
    view.rerender(element(<DeliveryBridge />));
    mockSnapshot = requesterSnapshot();
    view.rerender(element(<DeliveryBridge />));
    await act(async () => {});
    expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  } finally { now.mockRestore(); }
});

test.each(['pending', 'in-flight'] as const)('an unrendered A-B-A facility change retires %s direct push navigation', async (phase) => {
  mockSnapshot = requesterSnapshot({ phase: phase === 'pending' ? 'LOCKED' : 'READY' });
  let finish!: () => void;
  mockRuntime.field.authorizeDeepLink.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ authorized: true, path: '/work' });
  }));
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
  await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
  const original = mockSnapshot;
  act(() => {
    mockSnapshot = { ...original, activeFacility: { ...original.activeFacility!, id: nativeRecordId } };
    mockRuntimeListeners.forEach((listener) => listener());
    mockSnapshot = original;
    mockRuntimeListeners.forEach((listener) => listener());
  });
  if (phase === 'pending') {
    mockSnapshot = requesterSnapshot();
    view.rerender(element(<DeliveryBridge />));
    expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  } else await act(async () => finish());
  expect(mockRouter.push).not.toHaveBeenCalled();
});

test.each(['pending', 'in-flight', 'unobserved-in-flight'] as const)('revoked push delivery access blocks %s navigation even after it is restored', async (phase) => {
  mockSnapshot = requesterSnapshot({ phase: phase === 'pending' ? 'LOCKED' : 'READY' });
  let finish!: () => void;
  mockRuntime.field.authorizeDeepLink.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ authorized: true, path: '/work' });
  }));
  const { view, element } = renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
  await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
  act(() => {
    mockPushDeliveryDisabled = true;
    if (phase !== 'unobserved-in-flight') {
      mockRuntimeListeners.forEach((listener) => listener());
      mockPushDeliveryDisabled = false;
      mockRuntimeListeners.forEach((listener) => listener());
    }
  });
  if (phase === 'pending') {
    mockSnapshot = requesterSnapshot();
    view.rerender(element(<DeliveryBridge />));
    expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  } else await act(async () => finish());
  mockPushDeliveryDisabled = false;
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await act(async () => {});
  expect(mockRouter.push).not.toHaveBeenCalled();
});

test('a newer link replaces a pending push even while the earlier cache invalidation is unfinished', async () => {
  mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
  const { view, element, client } = renderWithQuery(<DeliveryBridge />);
  let finishInvalidation!: () => void;
  const invalidation = jest.spyOn(client, 'invalidateQueries').mockImplementationOnce(() => new Promise<void>((resolve) => {
    finishInvalidation = resolve;
  }));
  await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
  act(() => { void mockNotificationResponse!(tapped(directRecordPush())); });
  await waitFor(() => expect(invalidation).toHaveBeenCalledTimes(1));
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/(tabs)/inbox'));
  await act(async () => finishInvalidation());
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
});

test('a failed push cache invalidation cannot later release its pending navigation', async () => {
  mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
  const { view, element, client } = renderWithQuery(<DeliveryBridge />);
  jest.spyOn(client, 'invalidateQueries').mockRejectedValueOnce(new Error('cache failure'));
  await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
  await act(async () => { await mockNotificationResponse!(tapped(directRecordPush())); });
  expect(useDeliveryStore.getState().errorCode).toBe('MOBILE_PUSH_DELIVERY_FAILED');
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  await act(async () => {});
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});


test('a locked push waits for its cache invalidation even if unlock becomes ready first', async () => {
  mockSnapshot = requesterSnapshot({ phase: 'LOCKED' });
  const { view, element, client } = renderWithQuery(<DeliveryBridge />);
  let finishInvalidation!: () => void;
  const invalidation = jest.spyOn(client, 'invalidateQueries').mockImplementationOnce(() => new Promise<void>((resolve) => {
    finishInvalidation = resolve;
  }));
  await waitFor(() => expect(mockNotificationResponse).not.toBeNull());
  act(() => { void mockNotificationResponse!(tapped(directRecordPush())); });
  await waitFor(() => expect(invalidation).toHaveBeenCalledTimes(1));
  mockSnapshot = requesterSnapshot();
  view.rerender(element(<DeliveryBridge />));
  expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
  await act(async () => finishInvalidation());
  expect(mockRuntime.field.authorizeDeepLink).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
});

test('a push-only kill-switch change does not retire an authorized ordinary link', async () => {
  mockSnapshot = requesterSnapshot();
  let finish!: () => void;
  mockRuntime.field.authorizeDeepLink.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ authorized: true, path: '/inbox' });
  }));
  renderWithQuery(<DeliveryBridge />);
  await waitFor(() => expect(mockLinkListener).not.toBeNull());
  act(() => mockLinkListener!({ url: 'neryth://inbox' }));
  act(() => {
    mockPushDeliveryDisabled = true;
    mockRuntimeListeners.forEach((listener) => listener());
  });
  await act(async () => finish());
  expect(mockRouter.push).toHaveBeenCalledWith('/(tabs)/inbox');
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
});

describe('live work refresh on a record-change event', () => {
  const eventId = (index: number) => `10000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`;
  const receive = (index: number) => act(async () => { await mockNotificationReceived!(directRecordPush(eventId(index))); });
  const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => {
    useNavigationStore.getState().setWorkOpen(false);
    jest.useRealTimers();
  });

  test('ten events cause one resumeOnline after the debounce', async () => {
    mockSnapshot = requesterSnapshot();
    renderWithQuery(<DeliveryBridge />);
    expect(mockNotificationReceived).not.toBeNull();
    for (let index = 0; index < 10; index += 1) await receive(index);
    expect(mockRuntime.resumeOnline).not.toHaveBeenCalled();
    await advance(2_000);
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1);
    await advance(30_000);
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1);
  });

  test('an event during a flight leads to exactly one follow-up flight', async () => {
    mockSnapshot = requesterSnapshot();
    let finish!: () => void;
    mockRuntime.resumeOnline.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    renderWithQuery(<DeliveryBridge />);
    await receive(0);
    await advance(2_000);
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1);
    await receive(1);
    await receive(2);
    await advance(10_000);
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await advance(2_000);
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(2);
    await advance(30_000);
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(2);
  });

  test('an event while another flight is running waits for it and then starts a fresh one', async () => {
    mockSnapshot = requesterSnapshot({ onlineSyncState: 'RUNNING' });
    renderWithQuery(<DeliveryBridge />);
    await receive(0);
    await advance(2_000);
    // The first call only joins the running flight, which may predate the change; the second is fresh.
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(2);
  });

  test('an open work item defers the refresh until it closes', async () => {
    mockSnapshot = requesterSnapshot();
    useNavigationStore.getState().setWorkOpen(true);
    renderWithQuery(<DeliveryBridge />);
    await receive(0);
    await advance(10_000);
    expect(mockRuntime.resumeOnline).not.toHaveBeenCalled();
    act(() => useNavigationStore.getState().setWorkOpen(false));
    await advance(2_000);
    expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1);
  });

  test('events while offline never start a flight', async () => {
    mockSnapshot = requesterSnapshot({ online: false });
    renderWithQuery(<DeliveryBridge />);
    await receive(0);
    await advance(10_000);
    expect(mockRuntime.resumeOnline).not.toHaveBeenCalled();
  });
});

describe('foreground push receipt never navigates', () => {
  const tapId = '10000000-0000-4000-8000-000000000201';

  test('a push that merely arrives while the app is open refreshes but does not open the record', async () => {
    jest.useFakeTimers();
    try {
      mockSnapshot = requesterSnapshot();
      const { client } = renderWithQuery(<DeliveryBridge />);
      const invalidate = jest.spyOn(client, 'invalidateQueries');
      await act(async () => { await mockNotificationReceived!(directRecordPush(tapId)); });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mobile-field'] });
      expect(mockRuntime.field.authorizeDeepLink).not.toHaveBeenCalled();
      expect(mockRouter.push).not.toHaveBeenCalled();
      await act(async () => { jest.advanceTimersByTime(2_000); });
      expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1);
      expect(mockRouter.push).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });

  test('tapping that notification opens the record, even after it was already received', async () => {
    mockSnapshot = requesterSnapshot();
    renderWithQuery(<DeliveryBridge />);
    await act(async () => { await mockNotificationReceived!(directRecordPush(tapId)); });
    expect(mockRouter.push).not.toHaveBeenCalled();
    await act(async () => { await mockNotificationResponse!(tapped(directRecordPush(tapId))); });
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/(tabs)/(home)/work-order/[recordId]', params: { recordId: nativeRecordId },
    });
  });

  test('a push from another sender leaves the delivery state alone', async () => {
    mockSnapshot = requesterSnapshot();
    renderWithQuery(<DeliveryBridge />);
    await act(async () => { await mockNotificationReceived!({ request: { content: { data: {} } } }); });
    await act(async () => { await mockNotificationResponse!({ notification: { request: { content: { data: {} } } } }); });
    expect(useDeliveryStore.getState().push).not.toBe('needsAction');
    expect(useDeliveryStore.getState().errorCode).toBeNull();
  });
});
