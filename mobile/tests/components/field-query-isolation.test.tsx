import { act, render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Text } from 'react-native';

import { AssetsBoard } from '@/components/AssetsBoard';
import { DeliveryBridge } from '@/delivery/DeliveryBridge';
import '@/i18n';
import { useMobileRuntime } from '@/runtime/context';
import {
  MobileFieldOperationsRuntime,
  type MobileFieldContext,
} from '@/runtime/fieldOperations';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';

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
  authorizeQr: jest.fn(),
  authorizeDeepLink: jest.fn(),
};

const field = new MobileFieldOperationsRuntime({
  getApi: () => transport as never,
  getContext: () => context,
});

const mockRuntime = {
  field,
  getSnapshot: () => mockSnapshot,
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

function scoped(facility: 'A' | 'B', principalId = PRINCIPAL_A, authzVersion = 7) {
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
    writeAuthority: 'FULL',
    deviceId: '00000000-0000-4000-8000-000000000005',
    principal: { companyId: COMPANY_ID, principalId, role: 'TECHNICIAN', authzVersion },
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
      role: 'TECHNICIAN',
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
    lastSuccessfulSync: null,
    errorCode: null,
    accountAccess: {
      state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
    biometricState: 'OFF',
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
  expect(client.getQueryData(['mobile-field', 'assets', COMPANY_ID, PRINCIPAL_A, FACILITY_A, 7, '']))
    .toBeUndefined();
  expect(client.getQueryData(['mobile-field', 'assets', COMPANY_ID, PRINCIPAL_A, FACILITY_B, 7, '']))
    .toEqual(expect.objectContaining({ assets: [expect.objectContaining({ id: ASSET_B })] }));
  view.unmount();
  client.clear();
});

test('purges field data on facility, authz, principal, and revoked-access transitions', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  const { tree, view } = renderRuntime(client);
  const seedAndExpectPurged = async (label: string, transition: () => void) => {
    const key = ['mobile-field', label, COMPANY_ID, PRINCIPAL_A, FACILITY_A, 7];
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
