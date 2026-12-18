import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockWorkOrdersAPI, mockDocumentsAPI, mockToast, mockNavigate, mockAuthState, commentInputProps, commentPanelProps } = vi.hoisted(() => ({
    commentPanelProps: { current: null as null | { comments: Array<{ id: string }>; onCommentsChange: (comments: Array<{ id: string }>) => void } },
    commentInputProps: { current: null as null | { canAttach?: boolean; onSubmit: (content: string, attachments: Array<{ documentId: string }>) => Promise<void> } },
    mockWorkOrdersAPI: {
        getById: vi.fn(),
        getComments: vi.fn(),
        changeStatus: vi.fn(),
        complete: vi.fn(),
        addChecklistItem: vi.fn(),
        toggleChecklistItem: vi.fn(),
        deleteChecklistItem: vi.fn(),
        setWaitingReason: vi.fn(),
        delete: vi.fn(),
        assign: vi.fn(),
        getAssignablePersonnel: vi.fn(),
        addComment: vi.fn(),
        getTimeEntries: vi.fn(),
    },
    mockDocumentsAPI: {
        openDownload: vi.fn(),
        uploadForWorkOrder: vi.fn(),
    },
    mockToast: { success: vi.fn(), error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() },
    mockNavigate: vi.fn(),
    mockAuthState: { user: { id: 'viewer-1', role: 'VIEWER' } as { id: string; role: string; permissions?: string[]; rank?: { id: string } } },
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
    hasPermission: (_user: unknown, permission: string) => mockAuthState.user.role === 'MANAGER'
        || Boolean(mockAuthState.user.permissions?.includes(permission)),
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
    CommentPanel: (props: NonNullable<typeof commentPanelProps.current>) => {
        commentPanelProps.current = props;
        return null;
    },
}));
vi.mock('../components/workorders/CommentInput', () => ({
    CommentInput: (props: NonNullable<typeof commentInputProps.current>) => {
        commentInputProps.current = props;
        return null;
    },
}));
vi.mock('../components/workorders/WorkOrderMaterials', () => ({
    default: () => null,
}));
vi.mock('../components/workorders/WorkOrderEditModal', () => ({
    default: ({ isOpen }: { isOpen: boolean }) => (isOpen ? <div data-testid="work-order-edit-modal" /> : null),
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
        mockWorkOrdersAPI.delete.mockResolvedValue({ data: { success: true } });
        mockWorkOrdersAPI.getTimeEntries.mockResolvedValue({ data: { timeEntries: [] } });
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
        const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));

        await waitFor(() => expect(mockWorkOrdersAPI.complete).toHaveBeenCalledWith('wo-1', {
            workDescription: 'Inspect pump',
            actualHours: undefined,
            notes: undefined,
            version: 1,
        }));
        await waitFor(() => expect(mockToast[outcome === 'success' ? 'success' : 'error']).toHaveBeenCalledWith(expectedToast));
        expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    });

    it('asks for the counter on a metered part, prefilled and not below the current value', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({
                status: 'IN_PROGRESS',
                part: { id: 'part-1', name: 'Main engine', runningHoursEnabled: true, currentRunningHours: 1500 },
            }),
        });
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
        const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
        const counter = within(dialog).getByLabelText('workOrders.completionCounter');
        expect(counter).toHaveValue(1500);

        fireEvent.change(counter, { target: { value: '1400' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('runningHours.valueTooLow');
        expect(mockWorkOrdersAPI.complete).not.toHaveBeenCalled();

        fireEvent.change(counter, { target: { value: '1520' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));
        await waitFor(() => expect(mockWorkOrdersAPI.complete).toHaveBeenCalledWith('wo-1', expect.objectContaining({
            runningHoursReading: 1520,
            version: 1,
        })));
    });

    it('leaves an untouched counter to the server, so a reading recorded meanwhile cannot make it too low', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({
                status: 'IN_PROGRESS',
                part: { id: 'part-1', name: 'Main engine', runningHoursEnabled: true, currentRunningHours: 1500 },
            }),
        });
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
        const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));

        await waitFor(() => expect(mockWorkOrdersAPI.complete).toHaveBeenCalled());
        expect(mockWorkOrdersAPI.complete.mock.calls[0][1].runningHoursReading).toBeUndefined();
    });

    it('refreshes the counter and says what it is now when the server finds the typed value too low', async () => {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        const atLoad = buildWorkOrder({
            status: 'IN_PROGRESS',
            part: { id: 'part-1', name: 'Main engine', runningHoursEnabled: true, currentRunningHours: 1000 },
        });
        mockWorkOrdersAPI.getById.mockResolvedValue({ data: atLoad });
        mockWorkOrdersAPI.complete.mockRejectedValue({ response: { status: 400, data: { success: false, error: 'Cannot record' } } });
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
        const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
        const counter = within(dialog).getByLabelText('workOrders.completionCounter');
        fireEvent.change(counter, { target: { value: '1005' } });
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: { ...atLoad, part: { id: 'part-1', name: 'Main engine', runningHoursEnabled: true, currentRunningHours: 1012 } },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));

        expect(await within(dialog).findByRole('alert')).toHaveTextContent('runningHours.valueTooLow');
        expect(counter).toHaveValue(1012);
        expect(mockToast.error).not.toHaveBeenCalled();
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
        const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));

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

    async function clickDeleteOnFirstChecklistRow() {
        const checklistText = await screen.findByText('Inspect seal');
        fireEvent.click(checklistText.parentElement!.querySelectorAll('button')[1]);
    }

    function checklistManagerOrder() {
        mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: buildWorkOrder({
                status: 'OPEN',
                checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: false }],
            }),
        });
    }

    it('hides a deleted checklist step at once and deletes it, refreshing caches, after the undo window', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            checklistManagerOrder();
            const { client } = renderWorkOrder();
            const listKey = queryKeys.workOrders.list({ facilityId: 'facility-1' });
            client.setQueryData(listKey, { data: [{ id: 'wo-1' }] });

            await clickDeleteOnFirstChecklistRow();

            await waitFor(() => expect(screen.queryByText('Inspect seal')).not.toBeInTheDocument());
            expect(mockToast.custom).toHaveBeenCalledTimes(1);
            expect(mockWorkOrdersAPI.deleteChecklistItem).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(5000);

            await waitFor(() => expect(mockWorkOrdersAPI.deleteChecklistItem).toHaveBeenCalledWith('wo-1', 'check-1'));
            await waitFor(() => expect(client.getQueryState(listKey)?.isInvalidated).toBe(true));
        } finally {
            vi.useRealTimers();
        }
    });

    it('restores the checklist step and never calls the API when the user presses Undo', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            checklistManagerOrder();
            renderWorkOrder();

            await clickDeleteOnFirstChecklistRow();
            await waitFor(() => expect(mockToast.custom).toHaveBeenCalled());
            const toastView = render(mockToast.custom.mock.calls[0][0]({ id: 'toast-1', visible: true }));
            fireEvent.click(within(toastView.container).getByRole('button'));

            expect(await screen.findByText('Inspect seal')).toBeInTheDocument();
            await vi.advanceTimersByTimeAsync(6000);
            expect(mockWorkOrdersAPI.deleteChecklistItem).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('tells the user when ticking a checklist step fails', async () => {
        checklistManagerOrder();
        mockWorkOrdersAPI.toggleChecklistItem.mockRejectedValueOnce(new Error('offline'));
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('checkbox', { name: 'Inspect seal' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('common.couldNotUpdate'));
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

    describe('accessibility and destructive-action guards', () => {
        const inProgressWithChecklist = () => buildWorkOrder({
            status: 'IN_PROGRESS',
            assignedToId: 'technician-1',
            checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: false }],
        });

        beforeEach(() => {
            mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: inProgressWithChecklist() });
        });

        it('opens the completion form as a named modal dialog with associated labels (A11Y-02/03)', async () => {
            renderWorkOrder();
            const trigger = await screen.findByRole('button', { name: 'workOrders.complete' });
            trigger.focus();
            fireEvent.click(trigger);

            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
            expect(dialog).toHaveAttribute('aria-modal', 'true');
            expect(within(dialog).getByLabelText('workOrders.workDescription')).toBeInTheDocument();
            expect(within(dialog).getByLabelText('workOrders.actualDuration')).toHaveAttribute('type', 'number');
            expect(within(dialog).getByLabelText('common.notes')).toBeInTheDocument();
        });

        it('says before completing which checklist items are still open', async () => {
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });

            expect(within(dialog).getByText('workOrders.completeBlockerChecklist')).toBeInTheDocument();
            expect(within(dialog).getByRole('listitem')).toHaveTextContent('Inspect seal');
            expect(within(dialog).queryByText('workOrders.completeBlockerTimer')).not.toBeInTheDocument();
            // Screen readers hear the blockers as the dialog's description.
            const description = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
            expect(description).toHaveTextContent('workOrders.completeBlockers');
        });

        it('says before completing that a timer is still running on the work order', async () => {
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({
                status: 'IN_PROGRESS',
                assignedToId: 'technician-1',
                checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: true }],
            }) });
            mockWorkOrdersAPI.getTimeEntries.mockResolvedValue({ data: { timeEntries: [
                { id: 'te-1', startTime: '2026-12-14T08:00:00.000Z', endTime: '2026-12-14T09:00:00.000Z' },
                { id: 'te-2', startTime: '2026-12-14T10:00:00.000Z', endTime: null },
            ] } });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });

            expect(await within(dialog).findByText('workOrders.completeBlockerTimer')).toBeInTheDocument();
            expect(within(dialog).queryByText('workOrders.completeBlockerChecklist')).not.toBeInTheDocument();
            expect(mockWorkOrdersAPI.getTimeEntries).toHaveBeenCalledWith('wo-1');
        });

        it('shows no blockers when every checklist item is done and no timer runs', async () => {
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({
                status: 'IN_PROGRESS',
                assignedToId: 'technician-1',
                checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: true }],
            }) });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });

            await waitFor(() => expect(mockWorkOrdersAPI.getTimeEntries).toHaveBeenCalled());
            expect(within(dialog).queryByText('workOrders.completeBlockers')).not.toBeInTheDocument();
            expect(dialog).not.toHaveAttribute('aria-describedby');
        });

        it('reloads the work order and its timers after the server refuses completion, so the dialog names the reason', async () => {
            const allTicked = buildWorkOrder({
                status: 'IN_PROGRESS',
                assignedToId: 'technician-1',
                checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: true }],
            });
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: allTicked });
            mockWorkOrdersAPI.complete.mockRejectedValue({ response: { status: 422, data: { error: {
                code: 'WORK_ORDER_COMPLETION_REQUIRED',
                message: 'Complete every checklist item before completing the work order',
            } } } });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
            await waitFor(() => expect(mockWorkOrdersAPI.getTimeEntries).toHaveBeenCalledTimes(1));
            expect(within(dialog).queryByText('workOrders.completeBlockers')).not.toBeInTheDocument();

            // Meanwhile someone unticked the step on the phone and started a timer.
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: { ...allTicked, checklist: [{ id: 'check-1', description: 'Inspect seal', isCompleted: false }] } });
            mockWorkOrdersAPI.getTimeEntries.mockResolvedValue({ data: { timeEntries: [{ id: 'te-1', startTime: '2026-12-15T08:00:00.000Z', endTime: null }] } });
            fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));

            expect(await within(dialog).findByRole('listitem')).toHaveTextContent('Inspect seal');
            expect(await within(dialog).findByText('workOrders.completeBlockerTimer')).toBeInTheDocument();
            expect(mockToast.error).toHaveBeenCalledWith('Complete every checklist item before completing the work order');
            expect(screen.getByRole('dialog', { name: 'workOrders.completeModalTitle' })).toBeInTheDocument();
        });

        it('shows the refusal reason at once, without waiting for the reload on a slow link', async () => {
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'IN_PROGRESS', assignedToId: 'technician-1' }) });
            mockWorkOrdersAPI.complete.mockRejectedValue({ response: { status: 422, data: { error: {
                code: 'WORK_ORDER_COMPLETION_REQUIRED',
                message: 'Stop the running timer before completing the work order',
            } } } });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });
            await waitFor(() => expect(mockWorkOrdersAPI.getTimeEntries).toHaveBeenCalledTimes(1));

            // The reloads never finish.
            mockWorkOrdersAPI.getById.mockReturnValue(new Promise(() => undefined));
            mockWorkOrdersAPI.getTimeEntries.mockReturnValue(new Promise(() => undefined));
            fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));

            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Stop the running timer before completing the work order'));
            await waitFor(() => expect(mockWorkOrdersAPI.getTimeEntries).toHaveBeenCalledTimes(2));
        });

        it('closes the completion dialog with Escape and returns focus to its trigger', async () => {
            renderWorkOrder();
            const trigger = await screen.findByRole('button', { name: 'workOrders.complete' });
            trigger.focus();
            fireEvent.click(trigger);
            await screen.findByRole('dialog');

            fireEvent.keyDown(document, { key: 'Escape' });

            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(document.activeElement).toBe(trigger);
            expect(mockWorkOrdersAPI.complete).not.toHaveBeenCalled();
        });

        it('requires explicit confirmation before cancelling a work order (UX-04)', async () => {
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.cancelAction' }));

            const dialog = await screen.findByRole('dialog', { name: 'workOrders.cancelConfirmTitle' });
            expect(within(dialog).getByText('workOrders.cancelConfirmMessage')).toBeInTheDocument();
            expect(mockWorkOrdersAPI.changeStatus).not.toHaveBeenCalled();

            fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.cancelKeep' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(mockWorkOrdersAPI.changeStatus).not.toHaveBeenCalled();

            fireEvent.click(screen.getByRole('button', { name: 'workOrders.cancelAction' }));
            const second = await screen.findByRole('dialog', { name: 'workOrders.cancelConfirmTitle' });
            fireEvent.click(within(second).getByRole('button', { name: 'workOrders.cancelConfirmAction' }));
            await waitFor(() => expect(mockWorkOrdersAPI.changeStatus).toHaveBeenCalledWith('wo-1', 'CANCELLED', 1));
        });

        it('warns in the cancel confirmation that used materials stay deducted', async () => {
            mockWorkOrdersAPI.getById.mockResolvedValue({
                data: { ...inProgressWithChecklist(), stockMovements: [{ id: 'move-1', type: 'OUT' }] },
            });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.cancelAction' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.cancelConfirmTitle' });
            expect(within(dialog).getByText('workOrders.cancelConfirmMessage workOrders.cancelMaterialsNote')).toBeInTheDocument();
        });

        it('names the icon-only controls and exposes the checklist toggle as a checkbox (A11Y-01)', async () => {
            renderWorkOrder();
            const toggle = await screen.findByRole('checkbox', { name: 'Inspect seal' });
            expect(toggle).toHaveAttribute('aria-checked', 'false');
            expect(screen.getByRole('button', { name: 'workOrders.deleteChecklistStep' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'workOrders.addChecklistStep' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'common.goBack' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'workOrders.deleteTitle' })).toBeInTheDocument();
        });

        it('submits the values typed into the completion dialog', async () => {
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: inProgressWithChecklist() });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });

            fireEvent.change(within(dialog).getByLabelText('workOrders.workDescription'), { target: { value: 'Replaced seal' } });
            fireEvent.change(within(dialog).getByLabelText('workOrders.actualDuration'), { target: { value: '2.5' } });
            fireEvent.change(within(dialog).getByLabelText('common.notes'), { target: { value: 'Tested at 6 bar' } });
            fireEvent.click(within(dialog).getByRole('button', { name: 'workOrders.complete' }));

            await waitFor(() => expect(mockWorkOrdersAPI.complete).toHaveBeenCalledWith('wo-1', {
                workDescription: 'Replaced seal',
                actualHours: 2.5,
                notes: 'Tested at 6 bar',
                version: 1,
            }));
        });

        it('cancels the completion dialog without completing the work order', async () => {
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.complete' }));
            const dialog = await screen.findByRole('dialog', { name: 'workOrders.completeModalTitle' });

            fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));

            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(mockWorkOrdersAPI.complete).not.toHaveBeenCalled();
        });

        it('deletes the work order only after the delete confirmation is accepted', async () => {
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.deleteTitle' }));

            const dialog = await screen.findByRole('dialog', { name: 'workOrders.deleteTitle' });
            expect(within(dialog).getByText('workOrders.deleteConfirm')).toBeInTheDocument();
            expect(mockWorkOrdersAPI.delete).not.toHaveBeenCalled();

            fireEvent.click(within(dialog).getByRole('button', { name: 'common.delete' }));

            await waitFor(() => expect(mockWorkOrdersAPI.delete).toHaveBeenCalledWith('wo-1'));
            expect(mockNavigate).toHaveBeenCalledWith('/work-orders');
        });

        it('keeps the delete-step control reachable on touch and keyboard focus (A11Y-19)', async () => {
            renderWorkOrder();
            const del = await screen.findByRole('button', { name: 'workOrders.deleteChecklistStep' });
            expect(del.className).toContain('focus-visible:opacity-100');
            expect(del.className).toContain('[@media(hover:none)]:opacity-100');
        });
    });

    describe('comment photos', () => {
        it('lets the assignee attach photos and refreshes the documents list after a photo comment', async () => {
            mockAuthState.user = { id: 'technician-1', role: 'TECHNICIAN' };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'IN_PROGRESS', assignedToId: 'technician-1' }) });
            mockWorkOrdersAPI.addComment.mockResolvedValue({ data: { id: 'c-1', content: '', attachments: [] } });
            const { client } = renderWorkOrder();
            await screen.findByRole('button', { name: 'workOrders.complete' });
            expect(commentInputProps.current?.canAttach).toBe(true);
            const invalidateSpy = vi.spyOn(client, 'invalidateQueries');

            await act(async () => {
                await commentInputProps.current!.onSubmit('', [{ documentId: 'doc-9' }]);
            });
            expect(mockWorkOrdersAPI.addComment).toHaveBeenCalledWith('wo-1', '', [{ documentId: 'doc-9' }]);
            expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.workOrders.all() });
        });

        it('lists a comment once when the live event arrives before the POST response', async () => {
            mockAuthState.user = { id: 'technician-1', role: 'TECHNICIAN' };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'IN_PROGRESS', assignedToId: 'technician-1' }) });
            const comment = { id: 'c-1', content: 'once', attachments: [] };
            mockWorkOrdersAPI.addComment.mockResolvedValue({ data: comment });
            renderWorkOrder();
            await screen.findByRole('button', { name: 'workOrders.complete' });

            await act(async () => {
                commentPanelProps.current!.onCommentsChange([...commentPanelProps.current!.comments, comment]);
            });
            await act(async () => {
                await commentInputProps.current!.onSubmit('once', []);
            });
            expect(commentPanelProps.current!.comments.map((c) => c.id)).toEqual(['c-1']);
        });

        it('shows the API client translated refusal when a comment is rejected', async () => {
            mockAuthState.user = { id: 'technician-1', role: 'TECHNICIAN' };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'IN_PROGRESS', assignedToId: 'technician-1' }) });
            // The interceptor has already replaced the coded body with the reader-language text.
            mockWorkOrdersAPI.addComment.mockRejectedValue({ response: { status: 400, data: { error: 'Yorum çok uzun.', errorCode: 'CONTENT_TOO_LONG' } } });
            renderWorkOrder();
            await screen.findByRole('button', { name: 'workOrders.complete' });

            await act(async () => {
                await commentInputProps.current!.onSubmit('x'.repeat(5001), []).catch(() => undefined);
            });
            expect(mockToast.error).toHaveBeenCalledWith('Yorum çok uzun.');
        });

        it('does not offer photos to a technician who may comment but not upload', async () => {
            mockAuthState.user = { id: 'technician-2', role: 'TECHNICIAN' };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN', assignedToId: 'technician-1' }) });
            renderWorkOrder();
            await screen.findByText('Inspect pump');
            await waitFor(() => expect(commentInputProps.current?.canAttach).toBe(false));
        });
    });

    describe('edit and assignment', () => {
        beforeEach(() => {
            mockAuthState.user = { id: 'manager-1', role: 'MANAGER' };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'DRAFT', version: 4 }) });
            mockWorkOrdersAPI.getAssignablePersonnel.mockResolvedValue({
                data: [{ id: 'tech-1', name: 'Ada Tech', rank: { name: 'Fitter' } }, { id: 'tech-2', name: 'Bo Tech', rank: null }],
            });
            mockWorkOrdersAPI.assign.mockResolvedValue({ data: { status: 'OPEN', version: 5 } });
        });

        it('opens the edit form for a manager', async () => {
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
            expect(screen.getByTestId('work-order-edit-modal')).toBeInTheDocument();
        });

        it('assigns an unassigned work order with its version and refreshes the caches', async () => {
            const { client } = renderWorkOrder();
            const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
            expect(await screen.findByText('common.unassigned')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'workOrders.assign.assign' }));

            const select = screen.getByLabelText('workOrders.assignedPerson');
            await screen.findByRole('option', { name: 'Ada Tech (Fitter)' });
            expect(mockWorkOrdersAPI.getAssignablePersonnel).toHaveBeenCalledWith('facility-1');
            fireEvent.change(select, { target: { value: 'tech-1' } });
            fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

            await waitFor(() => expect(mockWorkOrdersAPI.assign).toHaveBeenCalledWith('wo-1', 'tech-1', 4));
            expect(mockToast.success).toHaveBeenCalledWith('workOrders.assign.saved');
            expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.workOrders.all() });
            await waitFor(() => expect(screen.queryByLabelText('workOrders.assignedPerson')).not.toBeInTheDocument());
        });

        it('offers reassignment and keeps the form open with the server message on failure', async () => {
            mockWorkOrdersAPI.getById.mockResolvedValue({
                data: buildWorkOrder({ status: 'OPEN', assignedToId: 'tech-1', assignedTo: { id: 'tech-1', name: 'Ada Tech' } }),
            });
            mockWorkOrdersAPI.assign.mockRejectedValue({ response: { status: 400, data: { error: 'Assignee must be active' } } });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.assign.reassign' }));
            await screen.findByRole('option', { name: 'Bo Tech' });
            const save = screen.getByRole('button', { name: 'common.save' });
            expect(save).toBeDisabled();
            fireEvent.change(screen.getByLabelText('workOrders.assignedPerson'), { target: { value: 'tech-2' } });
            fireEvent.click(save);
            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Assignee must be active'));
            expect(screen.getByLabelText('workOrders.assignedPerson')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
            expect(screen.queryByLabelText('workOrders.assignedPerson')).not.toBeInTheDocument();
        });

        it('refreshes after an assignment version conflict', async () => {
            mockWorkOrdersAPI.assign.mockRejectedValue({ response: { status: 409 } });
            renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.assign.assign' }));
            await screen.findByRole('option', { name: 'Bo Tech' });
            fireEvent.change(screen.getByLabelText('workOrders.assignedPerson'), { target: { value: 'tech-2' } });
            fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('workOrders.recordModifiedRefresh'));
        });

        it('offers edit to a create-only technician only on orders they created or are assigned', async () => {
            mockAuthState.user = { id: 'tech-9', role: 'TECHNICIAN', permissions: ['WORK_ORDER_CREATE'] };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN', createdById: 'tech-9' }) });
            const first = renderWorkOrder();
            expect(await screen.findByRole('button', { name: 'common.edit' })).toBeInTheDocument();
            first.unmount();

            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN', createdById: 'someone', assignedToId: 'other' }) });
            renderWorkOrder();
            await screen.findByText('Inspect pump');
            expect(screen.queryByRole('button', { name: 'common.edit' })).not.toBeInTheDocument();
        });

        it('lets a create-only creator open or cancel their own draft but not start or cancel it once open', async () => {
            mockAuthState.user = { id: 'tech-9', role: 'TECHNICIAN', permissions: ['WORK_ORDER_CREATE'] };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'DRAFT', createdById: 'tech-9' }) });
            const first = renderWorkOrder();
            expect(await screen.findByRole('button', { name: 'workOrders.start' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'workOrders.cancelAction' })).toBeInTheDocument();
            first.unmount();

            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN', createdById: 'tech-9', assignedToId: 'other' }) });
            renderWorkOrder();
            await screen.findByRole('button', { name: 'common.edit' });
            expect(screen.queryByRole('button', { name: 'workOrders.continue' })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'workOrders.cancelAction' })).not.toBeInTheDocument();
            expect(screen.queryByPlaceholderText('Add new step...')).not.toBeInTheDocument();
        });

        it('shows the server reason when adding a checklist step is refused', async () => {
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN' }) });
            mockWorkOrdersAPI.addChecklistItem.mockRejectedValueOnce({
                response: { status: 403, data: { error: 'Only the assignee or a work-order manager may carry out this work order' } },
            });
            renderWorkOrder();
            const input = await screen.findByPlaceholderText('Add new step...');
            fireEvent.change(input, { target: { value: 'Late step' } });
            fireEvent.keyDown(input, { key: 'Enter' });
            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Only the assignee or a work-order manager may carry out this work order'));
        });

        it('lets a technician whose rank may create take an unassigned open job, and only that', async () => {
            mockAuthState.user = { id: 'tech-5', role: 'TECHNICIAN', rank: { id: 'rank-1' }, permissions: ['WORK_ORDER_CREATE'] };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN', version: 6 }) });
            mockWorkOrdersAPI.assign.mockRejectedValueOnce({ response: { status: 409, data: { error: 'Someone else has already taken this work order' } } });
            const first = renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.takeJob' }));
            await waitFor(() => expect(mockWorkOrdersAPI.assign).toHaveBeenCalledWith('wo-1', 'tech-5', 6));
            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Someone else has already taken this work order'));
            first.unmount();

            mockWorkOrdersAPI.assign.mockResolvedValueOnce({ data: { assignedToId: 'tech-5' } });
            const second = renderWorkOrder();
            fireEvent.click(await screen.findByRole('button', { name: 'workOrders.takeJob' }));
            await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('workOrders.takeJobDone'));
            second.unmount();

            for (const order of [buildWorkOrder({ status: 'OPEN', assignedToId: 'other' }), buildWorkOrder({ status: 'DRAFT' }), buildWorkOrder({ status: 'IN_PROGRESS' })]) {
                mockWorkOrdersAPI.getById.mockResolvedValue({ data: order });
                const view = renderWorkOrder();
                await screen.findByText('Inspect pump');
                expect(screen.queryByRole('button', { name: 'workOrders.takeJob' })).not.toBeInTheDocument();
                view.unmount();
            }

            // A rank without WORK_ORDER_CREATE (e.g. view-only) and no rank at all may not take it either.
            for (const user of [{ id: 'tech-6', role: 'TECHNICIAN', rank: { id: 'viewer-rank' }, permissions: ['WORK_ORDER_VIEW'] }, { id: 'tech-7', role: 'TECHNICIAN' }]) {
                mockAuthState.user = user;
                mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN' }) });
                const view = renderWorkOrder();
                await screen.findByText('Inspect pump');
                expect(screen.queryByRole('button', { name: 'workOrders.takeJob' })).not.toBeInTheDocument();
                view.unmount();
            }
        });

        it('hides edit and assignment from a technician without manage or create permission', async () => {
            mockAuthState.user = { id: 'tech-1', role: 'TECHNICIAN' };
            mockWorkOrdersAPI.getById.mockResolvedValue({ data: buildWorkOrder({ status: 'OPEN', assignedToId: 'tech-1' }) });
            renderWorkOrder();
            await screen.findByRole('button', { name: 'workOrders.continue' });
            expect(screen.queryByRole('button', { name: 'common.edit' })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: /workOrders.assign/ })).not.toBeInTheDocument();
        });
    });
});
