import { act, render, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Text } from 'react-native';

import { AssetsBoard } from '@/components/AssetsBoard';
import { ApprovalsList, FacilityWorkList, RequestList, WorkBoard } from '@/components/WorkBoard';
import { RequestComposer } from '@/components/RequestComposer';
import { DeliveryBridge } from '@/delivery/DeliveryBridge';
import '@/i18n';
import { useMobileRuntime } from '@/runtime/context';
import {
  MobileFieldOperationsRuntime,
  type MobileFieldContext,
} from '@/runtime/fieldOperations';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';
import type { SqlDatabase, SqlValue } from '@/db/types';
import { canonicalFieldCapabilityFingerprint } from '@/field/projectionCache';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const PRINCIPAL_A = '00000000-0000-4000-8000-000000000002';
const PRINCIPAL_B = '00000000-0000-4000-8000-000000000020';
const FACILITY_A = '00000000-0000-4000-8000-000000000003';
const FACILITY_B = '00000000-0000-4000-8000-000000000004';
const ASSET_A = '00000000-0000-4000-8000-000000000010';
const ASSET_B = '00000000-0000-4000-8000-000000000011';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let context: MobileFieldContext;
let mockSnapshot: MobileRuntimeSnapshot;
let resolveFacilityA!: (value: any) => void;
let facilityARequest: Promise<any>;
let registeredQueryScopeCleaner: (() => Promise<void> | void) | null = null;

const projectionWrites: SqlValue[][] = [];
const projectionDatabase: SqlDatabase = {
  execAsync: async () => undefined,
  runAsync: async (sql, ...params) => {
    if (sql.includes('INSERT INTO field_projection_cache')) projectionWrites.push(params);
    return { changes: 1, lastInsertRowId: 0 };
  },
  getFirstAsync: async () => null,
  getAllAsync: async () => [],
  withExclusiveTransactionAsync: async (task) => task(projectionDatabase),
  closeAsync: async () => undefined,
};

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => mockRouter,
}));

jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: false }, jest.fn(async () => ({ granted: false }))],
}));

jest.mock('expo-notifications', () => ({
  addNotificationReceivedListener: () => ({ remove: jest.fn() }),
  addNotificationResponseReceivedListener: () => ({ remove: jest.fn() }),
  addPushTokenListener: () => ({ remove: jest.fn() }),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ granted: false })),
}));

jest.mock('expo-linking', () => ({
  addEventListener: () => ({ remove: jest.fn() }),
  getInitialURL: jest.fn(async () => null),
}));

const transport = {
  searchAssets: jest.fn((facilityId: string) => facilityId === FACILITY_A
    ? facilityARequest
    : Promise.resolve({ assets: [{
      id: ASSET_B,
      name: 'Aircraft hydraulic pump',
      partNumber: 'AV-200',
      criticality: 'HIGH',
      runningHoursEnabled: false,
      currentRunningHours: 0,
      version: 3,
      updatedAt: null,
      system: { id: '00000000-0000-4000-8000-000000000012', name: 'Flight controls' },
    }] })),
  getAsset: jest.fn(),
  listRequests: jest.fn(async (): Promise<any> => ({ requests: [] })),
  getRequest: jest.fn(),
  inbox: jest.fn(async () => ({ items: [] })),
  operationalProjection: jest.fn(async () => ({
    facilityId: FACILITY_A, workByStatus: {}, pendingApprovals: 0,
    syncAttention: 0, outOfStockItems: 0, generatedAt: '2026-08-26T12:00:00.000Z',
  })),
  authorizeQr: jest.fn(),
  authorizeDeepLink: jest.fn(),
};

const field = new MobileFieldOperationsRuntime({
  getApi: () => transport as never,
  getContext: () => context,
  captureProjectionStorage: () => ({ database: projectionDatabase, identity: projectionDatabase }),
  isProjectionStorageCurrent: (identity) => identity === projectionDatabase,
});

const mockRuntime = {
  field,
  getSnapshot: () => mockSnapshot,
  subscribe: () => () => undefined,
  registerQueryScopeCleaner: jest.fn((cleaner: () => Promise<void> | void) => {
    registeredQueryScopeCleaner = cleaner;
    return () => { if (registeredQueryScopeCleaner === cleaner) registeredQueryScopeCleaner = null; };
  }),
  resumeOnline: jest.fn(async () => undefined),
  deliveryAccessToken: jest.fn(async () => 'access-token'),
};

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

function scoped(
  facility: 'A' | 'B',
  principalId = PRINCIPAL_A,
  authzVersion = 7,
  role: NonNullable<MobileFieldContext['principal']>['role'] = 'TECHNICIAN',
) {
  const isA = facility === 'A';
  const facilityId = isA ? FACILITY_A : FACILITY_B;
  const facilityName = isA ? 'Vessel A' : 'Hangar B';
  const manifest = {
    protocolVersion: 2,
    schemaVersion: 1,
    companyId: COMPANY_ID,
    facilityId,
    sector: isA ? 'MARITIME' : 'AVIATION',
    capabilities: isA
      ? { 'maintenance.read': true, 'work-orders.read': true, 'work-orders.write': true }
      : { 'maintenance.read': true, 'work-orders.read': false, 'work-orders.write': false },
    terminology: isA
      ? { asset: 'Vessel equipment', facility: 'Vessel' }
      : { asset: 'Aircraft component', facility: 'Hangar' },
    authzVersion,
    issuedAt: '2026-08-09T12:00:00.000Z',
  };
  context = {
    online: true,
    phase: 'READY',
    accountAccessMode: 'FULL',
    accountAccessRevision: 'a'.repeat(64),
    authorizationRevision: 'wire-revision-a',
    writeAuthority: 'FULL',
    deviceId: '00000000-0000-4000-8000-000000000005',
    principal: { companyId: COMPANY_ID, principalId, role, authzVersion },
    facility: { id: facilityId, name: facilityName, manifest },
    killSwitches: {
      mobileAccessDisabled: false,
      offlineWritesDisabled: false,
      pushRegistrationDisabled: true,
      pushDeliveryDisabled: true,
      fieldOperationsDisabled: false,
      realtimeDisabled: true,
    },
  };
  mockSnapshot = {
    phase: 'READY',
    online: true,
    principal: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId: COMPANY_ID,
      principalId,
      email: 'crew@example.test',
      displayName: 'Crew',
      role,
      assignedFacilityIds: [facilityId],
      authzVersion,
      issuedAt: '2026-08-09T12:00:00.000Z',
    },
    activeFacility: { id: facilityId, name: facilityName, manifest },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
  workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
  cachedWork: null,
    draft: null,
    draftOrigin: 'NONE',
    lastSuccessfulSync: null,
    errorCode: null,
    leaseState: 'NO_LEASE', leaseExpiresAt: null,
    devices: [], deviceListState: 'IDLE', deviceActionDeviceId: null,
    accountAccess: {
      state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
    biometricState: 'OFF',
    terminalWorkReceipt: null,
    privacyStatus: null,
    logout: null,
  };
}

function ScopeProbe() {
  const current = useMobileRuntime().runtime.field.context();
  return (
    <Text testID="scope-probe">
      {[current.facility?.manifest.sector, current.facility?.manifest.terminology.asset,
        String(current.facility?.manifest.capabilities['work-orders.read'])].join('|')}
    </Text>
  );
}

function renderRuntime(client: QueryClient) {
  const tree = () => (
    <QueryClientProvider client={client}>
      <DeliveryBridge />
      <ScopeProbe />
      <AssetsBoard />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { tree, view };
}

beforeEach(() => {
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
  transport.searchAssets.mockClear();
  facilityARequest = new Promise((resolve) => { resolveFacilityA = resolve; });
  registeredQueryScopeCleaner = null;
  projectionWrites.length = 0;
  scoped('A');
});

test('late facility A query cannot populate facility B cache or render after a manifest switch', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { retry: false } },
  });
  const { tree, view } = renderRuntime(client);
  await waitFor(() => expect(view.getByTestId('assets-loading')).toBeOnTheScreen());
  expect(view.getByTestId('scope-probe')).toHaveTextContent('MARITIME|Vessel equipment|true');

  scoped('B');
  view.rerender(tree());
  await waitFor(() => expect(view.getByText('Aircraft hydraulic pump')).toBeOnTheScreen());
  expect(view.getByTestId('scope-probe')).toHaveTextContent('AVIATION|Aircraft component|false');

  await act(async () => {
    resolveFacilityA({ assets: [{
      id: ASSET_A,
      name: 'Secret vessel pump',
      partNumber: 'MR-100',
      criticality: 'CRITICAL',
      runningHoursEnabled: false,
      currentRunningHours: 0,
      version: 1,
      updatedAt: null,
      system: { id: '00000000-0000-4000-8000-000000000013', name: 'Engine room' },
    }] });
    await Promise.resolve();
  });

  expect(view.queryByText('Secret vessel pump')).toBeNull();
  const assetQueries = client.getQueryCache().findAll({ queryKey: ['mobile-field', 'assets'] });
  expect(assetQueries.some((query) => JSON.stringify(query.state.data).includes(ASSET_A))).toBe(false);
  expect(assetQueries.some((query) => JSON.stringify(query.state.data).includes(ASSET_B))).toBe(true);
  expect(projectionWrites).toHaveLength(1);
  expect(JSON.stringify(projectionWrites)).toContain('Aircraft hydraulic pump');
  expect(JSON.stringify(projectionWrites)).not.toContain('Secret vessel pump');
  view.unmount();
  client.clear();
});

test('purges field data on facility, authz, principal, and revoked-access transitions', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  const { tree, view } = renderRuntime(client);
  const seedAndExpectPurged = async (label: string, transition: () => void) => {
    const projectionScope = {
      companyId: context.principal!.companyId,
      principalId: context.principal!.principalId,
      authzVersion: context.principal!.authzVersion,
      authorizationRevision: context.authorizationRevision!,
      facilityId: context.facility!.id,
      deviceId: context.deviceId!,
      role: context.principal!.role,
      capabilities: context.facility!.manifest.capabilities,
    };
    const key = [
      'mobile-field', label, projectionScope.companyId, projectionScope.principalId,
      projectionScope.facilityId, projectionScope.authzVersion, projectionScope.authorizationRevision,
      projectionScope.deviceId,
      projectionScope.role, canonicalFieldCapabilityFingerprint(projectionScope), 'query-hash',
    ];
    client.setQueryData(key, { secret: label });
    transition();
    view.rerender(tree());
    await waitFor(() => expect(client.getQueryData(key)).toBeUndefined());
  };

  await seedAndExpectPurged('facility', () => scoped('B'));
  await seedAndExpectPurged('authz', () => scoped('B', PRINCIPAL_A, 8));
  await seedAndExpectPurged('principal', () => scoped('B', PRINCIPAL_B, 8));
  await seedAndExpectPurged('revoke', () => {
    mockSnapshot = { ...mockSnapshot, phase: 'ACCESS_DISABLED' };
    context = {
      ...context,
      phase: 'ACCESS_DISABLED',
      killSwitches: { ...context.killSwitches!, mobileAccessDisabled: true },
    };
  });

  resolveFacilityA({ assets: [] });
  view.unmount();
  client.clear();
});

test('the runtime facility switch cleaner cancels late queries before removing their cache', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  const cancel = jest.spyOn(client, 'cancelQueries');
  const remove = jest.spyOn(client, 'removeQueries');
  const { view } = renderRuntime(client);
  await waitFor(() => expect(registeredQueryScopeCleaner).not.toBeNull());

  await registeredQueryScopeCleaner!();

  expect(cancel).toHaveBeenCalledWith({ queryKey: ['mobile-field'] });
  expect(remove).toHaveBeenCalledWith({ queryKey: ['mobile-field'] });
  expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]!);
  resolveFacilityA({ assets: [] });
  view.unmount();
  client.clear();
});

test('VIEWER can read only the own-request projection without a request composer', async () => {
  transport.listRequests.mockResolvedValueOnce({ requests: [{
    id: '00000000-0000-4000-8000-000000000030',
    title: 'My reported leak',
    description: 'Aft seal',
    priority: 'MEDIUM',
    status: 'OPEN',
    assetId: null,
    assetName: null,
    version: 1,
    createdAt: '2026-08-26T12:00:00.000Z',
    updatedAt: '2026-08-26T12:00:00.000Z',
  }] });
  scoped('A', PRINCIPAL_A, 7, 'VIEWER');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <WorkBoard />
    </QueryClientProvider>,
  );

  await waitFor(() => expect(view.getByText('My reported leak')).toBeOnTheScreen());
  expect(view.queryByTestId('request-composer')).toBeNull();
  expect(view.queryByTestId('request-submit')).toBeNull();
  await client.cancelQueries();
  view.unmount();
  client.clear();
});

test.each(['REQUESTER', 'TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN'] as const)(
  'shows own request tracking, the composer and (for reviewers) facility work to non-VIEWER role %s',
  async (role) => {
    transport.listRequests.mockResolvedValueOnce({ requests: [{
      id: '00000000-0000-4000-8000-000000000030',
      title: `Own ${role} request`,
      description: 'Aft seal',
      priority: 'MEDIUM',
      status: 'OPEN',
      assetId: null,
      assetName: null,
      version: 1,
      createdAt: '2026-08-26T12:00:00.000Z',
      updatedAt: '2026-08-26T12:00:00.000Z',
    }] });
    // Only reviewers get the facility work list, so only they consume an inbox response.
    if (['MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(role)) transport.inbox.mockResolvedValueOnce({ items: [{
      kind: 'WORK_ORDER',
      recordId: '00000000-0000-4000-8000-000000000031',
      title: `${role} permitted work`,
      state: 'OPEN',
      priority: 'HIGH',
      updatedAt: '2026-08-26T12:00:00.000Z',
      allowedActions: ['OPEN'],
    }] } as never);
    scoped('A', PRINCIPAL_A, 7, role);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The Work root composes these: requests for everyone, facility work for reviewers, the composer on its own screen.
    const view = render(
      <QueryClientProvider client={client}>
        <RequestComposer />
        <RequestList onOpen={jest.fn()} />
        {['MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(role) ? <FacilityWorkList onOpen={jest.fn()} /> : null}
      </QueryClientProvider>,
    );
    try {
      expect(view.getByTestId('request-composer')).toBeOnTheScreen();
      await waitFor(() => expect(view.getByText(`Own ${role} request`)).toBeOnTheScreen());
      if (['MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(role)) {
        await waitFor(() => expect(view.getByText(`${role} permitted work`)).toBeOnTheScreen());
        const row = within(view.getByTestId('facility-work-00000000-0000-4000-8000-000000000031'));
        expect(row.getByText('High')).toBeOnTheScreen();
        expect(row.getByText('Open')).toBeOnTheScreen();
      } else {
        expect(view.queryByText(`${role} permitted work`)).toBeNull();
      }
    } finally {
      await client.cancelQueries();
      view.unmount();
      client.clear();
    }
  },
);

test('keeps request creation available to a non-VIEWER without work-order read capability', async () => {
  scoped('B', PRINCIPAL_A, 7, 'MANAGER');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <RequestComposer />
    </QueryClientProvider>,
  );
  expect(view.getByTestId('request-composer')).toBeOnTheScreen();
  await client.cancelQueries();
  view.unmount();
  client.clear();
});

// The old inline `work-denied` panel is now owned by the reviewer queue (ApprovalsList), which fails closed.
test('a manager without work-order capabilities keeps the composer but gets a denied approvals queue and no work reads', async () => {
  scoped('B', PRINCIPAL_A, 7, 'MANAGER');
  transport.inbox.mockClear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <RequestComposer />
      <ApprovalsList onOpen={jest.fn()} />
    </QueryClientProvider>,
  );
  expect(view.getByTestId('request-composer')).toBeOnTheScreen();
  expect(view.getByTestId('approvals-denied')).toBeOnTheScreen();
  expect(transport.inbox).not.toHaveBeenCalled();
  await client.cancelQueries();
  view.unmount();
  client.clear();
});

test('a reviewer sees facility work before their own requests, matching the Work root segment order', async () => {
  transport.listRequests.mockResolvedValueOnce({ requests: [{
    id: '00000000-0000-4000-8000-000000000030', title: 'Own request', description: 'Aft seal', priority: 'MEDIUM',
    status: 'OPEN', assetId: null, assetName: null, version: 1,
    createdAt: '2026-08-26T12:00:00.000Z', updatedAt: '2026-08-26T12:00:00.000Z',
  }] });
  transport.inbox.mockResolvedValueOnce({ items: [{
    kind: 'WORK_ORDER', recordId: '00000000-0000-4000-8000-000000000031', title: 'Permitted work', state: 'OPEN',
    priority: 'HIGH', updatedAt: '2026-08-26T12:00:00.000Z', allowedActions: ['OPEN'],
  }] } as never);
  scoped('A', PRINCIPAL_A, 7, 'MANAGER');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <FacilityWorkList onOpen={jest.fn()} />
      <RequestList onOpen={jest.fn()} />
    </QueryClientProvider>,
  );
  try {
    await waitFor(() => expect(view.getByText('Own request')).toBeOnTheScreen());
    await waitFor(() => expect(view.getByText('Permitted work')).toBeOnTheScreen());
    const rendered = JSON.stringify(view.toJSON());
    const work = rendered.indexOf('"testID":"facility-work-00000000-0000-4000-8000-000000000031"');
    const request = rendered.indexOf('"testID":"request-00000000-0000-4000-8000-000000000030"');
    expect(work).toBeGreaterThanOrEqual(0);
    expect(work).toBeLessThan(request);
  } finally {
    await client.cancelQueries();
    view.unmount();
    client.clear();
  }
});
