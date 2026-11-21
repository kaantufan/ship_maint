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

const inboxItem = (recordId: string, title: string, state = 'COMPLETED', approvalStatus?: string | null) => ({
  kind: 'WORK_ORDER', recordId, title, state, priority: 'HIGH',
  updatedAt: '2026-08-12T09:00:00.000Z', allowedActions: ['OPEN'],
  assigneeName: 'Tech One',
  ...(approvalStatus === undefined ? {} : { approvalStatus }),
});
const legacyId = '00000000-0000-4000-8000-0000000000a4';
const noRecordId = '00000000-0000-4000-8000-0000000000a5';
const defaultItems = () => [
  inboxItem(pendingId, 'Pump service', 'COMPLETED', 'PENDING'),
  inboxItem(approvedId, 'Already approved', 'COMPLETED', 'APPROVED'),
  inboxItem(noRecordId, 'No review record', 'COMPLETED', null),
  inboxItem(openId, 'Still open', 'IN_PROGRESS', 'PENDING'),
];

const mockApi = {
  inbox: jest.fn(async () => ({ items: defaultItems() })),
  getWorkOrder: jest.fn(),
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
  mockApi.inbox.mockImplementation(async () => ({ items: defaultItems() }));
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

test('lists only completed work orders whose inbox approval status is pending, without detail fetches', async () => {
  const { onOpen, view } = renderApprovals();
  await waitFor(() => expect(view.getByTestId(`work-${pendingId}`)).toBeOnTheScreen());
  expect(view.queryByTestId(`work-${approvedId}`)).toBeNull();
  expect(view.queryByTestId(`work-${noRecordId}`)).toBeNull();
  expect(view.queryByTestId(`work-${openId}`)).toBeNull();
  expect(view.getByText('Awaiting review')).toBeOnTheScreen();
  expect(view.getByText(/Tech One/)).toBeOnTheScreen();
  expect(mockApi.getWorkOrder).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId(`work-${pendingId}`));
  expect(onOpen).toHaveBeenCalledWith(pendingId);
});

test('shows the empty state when no completed order awaits review', async () => {
  mockApi.inbox.mockImplementation(async () => ({ items: [inboxItem(approvedId, 'Already approved', 'COMPLETED', 'APPROVED')] }));
  const { view } = renderApprovals();
  await waitFor(() => expect(view.getByText('Nothing awaiting approval')).toBeOnTheScreen());
  expect(view.queryByTestId(`work-${approvedId}`)).toBeNull();
});

test('fails closed for roles that cannot review', async () => {
  mockContext = { ...baseContext, principal: { ...baseContext.principal!, role: 'TECHNICIAN' } };
  const { view } = renderApprovals();
  expect(view.getByTestId('approvals-denied')).toBeOnTheScreen();
  expect(view.queryByTestId(`work-${pendingId}`)).toBeNull();
});

test('an inbox item without approval status (cached before the field existed) stays listed as completed', async () => {
  mockApi.inbox.mockImplementation(async () => ({ items: [inboxItem(legacyId, 'Legacy cache entry')] }));
  const { view } = renderApprovals();
  await waitFor(() => expect(view.getByTestId(`work-${legacyId}`)).toBeOnTheScreen());
  expect(view.getByText('Completed')).toBeOnTheScreen();
  expect(view.queryByText('Awaiting review')).toBeNull();
  expect(mockApi.getWorkOrder).not.toHaveBeenCalled();
});
