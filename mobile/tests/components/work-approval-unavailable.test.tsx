import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { WorkOrderDetail } from '@/components/WorkBoard';
import i18n from '@/i18n';
import tokens from '@/design/tokens.json';
import { MobileApiError } from '@/api/client';
import { MobileFieldOperationsRuntime, type MobileFieldContext } from '@/runtime/fieldOperations';

const mockCompanyId = '00000000-0000-4000-8000-000000000001';
const mockPrincipalId = '00000000-0000-4000-8000-000000000002';
const mockFacilityId = '00000000-0000-4000-8000-000000000003';
const mockWorkOrderId = '00000000-0000-4000-8000-000000000004';

const baseContext: MobileFieldContext = {
  online: true,
  phase: 'READY',
  accountAccessMode: 'FULL',
  accountAccessRevision: 'a'.repeat(64),
  authorizationRevision: 'wire-revision-a',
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
let mockContext = baseContext;
let mockWorkStatus = 'COMPLETED';
let mockChecklist: unknown[] = [];
let mockComments: unknown[] = [];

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
      status: mockWorkStatus,
      version: 7,
      dueDate: null,
      updatedAt: '2026-08-12T09:00:00.000Z',
      waitReasonCode: null,
      waitReasonNote: null,
      waitingSince: null,
      facility: { id: mockFacilityId, name: 'Vessel A' },
      asset: null,
      checklistItems: mockChecklist,
      comments: mockComments,
      approval: {
        recordId: '00000000-0000-4000-8000-000000000006',
        status: 'PENDING',
        reviewComment: null,
      },
      assignee: null,
      ...(['TECHNICIAN', 'VIEWER'].includes(mockContext.principal?.role ?? '')
        ? {}
        : { costs: { labor: 0, parts: 0, other: 0, total: 0 } }),
    },
    timer: null,
    inventoryItems: [],
  })),
  commandWorkOrder: jest.fn(async (
    _workOrderId?: string,
    _input?: unknown,
    _signal?: AbortSignal,
  ): Promise<unknown> => ({
    review: {
      workOrderId: mockWorkOrderId,
      recordId: '00000000-0000-4000-8000-000000000006',
      command: 'APPROVE',
      status: 'APPROVED',
      expectedVersion: 7,
      reviewedAt: '2026-08-27T08:00:00.000Z',
    },
    replayed: false,
  })),
};

const mockRuntime = {
  field: new MobileFieldOperationsRuntime({ getApi: () => mockApi as never, getContext: () => mockContext }),
};

const baseSnapshot = {
  phase: 'READY',
  online: true,
  writeAuthority: 'FULL',
  accountAccess: { mode: 'FULL' },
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
  activeFacility: baseContext.facility,
};
let mockSnapshot = baseSnapshot;

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({
    runtime: mockRuntime,
    snapshot: mockSnapshot,
  }),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  mockContext = baseContext;
  mockWorkStatus = 'COMPLETED';
  mockChecklist = [];
  mockComments = [];
  mockSnapshot = baseSnapshot;
  await i18n.changeLanguage('en');
});

function renderWorkBoard(client = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
}), mode: 'work' | 'review' = 'work') {
  return {
    client,
    view: render(
      <QueryClientProvider client={client}>
        <WorkOrderDetail mode={mode} workOrderId={mockWorkOrderId} />
      </QueryClientProvider>,
    ),
  };
}

async function flushQueryNotifications() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

test('exposes enabled supervisor review controls only with current online write authority', async () => {
  const { view } = renderWorkBoard();

  await waitFor(() => expect(view.getByTestId('work-approve')).toBeEnabled());
  expect(view.getByTestId('work-correction')).toBeDisabled();
  expect(view.getByTestId('work-review-comment')).toBeOnTheScreen();
  expect(view.queryByTestId('work-approval-unavailable')).toBeNull();
});

test('deduplicates same-tick approval taps with one stable idempotency wire and renders only a bounded receipt', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  let resolve!: (value: unknown) => void;
  mockApi.commandWorkOrder.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const { view } = renderWorkBoard(client);

  await waitFor(() => expect(view.getByTestId('work-approve')).toBeEnabled());
  fireEvent.press(view.getByTestId('work-approve'));
  fireEvent.press(view.getByTestId('work-approve'));
  await waitFor(() => expect(mockApi.commandWorkOrder).toHaveBeenCalledTimes(1));
  const wire = (mockApi.commandWorkOrder.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
  expect(wire).toMatchObject({
    command: 'APPROVE', expectedVersion: 7, facilityId: mockFacilityId,
  });
  expect(wire.idempotencyKey).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));

  resolve({
    review: {
      workOrderId: mockWorkOrderId,
      recordId: '00000000-0000-4000-8000-000000000006',
      command: 'APPROVE', status: 'APPROVED', expectedVersion: 7,
      reviewedAt: '2026-08-27T08:00:00.000Z',
    },
    replayed: false,
  });
  await waitFor(() => expect(view.getByTestId('work-review-receipt')).toBeOnTheScreen());
  expect(view.getByTestId('work-review-receipt')).toHaveTextContent(/Approved/);
  expect(view.getByTestId('work-review-receipt')).toHaveTextContent(/Recorded/);
  expect(view.queryByText(mockWorkOrderId)).toBeNull();
  expect(view.queryByText('00000000-0000-4000-8000-000000000006')).toBeNull();
  expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ predicate: expect.any(Function) }));
  const predicate = invalidate.mock.calls.find(
    (call) => typeof call[0]?.predicate === 'function',
  )?.[0]?.predicate;
  const queryKey = (overrides: {
    companyId?: string;
    principalId?: string;
    facilityId?: string;
    authzVersion?: number;
    authorizationRevision?: string;
    deviceId?: string;
  } = {}) => [
    'mobile-field', 'work-order',
    overrides.companyId ?? mockCompanyId,
    overrides.principalId ?? mockPrincipalId,
    overrides.facilityId ?? mockFacilityId,
    overrides.authzVersion ?? 7,
    overrides.authorizationRevision ?? 'wire-revision-a',
    overrides.deviceId ?? '00000000-0000-4000-8000-000000000005',
    'MANAGER', 'capability-fingerprint', 'query-hash',
  ];
  expect(predicate?.({ queryKey: queryKey() } as never)).toBe(true);
  expect(predicate?.({ queryKey: queryKey({ authorizationRevision: 'wire-revision-b' }) } as never)).toBe(false);
  expect(predicate?.({ queryKey: queryKey({ deviceId: '00000000-0000-4000-8000-000000000099' }) } as never)).toBe(false);
  expect(predicate?.({ queryKey: queryKey({ companyId: '00000000-0000-4000-8000-000000000099' }) } as never)).toBe(false);
  expect(predicate?.({ queryKey: queryKey({ principalId: '00000000-0000-4000-8000-000000000099' }) } as never)).toBe(false);
  expect(predicate?.({ queryKey: queryKey({ facilityId: '00000000-0000-4000-8000-000000000099' }) } as never)).toBe(false);
  expect(predicate?.({ queryKey: queryKey({ authzVersion: 8 }) } as never)).toBe(false);
});

test('normalizes and bounds the correction comment before the one permitted wire call', async () => {
  mockApi.commandWorkOrder.mockResolvedValueOnce({
    review: {
      workOrderId: mockWorkOrderId,
      recordId: '00000000-0000-4000-8000-000000000006',
      command: 'REQUEST_CORRECTION', status: 'REJECTED', expectedVersion: 7,
      reviewedAt: '2026-08-27T08:00:00.000Z',
    },
    replayed: false,
  });
  const { view } = renderWorkBoard();

  await waitFor(() => expect(view.getByTestId('work-review-comment')).toBeOnTheScreen());
  fireEvent.changeText(view.getByTestId('work-review-comment'), '  Evidence is incomplete  ');
  expect(view.getByTestId('work-correction')).toBeEnabled();
  fireEvent.press(view.getByTestId('work-correction'));
  await waitFor(() => expect(mockApi.commandWorkOrder).toHaveBeenCalledTimes(1));
  expect(mockApi.commandWorkOrder.mock.calls[0]?.[1]).toMatchObject({
    command: 'REQUEST_CORRECTION', reviewComment: 'Evidence is incomplete', expectedVersion: 7,
  });
});

test('reuses the stable idempotency key after a lost response', async () => {
  mockApi.commandWorkOrder
    .mockRejectedValueOnce(new Error('network response lost'))
    .mockResolvedValueOnce({
      review: {
        workOrderId: mockWorkOrderId,
        recordId: '00000000-0000-4000-8000-000000000006',
        command: 'APPROVE', status: 'APPROVED', expectedVersion: 7,
        reviewedAt: '2026-08-27T08:00:00.000Z',
      },
      replayed: true,
    });
  const { view } = renderWorkBoard();

  await waitFor(() => expect(view.getByTestId('work-approve')).toBeEnabled());
  fireEvent.press(view.getByTestId('work-approve'));
  await waitFor(() => expect(view.getByText('The work-order command was not applied. Refresh before retrying.')).toBeOnTheScreen());
  await waitFor(() => expect(view.getByTestId('work-approve')).toBeEnabled());
  const firstKey = (mockApi.commandWorkOrder.mock.calls[0]?.[1] as { idempotencyKey: string }).idempotencyKey;

  fireEvent.press(view.getByTestId('work-approve'));
  await waitFor(() => expect(view.getByTestId('work-review-receipt')).toBeOnTheScreen());
  const secondKey = (mockApi.commandWorkOrder.mock.calls[1]?.[1] as { idempotencyKey: string }).idempotencyKey;
  expect(secondKey).toBe(firstKey);
  expect(mockApi.commandWorkOrder).toHaveBeenCalledTimes(2);
});

test.each([
  ['TECHNICIAN', 'work-detail-card'],
  ['VIEWER', 'work-detail-card'],
  ['REQUESTER', 'field-loading'],
] as const)('never exposes supervisor review controls to %s', async (role, terminalState) => {
  mockContext = { ...baseContext, principal: { ...baseContext.principal!, role } };
  const { view } = renderWorkBoard();
  await waitFor(() => expect(view.getByTestId(terminalState)).toBeOnTheScreen());
  await flushQueryNotifications();
  expect(view.queryByTestId('work-approve')).toBeNull();
  expect(view.queryByTestId('work-correction')).toBeNull();
  },
);

test.each([
  ['offline', { online: false }, { online: false }],
  ['read-only', { accountAccessMode: 'READ_ONLY' as const }, { accountAccess: { mode: 'READ_ONLY' } }],
  ['stale authority', { writeAuthority: 'FROZEN' as const }, { writeAuthority: 'FROZEN' }],
] as const)('keeps %s supervisor review fail-closed', async (_state, contextOverride, snapshotOverride) => {
  mockContext = {
    ...baseContext,
    ...contextOverride,
    principal: { ...baseContext.principal!, role: 'MANAGER' },
  };
  mockSnapshot = { ...baseSnapshot, ...snapshotOverride } as typeof baseSnapshot;
  const { view } = renderWorkBoard();

  if (_state === 'offline') {
    await waitFor(() => expect(view.getByTestId('field-offline-no-cache')).toBeOnTheScreen());
    await flushQueryNotifications();
    expect(view.queryByTestId('work-approve')).toBeNull();
  } else {
    await waitFor(() => expect(view.getByTestId('work-approve')).toBeDisabled());
    fireEvent.press(view.getByTestId('work-approve'));
  }
  expect(mockApi.commandWorkOrder).not.toHaveBeenCalled();
});

test.each([
  ['version conflict', new MobileApiError(409, 'MOBILE_VERSION_CONFLICT', 'postgres://secret-host/raw-stack', null)],
  ['authority change', new MobileApiError(401, 'MOBILE_AUTHORIZATION_CHANGED', 'postgres://secret-host/raw-stack', null)],
  ['network failure', new Error('postgres://secret-host/raw-stack')],
] as const)('shows reviewed safe copy without leaking a %s error', async (_kind, error) => {
  mockApi.commandWorkOrder.mockRejectedValueOnce(error);
  const { view } = renderWorkBoard();

  await waitFor(() => expect(view.getByTestId('work-approve')).toBeEnabled());
  fireEvent.press(view.getByTestId('work-approve'));
  await waitFor(() => expect(view.getByText('The work-order command was not applied. Refresh before retrying.')).toBeOnTheScreen());
  expect(view.queryByText(/secret-host|raw-stack/)).toBeNull();
});

describe('review mode', () => {
  const renderReview = () => renderWorkBoard(undefined, 'review');
  const background = (view: ReturnType<typeof render>, testID: string) => StyleSheet.flatten(view.getByTestId(testID).props.style).backgroundColor;

  test('pins approve as the primary action and explains why correction is disabled', async () => {
    const { view } = renderReview();
    await waitFor(() => expect(view.getByTestId('work-approve')).toBeEnabled());
    const footer = view.getByTestId('pinned-footer');
    expect(within(footer).getByTestId('work-approve')).toBeOnTheScreen();
    expect(within(footer).getByTestId('work-correction')).toBeOnTheScreen();
    expect(background(view, 'work-approve')).toBe(tokens.color.light.action);
    expect(background(view, 'work-correction')).not.toBe(tokens.color.light.action);
    expect(view.getByTestId('work-correction')).toBeDisabled();
    expect(view.getByTestId('work-correction-disabled-reason')).toHaveTextContent('Write a note to request a correction');

    fireEvent.changeText(view.getByTestId('work-review-comment'), 'Evidence is incomplete');
    expect(view.getByTestId('work-correction')).toBeEnabled();
    expect(view.queryByTestId('work-correction-disabled-reason')).toBeNull();
  });

  test('keeps the same review command path and shows the receipt in the body', async () => {
    const { view } = renderReview();
    await waitFor(() => expect(view.getByTestId('work-approve')).toBeEnabled());
    expect(within(view.getByTestId('work-review-summary')).getByTestId('work-review-comments')).toHaveTextContent(/Comments:\D*0/);
    fireEvent.press(view.getByTestId('work-approve'));
    await waitFor(() => expect(view.getByTestId('work-review-receipt')).toBeOnTheScreen());
    expect(mockApi.commandWorkOrder).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('pinned-footer')).toBeNull();
  });

  test('never offers defer to a reviewer, whatever the work status', async () => {
    mockWorkStatus = 'IN_PROGRESS';
    const { view } = renderReview();
    await waitFor(() => expect(view.getByTestId('work-approve')).toBeOnTheScreen());
    expect(view.queryByTestId('work-defer')).toBeNull();
  });

  test('lists every checklist item with its state and the comments already in the payload', async () => {
    mockChecklist = [
      { id: '00000000-0000-4000-8000-0000000000a2', description: 'Area left operational', isCompleted: false, sortOrder: 1 },
      { id: '00000000-0000-4000-8000-0000000000a1', description: 'Isolation confirmed', isCompleted: true, sortOrder: 0 },
    ];
    mockComments = [
      { id: '00000000-0000-4000-8000-0000000000b1', content: 'Seal was worn', authorName: 'Tech', createdAt: '2026-08-12T09:00:00.000Z' },
      { id: '00000000-0000-4000-8000-0000000000b2', content: 'No author or time', authorName: null, createdAt: null },
    ];
    const { view } = renderReview();
    await waitFor(() => expect(view.getByTestId('work-approve')).toBeOnTheScreen());
    expect(view.getByTestId('work-review-checks')).toHaveTextContent(/Checks:\D*1\/2/);
    const done = view.getByTestId('work-review-check-00000000-0000-4000-8000-0000000000a1');
    expect(done).toHaveTextContent(/Isolation confirmed/);
    expect(done).toHaveTextContent(/Done/);
    expect(view.getByTestId('work-review-check-00000000-0000-4000-8000-0000000000a2')).toHaveTextContent(/Not done/);
    expect(view.getByTestId('work-review-comments')).toHaveTextContent(/Comments:\D*2/);
    expect(view.getByTestId('work-review-comment-00000000-0000-4000-8000-0000000000b1')).toHaveTextContent(/Seal was worn.*Tech/);
    expect(view.getByTestId('work-review-comment-00000000-0000-4000-8000-0000000000b2')).toHaveTextContent(/No author or time/);
  });
});

describe('defer in work mode', () => {
  test.each([['OPEN', true], ['IN_PROGRESS', true], ['COMPLETED', false], ['ON_HOLD', false], ['CANCELLED', false]])(
    'status %s shows defer: %s', async (status, shown) => {
      mockWorkStatus = status;
      const { view } = renderWorkBoard();
      await waitFor(() => expect(view.getByTestId('work-detail-card')).toBeOnTheScreen());
      if (shown) expect(view.getByTestId('work-defer')).toBeOnTheScreen();
      else expect(view.queryByTestId('work-defer')).toBeNull();
    },
  );
});

test('a refused pause says who may change the job instead of a generic failure', async () => {
  mockWorkStatus = 'IN_PROGRESS';
  mockApi.commandWorkOrder.mockRejectedValueOnce(new MobileApiError(403, 'MOBILE_WORK_EXECUTION_FORBIDDEN', 'raw', null));
  const { view } = renderWorkBoard();
  await waitFor(() => expect(view.getByTestId('work-defer')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('work-defer'));
  await waitFor(() => expect(view.getByTestId('work-command-error')).toHaveTextContent(i18n.t('field.work.executionForbidden')));
  expect(view.queryByText('raw')).toBeNull();
});
