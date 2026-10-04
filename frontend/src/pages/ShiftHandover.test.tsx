import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ShiftHandover from './ShiftHandover';
import { useAuthStore } from '../store/authStore';
import type { User } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const api = vi.hoisted(() => ({
    list: vi.fn(),
    acknowledge: vi.fn(),
}));
const translate = vi.hoisted(() => (key: string) => key);

vi.mock('../services/api/shifts', () => ({
    shiftsAPI: {
        list: api.list,
        acknowledge: api.acknowledge,
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: translate }),
}));

const user = {
    id: 'incoming-1',
    email: 'engineer@example.com',
    name: 'Engineer',
    role: 'TECHNICIAN',
    companyId: 'company-1',
    companyName: 'Neryth',
} satisfies User;

beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user, isAuthenticated: true, token: 'token', refreshToken: null });
    useFacilityStore.setState({
        currentFacilityId: 'facility-1',
        currentFacility: { id: 'facility-1', name: 'North Plant', sector: 'MANUFACTURING' },
    });
    api.list.mockResolvedValue({
        data: [{
            id: 'shift-1',
            facilityId: 'facility-1',
            timezone: 'America/New_York',
            startsAt: '2026-11-01T04:00:00.000Z',
            endsAt: '2026-11-01T13:00:00.000Z',
            version: 4,
            status: 'ACTIVE',
            handover: {
                id: 'handover-1',
                version: 1,
                incomingUserId: user.id,
                openWorkOrderIds: ['wo-1', 'wo-2'],
                acknowledgedAt: null,
            },
        }],
    });
    api.acknowledge.mockResolvedValue({
        data: { id: 'handover-1', acknowledgedAt: '2026-08-12T12:00:00.000Z' },
    });
});

describe('ShiftHandover page contract', () => {
    it('does not refetch an unchanged facility merely because the response rendered', async () => {
        render(<MemoryRouter><ShiftHandover /></MemoryRouter>);

        expect(await screen.findByText('2')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByText('common.loading')).toBeNull());
        expect(api.list).toHaveBeenCalledTimes(1);
    });

    it('renders facility-scoped shift and server-computed open work-order count', async () => {
        render(<MemoryRouter><ShiftHandover /></MemoryRouter>);

        expect(await screen.findByRole('heading', { name: 'shiftHandover.title' })).toBeInTheDocument();
        expect(await screen.findByText('shiftHandover.openWorkOrders')).toBeInTheDocument();
        expect(await screen.findByText('2')).toBeInTheDocument();
        expect(api.list).toHaveBeenCalledWith({ facilityId: 'facility-1' });
    });

    it('acknowledges with the server version and a stable idempotency key', async () => {
        render(<MemoryRouter><ShiftHandover /></MemoryRouter>);
        const button = await screen.findByRole('button', { name: 'shiftHandover.acknowledge' });

        fireEvent.click(button);

        await waitFor(() => expect(api.acknowledge).toHaveBeenCalledWith('handover-1', {
            expectedVersion: 1,
            idempotencyKey: expect.any(String),
        }));
    });

    it('does not offer acknowledgement for a handover assigned to another actor', async () => {
        api.list.mockResolvedValueOnce({
            data: [{
                id: 'shift-2',
                facilityId: 'facility-1',
                timezone: 'UTC',
                startsAt: '2026-08-12T08:00:00.000Z',
                endsAt: '2026-08-12T16:00:00.000Z',
                version: 1,
                status: 'ACTIVE',
                handover: {
                    id: 'handover-2',
                    version: 1,
                    incomingUserId: 'other-user',
                    openWorkOrderIds: [],
                    acknowledgedAt: null,
                },
            }],
        });
        render(<MemoryRouter><ShiftHandover /></MemoryRouter>);

        expect(await screen.findByText('UTC · shiftHandover.status.ACTIVE')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'shiftHandover.acknowledge' })).toBeNull();
        expect(api.acknowledge).not.toHaveBeenCalled();
    });
});
