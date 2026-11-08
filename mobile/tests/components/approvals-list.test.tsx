import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import { ApprovalsList } from '@/components/WorkBoard';
import i18n from '@/i18n';
import { MobileFieldOperationsRuntime, type MobileFieldContext } from '@/runtime/fieldOperations';

const companyId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const facilityId = '00000000-0000-4000-8000-000000000003';
const pendingId = '00000000-0000-4000-8000-0000000000a1';
const approvedId = '00000000-0000-4000-8000-0000000000a2';
const openId = '00000000-0000-4000-8000-0000000000a3';

const baseContext: MobileFieldContext = {
  online: true,
  phase: 'READY',
  accountAccessMode: 'FULL',
  accountAccessRevision: 'a'.repeat(64),
  authorizationRevision: 'wire-revision-a',
  writeAuthority: 'FULL',
  deviceId: '00000000-0000-4000-8000-000000000005',
  principal: { companyId, principalId, role: 'MANAGER', authzVersion: 7 },
  facility: {
    id: facilityId,
    name: 'Vessel A',
    manifest: {
      protocolVersion: 2, schemaVersion: 1, companyId, facilityId, sector: 'MARITIME',
      capabilities: { 'work-orders.read': true, 'work-orders.write': true },
      terminology: {}, authzVersion: 7, issuedAt: '2026-08-12T09:00:00.000Z',
    },
  },
  killSwitches: {
    mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false,
    pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: false,
  },
};
let mockContext = baseContext;
let mockOnline = true;
let mockPhase = 'READY';

const inboxItem = (recordId: string, title: string, state = 'COMPLETED') => ({
  kind: 'WORK_ORDER', recordId, title, state, priority: 'HIGH',
  updatedAt: '2026-08-12T09:00:00.000Z', allowedActions: ['OPEN'],
});
const workOrder = (id: string, approval: { status: string } | null) => ({
  workOrder: {
    id, workOrderNumber: null, title: 'Order', description: null, type: 'PREVENTIVE', priority: 'HIGH',
    status: 'COMPLETED', version: 7, dueDate: null, updatedAt: '2026-08-12T09:00:00.000Z',
    waitReasonCode: null, waitReasonNote: null, waitingSince: null,
    facility: { id: facilityId, name: 'Vessel A' }, asset: null, checklistItems: [], comments: [],
    approval: approval ? { recordId: '00000000-0000-4000-8000-000000000006', reviewComment: null, ...approval } : null,
  },
  timer: null,
  inventoryItems: [],
});

const mockApi = {
  inbox: jest.fn(async () => ({
    items: [
      inboxItem(pendingId, 'Pump service'),
      inboxItem(approvedId, 'Already approved'),
      inboxItem(openId, 'Still open', 'IN_PROGRESS'),
    ],
  })),
  getWorkOrder: jest.fn(async (_facilityId: string, id: string) => workOrder(id, id === pendingId ? { status: 'PENDING' } : { status: 'APPROVED' })),
};
const mockRuntime = {
  field: new MobileFieldOperationsRuntime({ getApi: () => mockApi as never, getContext: () => mockContext }),
};
jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({
    runtime: mockRuntime,
    snapshot: { phase: mockPhase, online: mockOnline, principal: mockContext.principal, activeFacility: mockContext.facility },
  }),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  mockApi.getWorkOrder.mockImplementation(async (_facilityId: string, id: string) => workOrder(id, id === pendingId ? { status: 'PENDING' } : { status: 'APPROVED' }));
  mockContext = baseContext;
  mockOnline = true;
  mockPhase = 'READY';
  await i18n.changeLanguage('en');
});

function renderApprovals(onOpen = jest.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const view = render(<QueryClientProvider client={client}><ApprovalsList onOpen={onOpen} /></QueryClientProvider>);
  return { onOpen, view };
}

test('lists only completed work orders that still await review', async () => {
  const { onOpen, view } = renderApprovals();
  await waitFor(() => expect(view.getByTestId(`work-${pendingId}`)).toBeOnTheScreen());
  await waitFor(() => expect(view.queryByTestId(`work-${approvedId}`)).toBeNull());
  expect(view.queryByTestId(`work-${openId}`)).toBeNull();
  expect(view.getByText('Awaiting review')).toBeOnTheScreen();
  // Verified through the existing work-order detail query, once per completed item.
  expect(mockApi.getWorkOrder).toHaveBeenCalledTimes(2);
  fireEvent.press(view.getByTestId(`work-${pendingId}`));
  expect(onOpen).toHaveBeenCalledWith(pendingId);
});

test('shows the empty state when no completed order awaits review', async () => {
  mockApi.getWorkOrder.mockImplementation(async (_facilityId: string, id: string) => workOrder(id, { status: 'APPROVED' }));
  const { view } = renderApprovals();
  await waitFor(() => expect(view.getByText('Nothing awaiting approval')).toBeOnTheScreen());
  expect(view.queryByTestId(`work-${pendingId}`)).toBeNull();
});

test('fails closed for roles that cannot review', async () => {
  mockContext = { ...baseContext, principal: { ...baseContext.principal!, role: 'TECHNICIAN' } };
  const { view } = renderApprovals();
  expect(view.getByTestId('approvals-denied')).toBeOnTheScreen();
  expect(mockApi.getWorkOrder).not.toHaveBeenCalled();
});

test('an item whose detail query is disabled settles as unverified instead of a permanent skeleton', async () => {
  // Online per the snapshot, but the snapshot phase is not READY: the inbox still loads, useWorkDetail is disabled.
  mockPhase = 'OFFLINE_READY';
  const { view } = renderApprovals();
  await waitFor(() => expect(view.getByTestId(`work-${pendingId}`)).toBeOnTheScreen());
  expect(view.queryByTestId(`work-${pendingId}-checking`)).toBeNull();
  expect(view.getByTestId(`work-${approvedId}`)).toBeOnTheScreen();
  expect(view.getAllByText('Completed').length).toBe(2);
  expect(mockApi.getWorkOrder).not.toHaveBeenCalled();
});
