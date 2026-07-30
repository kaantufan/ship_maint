import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authAPI, authState, toast } = vi.hoisted(() => ({
    authAPI: {
        me: vi.fn(),
        getMyMaintenance: vi.fn(),
        changePassword: vi.fn(),
    },
    authState: {
        user: {
            id: 'user-1',
            name: 'Ada Engineer',
            email: 'ada@example.test',
            role: 'TECHNICIAN',
            rank: 'CHIEF',
            companyName: 'Neryth Fleet',
        },
    },
    toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ authAPI }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector?: (state: typeof authState) => unknown) => (
        selector ? selector(authState) : authState
    ),
    getRankDisplayName: (rank?: string) => `rank:${rank ?? 'none'}`,
    isAdmin: (user?: typeof authState.user) => (
        user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN'
    ),
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', part: 'Part' }),
}));
vi.mock('../components/HintButton', () => ({
    default: ({ hint }: { hint: string }) => <span>hint:{hint}</span>,
}));
vi.mock('react-hot-toast', () => ({ default: toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

import MyAccount from './MyAccount';

const profile = {
    data: {
        facilityAssignments: [{
            facility: { id: 'facility-1', name: 'MV Neryth', identifier: 'IMO-123' },
        }],
        partAssignments: [{
            part: { id: 'part-1', name: 'Main Engine' },
        }],
    },
};

const records = [
    {
        id: 'record-approved',
        status: 'APPROVED',
        part: { name: 'Main Engine' },
        workDescription: 'Approved maintenance',
        performedDate: '2026-07-20T12:00:00.000Z',
    },
    {
        id: 'record-rejected',
        status: 'REJECTED',
        part: { name: 'Generator' },
        workDescription: 'Rejected maintenance',
        performedDate: '2026-07-21T12:00:00.000Z',
    },
    {
        id: 'record-pending',
        status: 'PENDING',
        part: null,
        workDescription: 'Pending maintenance',
        performedDate: '2026-07-22T12:00:00.000Z',
    },
];

function renderPage() {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <MyAccount />
        </QueryClientProvider>,
    );
}

function passwordForm() {
    return screen.getByPlaceholderText('account.currentPasswordPlaceholder')
        .closest('form') as HTMLFormElement;
}

describe('MyAccount', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        authState.user.role = 'TECHNICIAN';
        authState.user.rank = 'CHIEF';
        authAPI.me.mockResolvedValue(profile);
        authAPI.getMyMaintenance.mockImplementation(async ({ page }: { page: number }) => ({
            data: page === 1 ? records : [records[2]],
            pagination: { page, pages: 2 },
        }));
        authAPI.changePassword.mockResolvedValue({ success: true });
    });

    it('renders a profile loading skeleton before identity data resolves', () => {
        authAPI.me.mockReturnValue(new Promise(() => undefined));
        const { container } = renderPage();
        expect(container.querySelectorAll('.skeleton').length).toBeGreaterThanOrEqual(7);
        expect(screen.queryByText('account.title')).toBeNull();
    });

    it('renders profile, assignment, rank, and all maintenance status variants', async () => {
        renderPage();
        expect(await screen.findByText('Ada Engineer')).toBeInTheDocument();
        expect(screen.getByText('ada@example.test')).toBeInTheDocument();
        expect(screen.getByText('rank:CHIEF')).toBeInTheDocument();
        expect(screen.getByText('Neryth Fleet')).toBeInTheDocument();
        expect(screen.getByText('MV Neryth')).toBeInTheDocument();
        expect(screen.getByText('IMO-123')).toBeInTheDocument();
        expect(screen.getAllByText('Main Engine')).toHaveLength(2);
        expect(screen.getByText('maintenance.approved')).toBeInTheDocument();
        expect(screen.getByText('maintenance.rejected')).toBeInTheDocument();
        expect(screen.getByText('maintenance.pending')).toBeInTheDocument();
        expect(screen.getByText('account.unknownPart')).toBeInTheDocument();
    });

    it('distinguishes admin all-facility access from an unassigned technician', async () => {
        authAPI.me.mockResolvedValueOnce({
            data: { facilityAssignments: [], partAssignments: [] },
        });
        authAPI.getMyMaintenance.mockResolvedValueOnce({ data: [] });
        authState.user.role = 'ADMIN';
        const { unmount } = renderPage();
        expect(await screen.findByText('roles.ADMIN')).toBeInTheDocument();
        expect(screen.getByText('account.allFacilitiesAccess')).toBeInTheDocument();
        expect(screen.getByText('account.noAssignedPart')).toBeInTheDocument();
        unmount();

        authState.user.role = 'TECHNICIAN';
        authAPI.me.mockResolvedValueOnce({ data: {} });
        authAPI.getMyMaintenance.mockResolvedValueOnce({ data: [] });
        renderPage();
        expect(await screen.findByText('account.noAssignedFacility')).toBeInTheDocument();
        expect(screen.getByText('account.noAssignedPart')).toBeInTheDocument();
    });

    it('shows maintenance loading and empty states independently of the profile', async () => {
        authAPI.getMyMaintenance.mockReturnValueOnce(new Promise(() => undefined));
        const { container, unmount } = renderPage();
        await screen.findByText('Ada Engineer');
        expect(container.querySelector('.account-recentActivities .animate-spin')).toBeNull();
        expect(container.querySelector('.animate-spin')).toBeInTheDocument();
        unmount();

        authAPI.getMyMaintenance.mockResolvedValueOnce({ data: [] });
        renderPage();
        expect(await screen.findByText('account.noMaintenanceRecords')).toBeInTheDocument();
    });

    it('moves through bounded maintenance pages using server pagination', async () => {
        renderPage();
        await screen.findByText('Approved maintenance');
        const previous = screen.getByRole('button', { name: 'common.previous' });
        const next = screen.getByRole('button', { name: 'common.next' });
        expect(previous).toBeDisabled();
        fireEvent.click(next);
        await waitFor(() => expect(authAPI.getMyMaintenance).toHaveBeenCalledWith({
            page: 2,
            limit: 10,
        }));
        await waitFor(() => expect(screen.getByText(/common\.page 2 \/ 2/)).toBeInTheDocument());
        expect(screen.getByRole('button', { name: 'common.next' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'common.previous' }));
        await waitFor(() => expect(authAPI.getMyMaintenance).toHaveBeenLastCalledWith({
            page: 1,
            limit: 10,
        }));
    });

    it('validates password policy and confirmation before sending credentials', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'account.changePassword' }));
        const form = passwordForm();
        fireEvent.submit(form);
        expect(await screen.findByText('account.currentPasswordRequired')).toBeInTheDocument();
        expect(screen.getByText('account.newPasswordRequired')).toBeInTheDocument();
        expect(screen.getByText('register.confirmRequired')).toBeInTheDocument();

        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="currentPassword"]')!, {
            target: { value: 'Current123' },
        });
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="newPassword"]')!, {
            target: { value: 'weak' },
        });
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!, {
            target: { value: 'different' },
        });
        fireEvent.submit(form);
        expect(await screen.findByText('auth.passwordPolicy')).toBeInTheDocument();
        expect(screen.getByText('register.passwordsDoNotMatch')).toBeInTheDocument();
        expect(authAPI.changePassword).not.toHaveBeenCalled();
    });

    it('changes a valid password, clears the form, and supports cancel', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'account.changePassword' }));
        let form = passwordForm();
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="currentPassword"]')!, {
            target: { value: 'Current123' },
        });
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="newPassword"]')!, {
            target: { value: 'NewPassword1' },
        });
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!, {
            target: { value: 'NewPassword1' },
        });
        fireEvent.submit(form);
        await waitFor(() => expect(authAPI.changePassword).toHaveBeenCalledWith(
            'Current123',
            'NewPassword1',
        ));
        await waitFor(() => expect(screen.queryByPlaceholderText(
            'account.currentPasswordPlaceholder',
        )).toBeNull());
        expect(toast.success).toHaveBeenCalledWith('account.passwordChanged');

        fireEvent.click(screen.getByRole('button', { name: 'account.changePassword' }));
        form = passwordForm();
        fireEvent.change(form.querySelector<HTMLInputElement>('input[name="currentPassword"]')!, {
            target: { value: 'draft' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        expect(screen.queryByPlaceholderText('account.currentPasswordPlaceholder')).toBeNull();
    });

    it('keeps password correction available after legacy, canonical, and fallback API errors', async () => {
        authAPI.changePassword
            .mockRejectedValueOnce({ response: { data: { error: 'Current password is wrong' } } })
            .mockRejectedValueOnce({
                response: {
                    data: {
                        error: {
                            code: 'PASSWORD_REUSE_FORBIDDEN',
                            message: 'Choose a password you have not used before',
                        },
                    },
                },
            })
            .mockRejectedValueOnce(new Error('offline'));
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'account.changePassword' }));
        const form = passwordForm();
        for (const [name, value] of [
            ['currentPassword', 'Current123'],
            ['newPassword', 'NewPassword1'],
            ['confirmPassword', 'NewPassword1'],
        ]) {
            fireEvent.change(form.querySelector(`input[name="${name}"]`)!, {
                target: { value },
            });
        }
        fireEvent.submit(form);
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
            'Current password is wrong',
        ));
        expect(form).toBeInTheDocument();

        fireEvent.submit(form);
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
            'Choose a password you have not used before',
        ));

        fireEvent.submit(form);
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
            'account.passwordChangeFailed',
        ));
    });
});
