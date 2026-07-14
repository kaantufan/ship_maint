import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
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

function renderModal(overrides: Partial<React.ComponentProps<typeof WorkOrderCreateModal>> = {}) {
    const client = new QueryClient({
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

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility \*$/ }), 'facility-1');
        expect(await screen.findByText('components.systemsLoading')).toBeInTheDocument();
        pending.resolve({ data: { data: [] } });
        expect(await screen.findByText('components.systemsEmpty')).toBeInTheDocument();

        mocks.clientGet.mockRejectedValueOnce(new Error('systems unavailable'));
        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility \*$/ }), 'facility-2');
        expect(await screen.findByText('components.systemsLoadError')).toBeInTheDocument();
        mocks.clientGet.mockResolvedValueOnce({ data: { data: [{ id: 'system-1', name: 'Engine' }] } });
        await user.click(screen.getByRole('button', { name: 'components.retry' }));
        expect(await screen.findByRole('option', { name: 'Engine' })).toBeInTheDocument();
    });

    it('renders component prerequisite, loading, empty, and error states with retry', async () => {
        const user = userEvent.setup();
        const partsPending = deferred<{ data: { data: never[] } }>();
        mocks.clientGet.mockImplementation((url: string) => {
            if (url === '/systems') return Promise.resolve({ data: { data: [{ id: 'system-1', name: 'Engine' }, { id: 'system-2', name: 'Auxiliary' }] } });
            return partsPending.promise;
        });
        renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility \*$/ }), 'facility-1');
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveTextContent('components.selectSystemFirst');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        expect(await screen.findByText('components.partsLoading')).toBeInTheDocument();
        partsPending.resolve({ data: { data: [] } });
        expect(await screen.findByText('components.partsEmpty')).toBeInTheDocument();

        mocks.clientGet.mockRejectedValueOnce(new Error('parts unavailable'));
        await user.selectOptions(screen.getByRole('combobox', { name: 'System' }), 'system-2');
        expect(await screen.findByText('components.partsLoadError')).toBeInTheDocument();
        mocks.clientGet.mockResolvedValueOnce({ data: { data: [{ id: 'part-2', name: 'Filter' }] } });
        await user.click(screen.getByRole('button', { name: 'components.retry' }));
        expect(await screen.findByRole('option', { name: 'Filter' })).toBeInTheDocument();
    });

    it('clears descendants and reports access changes for exact 403 responses', async () => {
        const user = userEvent.setup();
        mocks.clientGet.mockImplementation((url: string) => url === '/systems'
            ? Promise.resolve({ data: { data: [{ id: 'system-1', name: 'Engine' }] } })
            : Promise.reject(apiError(403)));
        renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility \*$/ }), 'facility-1');
        const system = await screen.findByRole('combobox', { name: 'System' });
        await user.selectOptions(system, 'system-1');

        expect(await screen.findByText('components.accessChanged')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveValue('');
        expect(system).toHaveValue('');
        expect(screen.getByRole('button', { name: 'components.retry' })).toBeInTheDocument();
    });

    it('fails closed when system access changes with an exact 403 response', async () => {
        const user = userEvent.setup();
        mocks.clientGet.mockRejectedValue(apiError(403));
        renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility \*$/ }), 'facility-1');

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

        const facility = screen.getByRole('combobox', { name: /^Facility \*$/ });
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
        expect(view.client.getQueryData(['parts', 'system-old'])).toBeUndefined();
        expect(screen.queryByRole('option', { name: 'Stale Filter' })).not.toBeInTheDocument();
    });

    it('clears cascade selections across close and reopen', async () => {
        const user = userEvent.setup();
        mocks.clientGet.mockImplementation((url: string) => Promise.resolve({ data: { data: url === '/systems'
            ? [{ id: 'system-1', name: 'Engine' }]
            : [{ id: 'part-1', name: 'Spark Plug' }] } }));
        const view = renderModal();

        await user.selectOptions(screen.getByRole('combobox', { name: /^Facility \*$/ }), 'facility-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'System' }), 'system-1');
        await user.selectOptions(await screen.findByRole('combobox', { name: 'Part' }), 'part-1');
        view.rerenderModal({ isOpen: false });
        view.rerenderModal({ isOpen: true });

        expect(screen.getByRole('combobox', { name: /^Facility \*$/ })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: 'System' })).toHaveValue('');
        expect(screen.getByRole('combobox', { name: 'Part' })).toHaveValue('');
    });
});
