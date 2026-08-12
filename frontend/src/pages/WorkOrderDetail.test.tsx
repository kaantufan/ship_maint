import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockWorkOrdersAPI, mockDocumentsAPI, mockToast, mockNavigate, mockAuthState } = vi.hoisted(() => ({
    mockWorkOrdersAPI: {
        getById: vi.fn(),
        getComments: vi.fn(),
        changeStatus: vi.fn(),
        complete: vi.fn(),
        addChecklistItem: vi.fn(),
        toggleChecklistItem: vi.fn(),
        deleteChecklistItem: vi.fn(),
        setWaitingReason: vi.fn(),
    },
    mockDocumentsAPI: {
        openDownload: vi.fn(),
        uploadForWorkOrder: vi.fn(),
    },
    mockToast: { success: vi.fn(), error: vi.fn() },
    mockNavigate: vi.fn(),
    mockAuthState: { user: { id: 'viewer-1', role: 'VIEWER' } },
}));

vi.mock('../services/api', () => ({
    workOrdersAPI: mockWorkOrdersAPI,
    documentsAPI: mockDocumentsAPI,
}));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: unknown) => ({
            'manuals.download': 'Download',
            'common.downloadFailed': 'Download failed',
        } as Record<string, string>)[key] ?? (typeof fallback === 'string' ? fallback : key),
    }),
}));
vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useParams: () => ({ id: 'wo-1' }),
    useNavigate: () => mockNavigate,
}));
vi.mock('../store/authStore', () => ({
    useAuthStore: () => mockAuthState,
    isAdmin: () => false,
    hasPermission: () => mockAuthState.user.role === 'MANAGER',
    isRoleAtLeast: (user: { role: string } | null, minimumRole: string) => {
        const hierarchy = ['REQUESTER', 'VIEWER', 'TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN'];
        return !!user && hierarchy.indexOf(user.role) >= hierarchy.indexOf(minimumRole);
    },
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', system: 'System', part: 'Part' }),
}));
vi.mock('../hooks/useSocket', () => ({
    useSocket: () => ({ socket: null, isConnected: false }),
}));
vi.mock('../components/workorders/CommentPanel', () => ({
    CommentPanel: () => null,
}));
vi.mock('../components/workorders/CommentInput', () => ({
    CommentInput: () => null,
}));
vi.mock('../components/workorders/WorkOrderMaterials', () => ({
    default: () => null,
}));
vi.mock('../components/workorders/WorkOrderCopilot', () => ({
    default: ({ workOrderId }: { workOrderId: string }) => (
        <div data-testid="work-order-copilot">{workOrderId}</div>
    ),
}));

import WorkOrderDetail from './WorkOrderDetail';
import { queryKeys } from '../services/queryKeys';

function renderWorkOrder() {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false, gcTime: Infinity },
            mutations: { retry: false },
        },
    });
    const rendered = render(
        <QueryClientProvider client={client}>
            <WorkOrderDetail />
        </QueryClientProvider>
    );
    return { ...rendered, client };
}

function buildWorkOrder(overrides: Record<string, unknown> = {}) {
    return {
        id: 'wo-1',
        workOrderNumber: 'WO-001',
        title: 'Inspect pump',
        type: 'PLANNED',
        status: 'DRAFT',
        priority: 'MEDIUM',
        version: 1,
        facilityId: 'facility-1',
        checklist: [],
        documents: [],
        createdAt: '2026-07-11T09:00:00.000Z',
        ...overrides,
    };
}

describe('WorkOrderDetail', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user = { id: 'viewer-1', role: 'VIEWER' };
        mockWorkOrdersAPI.getComments.mockResolvedValue({ data: { comments: [] } });
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({
                status: 'COMPLETED',
                documents: [{
                    id: 'doc-1',
                    fileName: 'inspection.pdf',
                    fileSize: 2048,
                    createdAt: '2026-07-11T10:00:00.000Z',
                }],
            }),
        });
        mockDocumentsAPI.openDownload.mockResolvedValue(undefined);
        mockDocumentsAPI.uploadForWorkOrder.mockResolvedValue({ data: { id: 'doc-2' } });
        mockWorkOrdersAPI.changeStatus.mockResolvedValue({ data: { status: 'OPEN', version: 2 } });
        mockWorkOrdersAPI.complete.mockResolvedValue({ data: { status: 'COMPLETED', version: 2 } });
        mockWorkOrdersAPI.addChecklistItem.mockResolvedValue({ data: { id: 'check-2' } });
        mockWorkOrdersAPI.toggleChecklistItem.mockResolvedValue({ data: { isCompleted: true } });
        mockWorkOrdersAPI.deleteChecklistItem.mockResolvedValue({ data: { success: true } });
        mockWorkOrdersAPI.setWaitingReason.mockResolvedValue({ data: { waitReasonCode: 'WAITING_PART' } });
    });

    it('routes the document action through the authenticated popup service', async () => {
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

        expect(mockDocumentsAPI.openDownload).toHaveBeenCalledWith('doc-1');
        expect(screen.queryByRole('link', { name: 'Download' })).not.toBeInTheDocument();
    });

    it('renders the read-only copilot only for roles allowed to view work-order evidence', async () => {
        renderWorkOrder();

        expect(await screen.findByTestId('work-order-copilot')).toHaveTextContent('wo-1');
    });

    it('surfaces a translated failure when the download preflight fails', async () => {
        mockDocumentsAPI.openDownload.mockRejectedValue(new Error('expired'));
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Download failed'));
    });

    it('invalidates parameterized work-order lists after a detail status write', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder(),
        });
        const { client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1', status: 'DRAFT' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.start' }));

        await waitFor(() => expect(mockWorkOrdersAPI.changeStatus).toHaveBeenCalledWith('wo-1', 'OPEN', 1));
        expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    });

    it('refreshes work-order caches after a document upload', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder() });
        const { container, client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });
        await screen.findByRole('button', { name: 'Add Document' });
        const input = container.querySelector<HTMLInputElement>('input[type="file"]');
        const file = new File(['manual'], 'manual.pdf', { type: 'application/pdf' });

        fireEvent.change(input!, { target: { files: [file] } });

        await waitFor(() => expect(mockDocumentsAPI.uploadForWorkOrder).toHaveBeenCalledWith('wo-1', file));
        await waitFor(() => expect(client.getQueryState(listKey)?.isInvalidated).toBe(true));
    });

    it('refreshes stale work-order caches after a status conflict', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder() });
        mockWorkOrdersAPI.changeStatus.mockRejectedValue({ response: { status: 409 } });
        const { client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.start' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('workOrders.recordModifiedRefresh'));
        expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    });

    it.each([
        { outcome: 'success', expectedToast: 'workOrders.completedToast' },
        { outcome: 'conflict', expectedToast: 'workOrders.woModifiedRefresh' },
    ])('refreshes caches when completion ends with $outcome', async ({ outcome, expectedToast }) => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({ status: 'IN_PROGRESS' }),
        });
        if (outcome === 'conflict') {
            mockWorkOrdersAPI.complete.mockRejectedValue({ response: { status: 409 } });
        }
        const { client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
        const completeButtons = await screen.findAllByRole('button', { name: 'workOrders.complete' });
        fireEvent.click(completeButtons[completeButtons.length - 1]);

        await waitFor(() => expect(mockWorkOrdersAPI.complete).toHaveBeenCalledWith('wo-1', {
            workDescription: 'Inspect pump',
            actualHours: undefined,
            notes: undefined,
            version: 1,
        }));
        await waitFor(() => expect(mockToast[outcome === 'success' ? 'success' : 'error']).toHaveBeenCalledWith(expectedToast));
        expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    });

    it.each([400, 403])('renders the canonical completion error message for HTTP %s', async (status) => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({ status: 'IN_PROGRESS' }),
        });
        mockWorkOrdersAPI.complete.mockRejectedValue({
            response: {
                status,
                data: {
                    error: {
                        code: status === 400 ? 'INVALID_COMPLETION' : 'FORBIDDEN',
                        message: 'Completion is not allowed for this work order',
                    },
                },
            },
        });
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
        const completeButtons = await screen.findAllByRole('button', { name: 'workOrders.complete' });
        fireEvent.click(completeButtons[completeButtons.length - 1]);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'Completion is not allowed for this work order'
        ));
        expect(mockToast.success).not.toHaveBeenCalledWith('workOrders.completedToast');
    });

    it('refreshes caches immediately after toggling a checklist item', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({
                status: 'OPEN',
                checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: false }],
            }),
        });
        const { client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

        const checklistText = await screen.findByText('Inspect seal');
        const checklistRow = checklistText.parentElement!;
        const checklistButtons = checklistRow.querySelectorAll('button');
        fireEvent.click(checklistButtons[0]);

        await waitFor(() => expect(mockWorkOrdersAPI.toggleChecklistItem).toHaveBeenCalledWith('wo-1', 'check-1'));
        await waitFor(() => expect(client.getQueryState(listKey)?.isInvalidated).toBe(true));
    });

    it('refreshes caches immediately after deleting a checklist item', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({
                status: 'OPEN',
                checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: false }],
            }),
        });
        const { client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

        const checklistText = await screen.findByText('Inspect seal');
        const checklistRow = checklistText.parentElement!;
        const checklistButtons = checklistRow.querySelectorAll('button');
        fireEvent.click(checklistButtons[1]);

        await waitFor(() => expect(mockWorkOrdersAPI.deleteChecklistItem).toHaveBeenCalledWith('wo-1', 'check-1'));
        await waitFor(() => expect(client.getQueryState(listKey)?.isInvalidated).toBe(true));
    });

    it('refreshes caches immediately after adding a checklist item', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({ status: 'OPEN' }),
        });
        const { client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

        const newItemInput = await screen.findByPlaceholderText('Add new step...');
        fireEvent.change(newItemInput, { target: { value: 'Verify pressure' } });
        fireEvent.keyDown(newItemInput, { key: 'Enter' });

        await waitFor(() => expect(mockWorkOrdersAPI.addChecklistItem).toHaveBeenCalledWith('wo-1', 'Verify pressure'));
        await waitFor(() => expect(client.getQueryState(listKey)?.isInvalidated).toBe(true));
    });

    it('refreshes caches after saving a waiting reason', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({ status: 'OPEN' }),
        });
        const { client } = renderWorkOrder();
        const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
        client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

        fireEvent.click(await screen.findByRole('button', { name: 'Set Waiting Reason' }));
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'WAITING_PART' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(mockWorkOrdersAPI.setWaitingReason).toHaveBeenCalledWith('wo-1', {
            waitReasonCode: 'WAITING_PART',
            waitReasonNote: null,
        }));
        expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    });

    it.each(['VIEWER', 'REQUESTER'] as const)(
        'does not expose write controls to an assigned %s',
        async (role) => {
            const userId = `${role.toLowerCase()}-1`;
            mockAuthState.user = { id: userId, role };
            mockWorkOrdersAPI.getById.mockResolvedValue({
                data: buildWorkOrder({
                    status: 'IN_PROGRESS',
                    assignedToId: userId,
                    checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: false }],
                }),
            });
            const { container } = renderWorkOrder();

            const checklistText = await screen.findByText('Inspect seal');
            expect(screen.queryByRole('button', { name: 'workOrders.complete' })).not.toBeInTheDocument();
            expect(screen.queryByPlaceholderText('Add new step...')).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Set Waiting Reason' })).not.toBeInTheDocument();
            expect(checklistText.parentElement?.querySelectorAll('button')).toHaveLength(0);
            expect(container.querySelector('button[class*="text-n-crit/60"]')).not.toBeInTheDocument();
            if (role === 'REQUESTER') {
                expect(screen.queryByTestId('work-order-copilot')).not.toBeInTheDocument();
            }
        }
    );

    it('preserves operational controls for an assigned technician', async () => {
        mockAuthState.user = { id: 'technician-1', role: 'TECHNICIAN' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({
                status: 'IN_PROGRESS',
                assignedToId: 'technician-1',
                checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: false }],
            }),
        });
        renderWorkOrder();

        const checklistText = await screen.findByText('Inspect seal');
        expect(screen.getByRole('button', { name: 'workOrders.complete' })).toBeInTheDocument();
        expect(screen.getByPlaceholderText('Add new step...')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Set Waiting Reason' })).toBeInTheDocument();
        expect(checklistText.parentElement?.querySelectorAll('button')).toHaveLength(2);
    });
});
