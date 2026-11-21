import { render } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { ProductionMyWork } from '@/components/ProductionMyWork';
import i18n from '@/i18n';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';
import { startDraft, type CachedAssignedWork } from '@/features/work-execution';

const companyId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const facilityId = '00000000-0000-4000-8000-000000000003';
const localId = '00000000-0000-4000-8000-000000000020';

const cachedWork: CachedAssignedWork = {
  companyId,
  principalId,
  authzVersion: 7,
  facilityId,
  localId,
  workOrderId: localId,
  baseVersion: '7',
  title: 'Inspect bilge pump',
  assetName: 'Bilge pump',
  checklistItems: [],
  meteredPartId: null,
  meterExpectedVersion: null,
  updatedAt: '2026-08-27T00:00:00.000Z',
};
const draft = startDraft(cachedWork, '2026-08-27T00:00:00.000Z');

let mockSnapshot: MobileRuntimeSnapshot;
const mockRuntime = {
  cameraCaptureOverride: jest.fn(() => undefined),
  discardEvidence: jest.fn(),
  persistDraft: jest.fn(),
  protectDocument: jest.fn(),
  protectPhoto: jest.fn(),
  protectSignature: jest.fn(),
  queueWork: jest.fn(),
  selectWork: jest.fn(),
};

jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

jest.mock('@/field/queries', () => ({
  useWorkDetail: () => ({ query: { data: null } }),
}));

jest.mock('@/components/WorkExecutionRunner', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    WorkExecutionRunner: ({ initialDraft }: { initialDraft?: { localId: string } | null }) => (
      <View testID={`mock-work-execution-runner-${initialDraft?.localId ?? 'none'}`} />
    ),
  };
});

jest.mock('@/components/WorkBoard', () => ({ WorkBoard: () => null }));

function snapshot(draftOrigin: MobileRuntimeSnapshot['draftOrigin']): MobileRuntimeSnapshot {
  return {
    phase: 'READY',
    online: true,
    principal: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId,
      principalId,
      email: 'crew@example.test',
      displayName: 'Crew',
      role: 'TECHNICIAN',
      assignedFacilityIds: [facilityId],
      authzVersion: 7,
      issuedAt: '2026-08-27T00:00:00.000Z',
    },
    activeFacility: { id: facilityId, name: 'Vessel A' },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
    workItems: [cachedWork],
    selectedWorkLocalId: localId,
    workSelectionRevision: 1,
    cachedWork,
    draft,
    draftOrigin,
    lastSuccessfulSync: null,
    errorCode: null,
    leaseState: 'VALID',
    leaseExpiresAt: '2026-08-28T00:00:00.000Z',
    devices: [],
    deviceListState: 'IDLE',
    deviceActionDeviceId: null,
    accountAccess: {
      state: 'ACTIVE',
      mode: 'FULL',
      checkoutEnabled: false,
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

function renderMyWork() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ProductionMyWork />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  jest.clearAllMocks();
});

test('renders the interrupted draft state above the restored work runner only', () => {
  mockSnapshot = snapshot('RESTORED');
  const view = renderMyWork();

  expect(view.getByTestId('work-interrupted-draft')).toBeOnTheScreen();
  expect(view.getByText('Draft recovered')).toBeOnTheScreen();
  const tree = JSON.stringify(view.toJSON());
  expect(tree.indexOf('work-interrupted-draft')).toBeLessThan(tree.indexOf(`mock-work-execution-runner-${localId}`));

  mockSnapshot = snapshot('CURRENT');
  view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ProductionMyWork />
    </QueryClientProvider>,
  );
  expect(view.queryByTestId('work-interrupted-draft')).toBeNull();
});

test('fails closed when a restored draft does not match every selected-work scope dimension', () => {
  const mismatches = [
    { companyId: '00000000-0000-4000-8000-000000000101' },
    { principalId: '00000000-0000-4000-8000-000000000102' },
    { authzVersion: 8 },
    { facilityId: '00000000-0000-4000-8000-000000000103' },
    { localId: '00000000-0000-4000-8000-000000000104' },
    { workOrderId: '00000000-0000-4000-8000-000000000105' },
  ] as const;

  for (const mismatch of mismatches) {
    mockSnapshot = {
      ...snapshot('RESTORED'),
      draft: { ...draft, ...mismatch },
    };
    const view = renderMyWork();

    expect(view.queryByTestId('work-interrupted-draft')).toBeNull();
    expect(view.getByTestId('mock-work-execution-runner-none')).toBeOnTheScreen();
    view.unmount();
  }
});
