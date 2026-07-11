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

function renderModal() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    return render(
        <QueryClientProvider client={client}>
            <WorkOrderCreateModal
                isOpen
                onClose={vi.fn()}
                facilities={[
                    { id: 'facility-1', name: 'North Plant' },
                    { id: 'facility-2', name: 'South Plant' },
                ]}
                canAssign
                currentFacilityId={null}
            />
        </QueryClientProvider>,
    );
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
