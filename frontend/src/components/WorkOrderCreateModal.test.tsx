import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getAssignablePersonnel: vi.fn(),
    getTechnicianSuggestions: vi.fn(),
    checkRepeatIssue: vi.fn(),
    create: vi.fn(),
    clientGet: vi.fn(),
}));

vi.mock('../services/api', () => ({
    workOrdersAPI: {
        getAssignablePersonnel: mocks.getAssignablePersonnel,
        getTechnicianSuggestions: mocks.getTechnicianSuggestions,
        checkRepeatIssue: mocks.checkRepeatIssue,
        create: mocks.create,
    },
}));

vi.mock('../services/client', () => ({
    default: { get: mocks.clientGet },
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', system: 'System', part: 'Part' }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./Modal', () => ({
    default: ({ isOpen, title, children }: { isOpen: boolean; title: string; children: React.ReactNode }) =>
        isOpen ? <div role="dialog" aria-label={title}>{children}</div> : null,
}));

import WorkOrderCreateModal from './WorkOrderCreateModal';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function apiError(status: number) {
    return { response: { status } };
}

function renderModal(
    overrides: Partial<React.ComponentProps<typeof WorkOrderCreateModal>> = {},
    providedClient?: QueryClient,
) {
    const client = providedClient || new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    const props: React.ComponentProps<typeof WorkOrderCreateModal> = {
        isOpen: true,
        onClose: vi.fn(),
        facilities: [
            { id: 'facility-1', name: 'North Plant' },
            { id: 'facility-2', name: 'South Plant' },
        ],
        canAssign: true,
        currentFacilityId: null,
        ...overrides,
    };

    const rendered = render(
        <QueryClientProvider client={client}>
            <WorkOrderCreateModal {...props} />
        </QueryClientProvider>,
    );

    return {
        ...rendered,
        client,
        rerenderModal(next: Partial<typeof props>) {
            Object.assign(props, next);
            rendered.rerender(
                <QueryClientProvider client={client}>
                    <WorkOrderCreateModal {...props} />
                </QueryClientProvider>,
            );
        },
    };
}

describe('WorkOrderCreateModal facility-scoped assignment', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        mocks.clientGet.mockResolvedValue({ data: { data: [] } });
        mocks.getTechnicianSuggestions.mockResolvedValue({ data: [] });
        mocks.getAssignablePersonnel.mockImplementation(async (facilityId: string) => ({
            data: facilityId === 'facility-1'
                ? [{ id: 'tech-1', name: 'Ada Tech', rank: { name: 'Senior' } }]
                : [{ id: 'tech-2', name: 'Grace Tech', rank: { name: 'Lead' } }],
        }));
    });

    it('does not load or enable personnel before a facility is selected', () => {
        renderModal();

        const assignee = screen.getByLabelText('workOrders.assignedPerson');
        expect(assignee).toBeDisabled();
        expect(assignee).toHaveTextContent('workOrders.selectFacilityBeforeAssignee');
        expect(mocks.getAssignablePersonnel).not.toHaveBeenCalled();
    });

    it('shows only selected-facility personnel and clears assignment on facility change', async () => {
        const user = userEvent.setup();
        renderModal();

        const facility = screen.getByLabelText(/Facility/);
        const assignee = screen.getByLabelText('workOrders.assignedPerson');
        await user.selectOptions(facility, 'facility-1');

        await waitFor(() => expect(mocks.getAssignablePersonnel).toHaveBeenCalledWith('facility-1'));
        expect(await screen.findByRole('option', { name: 'Ada Tech (Senior)' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Grace Tech (Lead)' })).not.toBeInTheDocument();
        await user.selectOptions(assignee, 'tech-1');
        expect(assignee).toHaveValue('tech-1');

        await user.selectOptions(facility, 'facility-2');

        await waitFor(() => expect(mocks.getAssignablePersonnel).toHaveBeenCalledWith('facility-2'));
        await waitFor(() => expect(assignee).toHaveValue(''));
        expect(await screen.findByRole('option', { name: 'Grace Tech (Lead)' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Ada Tech (Senior)' })).not.toBeInTheDocument();
    });
});

describe('WorkOrderCreateModal deterministic component cascade', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        mocks.getTechnicianSuggestions.mockResolvedValue({ data: [] });
        mocks.getAssignablePersonnel.mockResolvedValue({ data: [] });
    });

    it('shows explicit facility prerequisites and does not request cascade data', () => {
        renderModal();

        expect(screen.getByRole('combobox', { name: 'System' })).toBeDisabled();
        expect(screen.getByRole('combobox', { name: 'System' })).toHaveTextContent('components.selectFacilityFirst');
        expect(screen.getByRole('combobox', { name: 'Part' })).toBeDisabled();
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveTextContent('components.selectFacilityFirst');
        expect(mocks.clientGet).not.toHaveBeenCalled();
    });

    it('renders distinct system loading, empty, and error states with retry', async () => {
        const user = userEvent.setup();
        const pending = deferred<{ data: { data: never[] } }>();
        mocks.clientGet.mockReturnValueOnce(pending.promise);
        renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        expect(await screen.findByText('components.systemsLoading')).toBeInTheDocument();
        pending.resolve({ data: { data: [] } });
        expect(await screen.findByText('components.systemsEmpty')).toBeInTheDocument();

        mocks.clientGet.mockRejectedValueOnce(new Error('systems unavailable'));
        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-2');
        expect(await screen.findByText('components.systemsLoadError')).toBeInTheDocument();
        mocks.clientGet.mockResolvedValueOnce({ data: { data: [{ id: 'system-1', name: 'Engine' }] } });
        await user.click(screen.getByRole('button', { name: 'components.retry' }));
        expect(await screen.findByRole('option', { name: 'Engine' })).toBeInTheDocument();
    });

    it('writes canonical arrays to the shared systems and parts cache keys', async () => {
        const user = userEvent.setup();
        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-1', name: 'Engine' }]
            : [{ id: 'part-1', name: 'Spark Plug' }] } }));
        const view = renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        await screen.findByRole('option', { name: 'Spark Plug' });

        expect(view.client.getQueryData(['systems', 'facility-1'])).toEqual([{ id: 'system-1', name: 'Engine' }]);
        expect(view.client.getQueryData(['parts', 'system-1', 'facility-1'])).toEqual([{ id: 'part-1', name: 'Spark Plug' }]);
    });

    it('renders component prerequisite, loading, empty, and error states with retry', async () => {
        const user = userEvent.setup();
        const partsPending = deferred<{ data: { data: never[] } }>();
        mocks.clientGet.mockImplementation((url: string) => {
            if (url === '/systems') return Promise.resolve({ data: { data: [{ id: 'system-1', name: 'Engine' }, { id: 'system-2', name: 'Auxiliary' }] } });
            return partsPending.promise;
        });
        renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveTextContent('components.selectSystemFirst');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        expect(await screen.findByText('components.partsLoading')).toBeInTheDocument();
        partsPending.resolve({ data: { data: [] } });
        expect(await screen.findByText('components.partsEmpty')).toBeInTheDocument();

        mocks.clientGet.mockRejectedValueOnce(new Error('parts unavailable'));
        await user.selectOptions(screen.getByRole('combobox', { name: 'System' }), 'system-2');
        expect(await screen.findByText('components.partsLoadError')).toBeInTheDocument();
        mocks.clientGet.mockResolvedValueOnce({ data: { data: [{ id: 'part-2', name: 'Filter' }] } });
        const partCallsBeforeRetry = mocks.clientGet.mock.calls.filter(([url]) => url === '/parts').length;
        await user.click(screen.getByRole('button', { name: 'components.retry' }));
        const partCalls = () => mocks.clientGet.mock.calls.filter(([url]) => url === '/parts');
        await waitFor(() => expect(partCalls()).toHaveLength(partCallsBeforeRetry + 1));
        expect(partCalls()[partCalls().length - 1]?.[1]?.params).toEqual({ systemId: 'system-2' });
        expect(await screen.findByRole('option', { name: 'Filter' })).toBeInTheDocument();
    });

    it('clears descendants and reports access changes for exact 403 responses', async () => {
        const user = userEvent.setup();
        mocks.clientGet.mockImplementation((url: string) => url === '/systems'
            ? Promise.resolve({ data: { data: [{ id: 'system-1', name: 'Engine' }] } })
            : Promise.reject(apiError(403)));
        renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        await user.type(screen.getByPlaceholderText('workOrders.workOrderTitle'), 'Revoked component access');
        const system = await screen.findByRole('combobox', { name: 'System' });
        await user.selectOptions(system, 'system-1');

        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveValue('');
        expect(system).toHaveValue('');
        expect(screen.getByRole('button', { name: 'common.create' })).toBeDisabled();
        const retry = screen.getByRole('button', { name: 'components.retry' });
        const systemsCallsBeforeRetry = mocks.clientGet.mock.calls.filter(([url]) => url === '/systems').length;
        await user.click(retry);
        await waitFor(() => expect(mocks.clientGet.mock.calls.filter(([url]) => url === '/systems')).toHaveLength(systemsCallsBeforeRetry + 1));
    });

    it('fails closed when system access changes with an exact 403 response', async () => {
        const user = userEvent.setup();
        mocks.clientGet.mockRejectedValue(apiError(403));
        renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');

        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'System' })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveValue('');
        expect(screen.getByRole('button', { name: 'components.retry' })).toBeInTheDocument();
    });

    it('ignores stale facility and system responses during rapid switching', async () => {
        const user = userEvent.setup();
        const oldSystems = deferred<{ data: { data: Array<{ id: string; name: string }> } }>();
        const oldParts = deferred<{ data: { data: Array<{ id: string; name: string }> } }>();
        mocks.clientGet.mockImplementation((url: string, config: { params: Record<string, string> }) => {
            if (url === '/systems' && config.params.facilityId === 'facility-1') return oldSystems.promise;
            if (url === '/systems') return Promise.resolve({ data: { data: [
                { id: 'system-old', name: 'Old South Engine' },
                { id: 'system-2', name: 'South Engine' },
            ] } });
            if (config.params.systemId === 'system-old') return oldParts.promise;
            return Promise.resolve({ data: { data: [{ id: 'part-2', name: 'South Filter' }] } });
        });
        const view = renderModal();

        const facility = screen.getByRole('combobox', { name: /^Facility$/ });
        await user.selectOptions(facility, 'facility-1');
        await user.selectOptions(facility, 'facility-2');
        expect(await screen.findByRole('option', { name: 'South Engine' })).toBeInTheDocument();
        oldSystems.resolve({ data: { data: [{ id: 'system-old', name: 'Stale Engine' }] } });
        await oldSystems.promise;
        await Promise.resolve();
        expect(view.client.getQueryData(['systems', 'facility-1'])).toBeUndefined();
        expect(screen.queryByRole('option', { name: 'Stale Engine' })).not.toBeInTheDocument();

        await user.selectOptions(screen.getByRole('combobox', { name: 'System' }), 'system-old');
        await user.selectOptions(screen.getByRole('combobox', { name: 'System' }), 'system-2');
        expect(await screen.findByRole('option', { name: 'South Filter' })).toBeInTheDocument();
        oldParts.resolve({ data: { data: [{ id: 'part-old', name: 'Stale Filter' }] } });
        await oldParts.promise;
        await Promise.resolve();
        expect(view.client.getQueryData(['parts', 'system-old', 'facility-2'])).toBeUndefined();
        expect(screen.queryByRole('option', { name: 'Stale Filter' })).not.toBeInTheDocument();
    });

    it('hides preseeded options during authoritative reopen and fails closed on deferred 403', async () => {
        const user = userEvent.setup();
        const firstRequest = deferred<never>();
        const secondRequest = deferred<never>();
        mocks.clientGet.mockReturnValueOnce(firstRequest.promise).mockReturnValueOnce(secondRequest.promise);
        mocks.create.mockResolvedValue({});
        const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
        client.setQueryData(['systems', 'facility-1'], [{ id: 'stale-system', name: 'Revoked Engine' }]);
        const view = renderModal({ currentFacilityId: 'facility-1' }, client);

        const system = screen.getByRole('combobox', { name: 'System' });
        expect(system).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Revoked Engine' })).not.toBeInTheDocument();
        await waitFor(() => expect(mocks.clientGet.mock.calls.filter(([url]) => url === '/systems')).toHaveLength(1));
        firstRequest.reject(apiError(403));
        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();

        view.rerenderModal({ isOpen: false });
        view.rerenderModal({ isOpen: true });
        await waitFor(() => expect(mocks.clientGet.mock.calls.filter(([url]) => url === '/systems')).toHaveLength(2));
        const reopenedSystem = screen.getByRole('combobox', { name: 'System' });
        const reopenedPart = screen.getByRole('combobox', { name: 'Part' });
        expect(reopenedSystem).toBeDisabled();
        expect(reopenedSystem).toHaveValue('');
        expect(reopenedPart).toHaveValue('');
        expect(screen.queryByRole('option', { name: 'Revoked Engine' })).not.toBeInTheDocument();
        await user.type(screen.getByPlaceholderText('workOrders.workOrderTitle'), 'Authorized scope check');
        expect(screen.getByRole('button', { name: 'common.create' })).toBeDisabled();
        expect(mocks.create).not.toHaveBeenCalled();
        secondRequest.reject(apiError(403));
        await screen.findByText('components.accessChanged');
    });

    it('hides preseeded component options until authoritative access is confirmed', async () => {
        const user = userEvent.setup();
        const partsRequest = deferred<never>();
        mocks.clientGet.mockImplementation((url: string) => url === '/systems'
            ? Promise.resolve({ data: { data: [{ id: 'system-1', name: 'Engine' }] } })
            : partsRequest.promise);
        const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
        client.setQueryData(['parts', 'system-1', 'facility-1'], [{ id: 'revoked-part', name: 'Revoked Filter' }]);
        renderModal({ currentFacilityId: 'facility-1' }, client);

        await screen.findByRole('option', { name: 'Engine' });
        await user.selectOptions(screen.getByRole('combobox', { name: 'System' }), 'system-1');
        const part = screen.getByRole('combobox', { name: 'Part' });
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Revoked Filter' })).not.toBeInTheDocument();
        await waitFor(() => expect(mocks.clientGet.mock.calls.filter(([url]) => url === '/parts')).toHaveLength(1));
        partsRequest.reject(apiError(403));
        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'System' })).toHaveValue('');
        expect(part).toHaveValue('');
    });

    it('clears selected descendants synchronously on facility and system changes', async () => {
        const user = userEvent.setup();
        const nextSystems = deferred<{ data: { data: never[] } }>();
        mocks.clientGet.mockImplementation((url: string, config: { params: Record<string, string> }) => {
            if (url === '/systems' && config.params.facilityId === 'facility-2') return nextSystems.promise;
            if (url === '/systems') return Promise.resolve({ data: { data: [{ id: 'system-1', name: 'Engine' }, { id: 'system-2', name: 'Auxiliary' }] } });
            return Promise.resolve({ data: { data: [{ id: 'part-1', name: 'Spark Plug' }] } });
        });
        renderModal();

        const facility = screen.getByRole('combobox', { name: /^Facility$/ });
        const system = screen.getByRole('combobox', { name: 'System' });
        const part = screen.getByRole('combobox', { name: 'Part' });
        await user.selectOptions(facility, 'facility-1');
        await user.selectOptions(system, 'system-1');
        await user.selectOptions(part, 'part-1');

        fireEvent.change(system, { target: { value: 'system-2' } });
        expect(part).toHaveValue('');
        await screen.findByRole('option', { name: 'Spark Plug' });
        await user.selectOptions(part, 'part-1');
        fireEvent.change(facility, { target: { value: 'facility-2' } });
        expect(system).toHaveValue('');
        expect(part).toHaveValue('');
    });

    it('blocks preselected cascade submission during a deferred refetch and after a 500 error', async () => {
        const user = userEvent.setup();
        mocks.create.mockResolvedValue({});
        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-1', name: 'Engine' }]
            : [{ id: 'part-1', name: 'Spark Plug' }] } }));
        const view = renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'Part' }), 'part-1');
        await user.type(screen.getByPlaceholderText('workOrders.workOrderTitle'), 'Replace spark plug');

        const refetch = deferred<{ data: { data: never[] } }>();
        mocks.clientGet.mockImplementation((url: string) => url === '/systems'
            ? refetch.promise
            : Promise.resolve({ data: { data: [{ id: 'part-1', name: 'Spark Plug' }] } }));
        const refetchPromise = view.client.refetchQueries({ queryKey: ['systems', 'facility-1'], exact: true });
        await screen.findByText('components.systemsLoading');

        const create = screen.getByRole('button', { name: 'common.create' }) as HTMLButtonElement;
        expect(create).toBeDisabled();
        create.disabled = false;
        fireEvent.click(create);
        expect(mocks.create).not.toHaveBeenCalled();
        create.disabled = true;

        refetch.reject(new Error('systems unavailable'));
        await refetchPromise;
        await screen.findByText('components.systemsLoadError');
        expect(create).toBeDisabled();
        create.disabled = false;
        fireEvent.click(create);
        expect(mocks.create).not.toHaveBeenCalled();
        create.disabled = true;
    });

    it('offers only "assign to me" to a technician who may create but not assign', async () => {
        const user = userEvent.setup();
        mocks.create.mockResolvedValue({});
        renderModal({ canAssign: false, selfAssignId: 'tech-me' });

        expect(screen.queryByLabelText('workOrders.assignedPerson')).not.toBeInTheDocument();
        mocks.clientGet.mockResolvedValue({ data: { data: [] } });
        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        await screen.findByRole('combobox', { name: 'System' });
        await user.type(screen.getByPlaceholderText('workOrders.workOrderTitle'), 'My own job');
        await user.click(screen.getByRole('checkbox', { name: 'workOrders.assignToMe' }));
        await user.click(screen.getByRole('button', { name: 'common.create' }));

        await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
        expect(mocks.create.mock.calls[0][0]).toMatchObject({ assignedToId: 'tech-me' });
        expect(mocks.getAssignablePersonnel).not.toHaveBeenCalled();
    });

    it('reconciles a selected system omitted by an authoritative 200 before creating', async () => {
        const user = userEvent.setup();
        mocks.create.mockResolvedValue({});
        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-1', name: 'Engine' }]
            : [{ id: 'part-1', name: 'Spark Plug' }] } }));
        const view = renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        const system = await screen.findByRole('combobox', { name: 'System' });
        const part = screen.getByRole('combobox', { name: 'Part' });
        await user.selectOptions(system, 'system-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'Part' }), 'part-1');
        await user.type(screen.getByPlaceholderText('workOrders.workOrderTitle'), 'Reconciled work order');

        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-2', name: 'Auxiliary' }]
            : [{ id: 'part-1', name: 'Spark Plug' }] } }));
        await view.client.refetchQueries({ queryKey: ['systems', 'facility-1'], exact: true });

        await waitFor(() => expect(system).toHaveValue(''));
        expect(part).toHaveValue('');
        await user.click(screen.getByRole('button', { name: 'common.create' }));
        await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
        expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('systemId');
        expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('partId');
    });

    it('reconciles a selected component omitted by an authoritative 200 before creating', async () => {
        const user = userEvent.setup();
        mocks.create.mockResolvedValue({});
        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-1', name: 'Engine' }]
            : [{ id: 'part-1', name: 'Spark Plug' }] } }));
        const view = renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        const part = await screen.findByRole('combobox', { name: 'Part' });
        await user.selectOptions(part, 'part-1');
        await user.type(screen.getByPlaceholderText('workOrders.workOrderTitle'), 'Reconciled component');

        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-1', name: 'Engine' }]
            : [{ id: 'part-2', name: 'Oil Filter' }] } }));
        await view.client.refetchQueries({ queryKey: ['parts', 'system-1', 'facility-1'], exact: true });

        await waitFor(() => expect(part).toHaveValue(''));
        await user.click(screen.getByRole('button', { name: 'common.create' }));
        await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
        expect(mocks.create.mock.calls[0][0]).toMatchObject({ systemId: 'system-1' });
        expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('partId');
    });

    it('gates cached components until parent and child scopes are authoritative again', async () => {
        const user = userEvent.setup();
        const systemsRefetch = deferred<{ data: { data: Array<{ id: string; name: string }> } }>();
        const partsRefetch = deferred<{ data: { data: Array<{ id: string; name: string }> } }>();
        let systemsMode: 'initial' | 'deferred' | 'recovered' = 'initial';
        let partsMode: 'initial' | 'deferred' = 'initial';
        mocks.clientGet.mockImplementation((url: string) => {
            if (url === '/systems') {
                if (systemsMode === 'deferred') return systemsRefetch.promise;
                return Promise.resolve({ data: { data: [{ id: 'system-1', name: 'Engine' }] } });
            }
            if (partsMode === 'deferred') return partsRefetch.promise;
            return Promise.resolve({ data: { data: [{ id: 'part-1', name: 'Spark Plug' }] } });
        });
        const view = renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        const part = await screen.findByRole('combobox', { name: 'Part' });
        await user.selectOptions(part, 'part-1');

        systemsMode = 'deferred';
        partsMode = 'deferred';
        const parentRefetch = view.client.refetchQueries({ queryKey: ['systems', 'facility-1'], exact: true });
        await screen.findByText('components.systemsLoading');
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Spark Plug' })).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoading')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsEmpty')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoadError')).not.toBeInTheDocument();

        systemsRefetch.reject(new Error('systems unavailable'));
        await parentRefetch;
        await screen.findByText('components.systemsLoadError');
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Spark Plug' })).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoading')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsEmpty')).not.toBeInTheDocument();
        expect(screen.queryByText('components.partsLoadError')).not.toBeInTheDocument();

        systemsMode = 'recovered';
        await user.click(screen.getByRole('button', { name: 'components.retry' }));
        await waitFor(() => expect(mocks.clientGet.mock.calls.filter(([url]) => url === '/parts')).toHaveLength(2));
        expect(await screen.findByText('components.partsLoading')).toBeInTheDocument();
        expect(part).toBeDisabled();
        expect(screen.queryByRole('option', { name: 'Spark Plug' })).not.toBeInTheDocument();

        partsRefetch.resolve({ data: { data: [{ id: 'part-1', name: 'Spark Plug' }] } });
        expect(await screen.findByRole('option', { name: 'Spark Plug' })).toBeInTheDocument();
        expect(part).not.toBeDisabled();
    });

    it('clears cascade selections across close and reopen', async () => {
        const user = userEvent.setup();
        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-1', name: 'Engine' }]
            : [{ id: 'part-1', name: 'Spark Plug' }] } }));
        const view = renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility$/ }), 'facility-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'Part' }), 'part-1');
        view.rerenderModal({ isOpen: false });
        view.rerenderModal({ isOpen: true });

        expect(screen.getByRole('combobox', { name: /^Facility$/ })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: 'System' })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveValue('');
    });

    it('associates every field with its label and marks required fields programmatically (A11Y-02)', () => {
        renderModal();

        const title = screen.getByLabelText(/^workOrders\.workOrderTitle/);
        expect(title).toBeRequired();
        expect(screen.getByLabelText(/^Facility/)).toBeRequired();
        for (const label of [
            'workOrders.type', 'workOrders.priority', 'common.description',
            'workOrders.scheduledDate', 'workOrders.dueDate', 'workOrders.estimatedDuration',
            'workOrders.checklist', 'common.notes',
        ]) {
            expect(screen.getByLabelText(label), label).toBeInTheDocument();
        }
    });

    it('explains why the submit button is disabled and removes the hint once valid (UX-16)', async () => {
        const user = userEvent.setup();
        renderModal();
        const submit = screen.getByRole('button', { name: 'common.create' });

        expect(submit).toBeDisabled();
        expect(submit).toHaveAccessibleDescription('workOrders.requiredFieldsHint');

        await user.type(screen.getByLabelText(/^workOrders\.workOrderTitle/), 'Replace seal');
        await user.selectOptions(screen.getByLabelText(/^Facility/), 'facility-1');

        expect(submit).toBeEnabled();
        expect(screen.queryByText('workOrders.requiredFieldsHint')).not.toBeInTheDocument();
    });

    it('creates an open work order by default and opens it', async () => {
        const user = userEvent.setup();
        const onCreated = vi.fn();
        mocks.create.mockResolvedValue({ data: { id: 'wo-new' } });
        mocks.clientGet.mockResolvedValue({ data: { data: [] } });
        renderModal({ onCreated });

        await user.type(screen.getByLabelText(/^workOrders\.workOrderTitle/), 'Leak at pump');
        await user.selectOptions(screen.getByLabelText(/^Facility/), 'facility-1');
        await user.click(screen.getByRole('button', { name: 'common.create' }));

        await waitFor(() => expect(onCreated).toHaveBeenCalledWith('wo-new'));
        expect(mocks.create.mock.calls[0][0]).toMatchObject({ status: 'OPEN' });
    });

    it('saves a draft only when the user picks "save as draft"', async () => {
        const user = userEvent.setup();
        const onCreated = vi.fn();
        mocks.create.mockResolvedValue({ data: { id: 'wo-draft' } });
        mocks.clientGet.mockResolvedValue({ data: { data: [] } });
        renderModal({ onCreated });

        const draft = screen.getByRole('button', { name: 'workOrders.saveAsDraft' });
        expect(draft).toBeDisabled();
        await user.type(screen.getByLabelText(/^workOrders\.workOrderTitle/), 'Plan overhaul');
        await user.selectOptions(screen.getByLabelText(/^Facility/), 'facility-1');
        await user.click(draft);

        await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
        expect(mocks.create.mock.calls[0][0]).toMatchObject({ status: 'DRAFT' });
        await waitFor(() => expect(onCreated).toHaveBeenCalledWith('wo-draft'));
    });

    it('submits the type, priority, dates and estimate chosen through the labelled controls', async () => {
        const user = userEvent.setup();
        mocks.create.mockResolvedValue({});
        mocks.clientGet.mockResolvedValue({ data: { data: [] } });
        renderModal();

        await user.type(screen.getByLabelText(/^workOrders\.workOrderTitle/), 'Overhaul pump');
        await user.selectOptions(screen.getByLabelText(/^Facility/), 'facility-1');
        await user.selectOptions(screen.getByLabelText('workOrders.type'), 'EMERGENCY');
        await user.selectOptions(screen.getByLabelText('workOrders.priority'), 'CRITICAL');
        fireEvent.change(screen.getByLabelText('workOrders.scheduledDate'), { target: { value: '2026-12-01' } });
        fireEvent.change(screen.getByLabelText('workOrders.dueDate'), { target: { value: '2026-12-05' } });
        fireEvent.change(screen.getByLabelText('workOrders.estimatedDuration'), { target: { value: '3.5' } });
        await user.click(screen.getByRole('button', { name: 'common.create' }));

        await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
        expect(mocks.create.mock.calls[0][0]).toMatchObject({
            title: 'Overhaul pump',
            type: 'EMERGENCY',
            priority: 'CRITICAL',
            facilityId: 'facility-1',
            scheduledDate: '2026-12-01',
            dueDate: '2026-12-05',
            estimatedHours: 3.5,
        });
    });
});
