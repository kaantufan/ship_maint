import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react-native';

import { WorkBoard } from '@/components/WorkBoard';
import i18n from '@/i18n';
import { MobileFieldOperationsRuntime, type MobileFieldContext } from '@/runtime/fieldOperations';

const mockCompanyId = '00000000-0000-4000-8000-000000000001';
const mockPrincipalId = '00000000-0000-4000-8000-000000000002';
const mockFacilityId = '00000000-0000-4000-8000-000000000003';
const mockWorkOrderId = '00000000-0000-4000-8000-000000000004';

const mockContext: MobileFieldContext = {
  online: true,
  phase: 'READY',
  accountAccessMode: 'FULL',
  accountAccessRevision: 'a'.repeat(64),
  writeAuthority: 'FULL',
  deviceId: '00000000-0000-4000-8000-000000000005',
  principal: { companyId: mockCompanyId, principalId: mockPrincipalId, role: 'MANAGER', authzVersion: 7 },
  facility: {
    id: mockFacilityId,
    name: 'Vessel A',
    manifest: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId: mockCompanyId,
      facilityId: mockFacilityId,
      sector: 'MARITIME',
      capabilities: { 'work-orders.read': true, 'work-orders.write': true },
      terminology: {},
      authzVersion: 7,
      issuedAt: '2026-08-12T09:00:00.000Z',
    },
  },
  killSwitches: {
    mobileAccessDisabled: false,
    offlineWritesDisabled: false,
    pushRegistrationDisabled: false,
    pushDeliveryDisabled: false,
    fieldOperationsDisabled: false,
    realtimeDisabled: false,
  },
};

const mockApi = {
  listRequests: jest.fn(async () => ({ requests: [] })),
  inbox: jest.fn(async () => ({ items: [] })),
  operationalProjection: jest.fn(async () => ({
    facilityId: mockFacilityId,
    workByStatus: {},
    pendingApprovals: 1,
    syncAttention: 0,
    outOfStockItems: 0,
    generatedAt: '2026-08-12T09:00:00.000Z',
  })),
  getWorkOrder: jest.fn(async () => ({
    workOrder: {
      id: mockWorkOrderId,
      workOrderNumber: 'WO-1',
      title: 'Inspect pump',
      description: null,
      type: 'PREVENTIVE',
      priority: 'MEDIUM',
      status: 'COMPLETED',
      version: 7,
      dueDate: null,
      updatedAt: '2026-08-12T09:00:00.000Z',
      waitReasonCode: null,
      waitReasonNote: null,
      waitingSince: null,
      facility: { id: mockFacilityId, name: 'Vessel A' },
      asset: null,
      checklistItems: [],
      comments: [],
      approval: {
        recordId: '00000000-0000-4000-8000-000000000006',
        status: 'PENDING',
        reviewComment: null,
      },
      assignee: null,
      costs: { labor: 0, parts: 0, other: 0, total: 0 },
    },
    timer: null,
    inventoryItems: [],
  })),
  commandWorkOrder: jest.fn(),
};

const mockRuntime = {
  field: new MobileFieldOperationsRuntime({ getApi: () => mockApi as never, getContext: () => mockContext }),
};

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ recordId: mockWorkOrderId, kind: 'WORK_ORDER' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({
    runtime: mockRuntime,
    snapshot: {
      phase: 'READY',
      online: true,
      principal: {
        protocolVersion: 2,
        schemaVersion: 1,
        companyId: mockCompanyId,
        principalId: mockPrincipalId,
        email: 'manager@example.test',
        displayName: 'Manager',
        role: 'MANAGER',
        assignedFacilityIds: [mockFacilityId],
        authzVersion: 7,
        issuedAt: '2026-08-12T09:00:00.000Z',
      },
      activeFacility: mockContext.facility,
    },
  }),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('en');
});

test('surfaces the production approval boundary and never exposes an enabled mutation', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <WorkBoard />
    </QueryClientProvider>,
  );

  await waitFor(() => expect(view.getByTestId('work-approval-unavailable')).toBeOnTheScreen());
  expect(view.getByTestId('work-approve')).toBeDisabled();
  expect(view.getByTestId('work-correction')).toBeDisabled();
  expect(mockApi.commandWorkOrder).not.toHaveBeenCalled();
});
