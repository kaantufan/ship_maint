import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
    list: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    setRemainingDays: vi.fn(),
    t: (key: string) => key,
}));

vi.mock('../../services/adminApi', () => ({
    adminRegistrationsAPI: {
        list: mocks.list,
        approve: mocks.approve,
        reject: mocks.reject,
        setRemainingDays: mocks.setRemainingDays,
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: mocks.t, i18n: { language: 'en' } }),
}));

import AdminRegistrations from './AdminRegistrations';
import { useAdminStore } from '../../store/adminStore';

function renderPage(initialEntry = '/admin/registrations') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[initialEntry]}>
                <AdminRegistrations />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('AdminRegistrations', () => {
    beforeEach(() => {
        useAdminStore.setState({ adminUser: { id: 'admin-1', email: 'admin@neryth.test', name: 'Admin', role: 'PLATFORM_ADMIN', permissions: ['tenant.read', 'tenant.manage'] } });
        vi.clearAllMocks();
        mocks.list.mockResolvedValue({
            data: [{
                id: 'enrollment-1', status: 'PENDING_ADMIN_APPROVAL', expiresAt: '2026-09-01T00:00:00.000Z',
                verifiedAt: '2026-08-23T12:00:00.000Z', createdAt: '2026-08-23T11:00:00.000Z',
                reviewRequestedAt: '2026-08-23T12:00:00.000Z', reviewedAt: null, decisionReason: null,
                owner: { id: 'user-1', name: 'Ada Operator', email: 'ada@example.com', role: 'ADMIN', status: 'APPROVED', isActive: true, emailVerified: true, onboardingCompleted: false, createdAt: '2026-08-23T11:00:00.000Z', updatedAt: '2026-08-23T12:00:00.000Z', lastActivityAt: '2026-08-23T13:00:00.000Z' },
                company: { id: 'company-1', name: 'Acme Operations', subdomain: 'acme', status: 'trial', isActive: true, createdAt: '2026-08-23T11:00:00.000Z', suspendedAt: null },
                subscription: { id: 'subscription-1', planCode: 'evaluation', status: 'PENDING_ADMIN_APPROVAL', trialEndsAt: null, updatedAt: '2026-08-23T12:00:00.000Z' },
            }, {
                id: 'enrollment-2', status: 'APPROVED', expiresAt: '2026-09-01T00:00:00.000Z',
                verifiedAt: '2026-08-23T12:00:00.000Z', createdAt: '2026-08-23T11:00:00.000Z',
                reviewRequestedAt: '2026-08-23T12:00:00.000Z', reviewedAt: '2026-08-23T12:10:00.000Z', decisionReason: null, approvedTrialDays: 30,
                owner: { id: 'user-2', name: 'Mert Technician', email: 'mert@example.com', role: 'ADMIN', status: 'APPROVED', isActive: true, emailVerified: true, onboardingCompleted: false, createdAt: '2026-08-23T11:00:00.000Z', updatedAt: '2026-08-23T12:00:00.000Z', lastActivityAt: null },
                company: { id: 'company-2', name: 'Northwind Works', subdomain: 'northwind', status: 'trial', isActive: true, createdAt: '2026-08-23T11:00:00.000Z', suspendedAt: null },
                subscription: { id: 'subscription-2', planCode: 'evaluation', status: 'TRIALING', trialEndsAt: '2026-09-22T12:00:00.000Z', updatedAt: '2026-08-23T12:00:00.000Z' },
            }],
            total: 1,
            page: 1,
            pageSize: 25,
            totalPages: 1,
        });
        mocks.approve.mockResolvedValue({ success: true });
        mocks.reject.mockResolvedValue({ success: true });
        mocks.setRemainingDays.mockResolvedValue({ success: true });
    });

    it('shows self-service owners with verification, subscription and tenant management link', async () => {
        renderPage();

        expect((await screen.findAllByText('Ada Operator')).length).toBeGreaterThan(0);
        expect(screen.getAllByText('ada@example.com').length).toBeGreaterThan(0);
        expect(screen.getAllByText('admin.registrations.verified').length).toBeGreaterThan(0);
        expect(screen.getAllByText('subscription.state.PENDING_ADMIN_APPROVAL').length).toBeGreaterThan(0);
        expect(screen.getAllByRole('link', { name: 'admin.registrations.manage' })[0]).toHaveAttribute('href', '/admin/tenants/company-1');
    });

    it('sends bounded search and status filters to the API', async () => {
        renderPage();
        await screen.findAllByText('Ada Operator');

        fireEvent.change(screen.getByRole('textbox', { name: 'common.search' }), { target: { value: '  ada  ' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.search' }));
        fireEvent.change(screen.getByRole('combobox', { name: 'admin.registrations.enrollmentStatus' }), { target: { value: 'PENDING_ADMIN_APPROVAL' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'nav.subscription' }), { target: { value: 'ACTIVE' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'admin.registrations.verificationStatus' }), { target: { value: 'true' } });

        await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({
            search: 'ada',
            status: 'PENDING_ADMIN_APPROVAL',
            subscriptionStatus: 'ACTIVE',
            emailVerified: true,
            page: 1,
        })));
    });

    it('hides approval actions from roles without tenant.manage', async () => {
        useAdminStore.setState({ adminUser: { id: 'support-1', email: 'support@neryth.test', name: 'Support', role: 'PLATFORM_SUPPORT', permissions: ['tenant.read'] } });
        renderPage();

        expect((await screen.findAllByText('Ada Operator')).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'admin.registrations.approve' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'admin.registrations.reject' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'admin.registrations.adjustDays' })).not.toBeInTheDocument();
    });

    it('offers no day change for a started Fleet Pilot', async () => {
        mocks.list.mockResolvedValueOnce({
            data: [{
                id: 'enrollment-3', status: 'APPROVED', expiresAt: '2026-09-01T00:00:00.000Z',
                verifiedAt: '2026-08-23T12:00:00.000Z', createdAt: '2026-08-23T11:00:00.000Z',
                reviewRequestedAt: null, reviewedAt: null, decisionReason: null, approvedTrialDays: null,
                owner: { id: 'user-3', name: 'Pilot Owner', email: 'pilot@example.com', role: 'ADMIN', status: 'APPROVED', isActive: true, emailVerified: true, onboardingCompleted: true, createdAt: '2026-08-23T11:00:00.000Z', updatedAt: '2026-08-23T12:00:00.000Z', lastActivityAt: null },
                company: { id: 'company-3', name: 'Pilot Shipping', subdomain: 'pilot', status: 'trial', isActive: true, createdAt: '2026-08-23T11:00:00.000Z', suspendedAt: null },
                subscription: { id: 'subscription-3', planCode: 'evaluation', status: 'TRIALING', trialEndsAt: '2026-09-22T12:00:00.000Z', updatedAt: '2026-08-23T12:00:00.000Z' },
            }],
            total: 1,
            page: 1,
            pageSize: 25,
            totalPages: 1,
        });
        renderPage();

        expect((await screen.findAllByText('Pilot Owner')).length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'admin.registrations.adjustDays' })).not.toBeInTheDocument();
    });

    it('keeps loading failures visible and retryable', async () => {
        mocks.list.mockRejectedValueOnce(new Error('offline'));
        renderPage();

        expect(await screen.findByRole('alert')).toHaveTextContent('admin.registrations.loadFailed');
        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    });

    it('approves an email-verified evaluation for exactly 30 days only after confirmation', async () => {
        renderPage();
        await screen.findAllByText('Ada Operator');

        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.approve' })[0]);
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('admin.registrations.approvePrompt')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.registrations.approve' }));

        await waitFor(() => expect(mocks.approve).toHaveBeenCalledWith('enrollment-1', { trialDays: 30 }));
    });

    it('collects a rejection reason and changes remaining days only for active evaluations', async () => {
        renderPage();
        await screen.findAllByText('Ada Operator');

        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.reject' })[0]);
        const rejectDialog = screen.getByRole('dialog');
        fireEvent.change(within(rejectDialog).getByLabelText('admin.registrations.rejectionReason'), { target: { value: 'Not ready for a pilot' } });
        fireEvent.click(within(rejectDialog).getByRole('button', { name: 'admin.registrations.reject' }));
        await waitFor(() => expect(mocks.reject).toHaveBeenCalledWith('enrollment-1', { reason: 'Not ready for a pilot' }));

        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.adjustDays' })[0]);
        const daysDialog = screen.getByRole('dialog');
        fireEvent.change(within(daysDialog).getByLabelText('admin.registrations.remainingDays'), { target: { value: '14' } });
        fireEvent.click(within(daysDialog).getByRole('button', { name: 'admin.registrations.saveRemainingDays' }));
        await waitFor(() => expect(mocks.setRemainingDays).toHaveBeenCalledWith('enrollment-2', { daysRemaining: 14 }));
    });

    it.each([
        [{ response: { data: { error: 'Approval is unavailable' } } }, 'Approval is unavailable'],
        [{ response: { data: { error: { code: 'REVIEW_CONFLICT', message: 'Another reviewer decided this request' } } } }, 'Another reviewer decided this request'],
        [{ response: { data: { error: { message: 42 } } } }, 'common.operationFailed'],
        [new Error('offline'), 'common.operationFailed'],
    ])('keeps a failed approval open with a bounded API error message', async (error, message) => {
        mocks.approve.mockRejectedValueOnce(error);
        renderPage();
        await screen.findAllByText('Ada Operator');
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.approve' })[0]);
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.registrations.approve' }));

        expect(await within(dialog).findByRole('alert')).toHaveTextContent(String(message));
        expect(mocks.approve).toHaveBeenCalledWith('enrollment-1', { trialDays: 30 });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.approve' })[0]);
        expect(within(screen.getByRole('dialog')).queryByRole('alert')).not.toBeInTheDocument();
    });

    it('does not treat an unsuccessful approval response as an accepted decision', async () => {
        mocks.approve.mockResolvedValueOnce({ success: false });
        renderPage();
        await screen.findAllByText('Ada Operator');
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.approve' })[0]);
        const dialog = screen.getByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'admin.registrations.approve' }));

        expect(await within(dialog).findByRole('alert')).toHaveTextContent('common.operationFailed');
        expect(mocks.list).toHaveBeenCalledTimes(1);
        expect(dialog).toBeInTheDocument();
    });

    it.each(['   ', ' ab ', 'x'.repeat(501)])('rejects an invalid trimmed reason before making an API request', async (reason) => {
        renderPage();
        await screen.findAllByText('Ada Operator');
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.reject' })[0]);
        const dialog = screen.getByRole('dialog');
        const input = within(dialog).getByLabelText('admin.registrations.rejectionReason');
        fireEvent.change(input, { target: { value: reason } });
        fireEvent.submit(input.closest('form')!);

        expect(within(dialog).getByRole('alert')).toHaveTextContent('admin.registrations.rejectionReasonHelp');
        expect(mocks.reject).not.toHaveBeenCalled();
    });

    it.each(['', '0', '366', '1.5'])('rejects invalid remaining-day values before making an API request', async (days) => {
        renderPage();
        await screen.findAllByText('Ada Operator');
        fireEvent.click(screen.getAllByRole('button', { name: 'admin.registrations.adjustDays' })[0]);
        const dialog = screen.getByRole('dialog');
        const input = within(dialog).getByLabelText('admin.registrations.remainingDays');
        fireEvent.change(input, { target: { value: days } });
        fireEvent.submit(input.closest('form')!);

        expect(within(dialog).getByRole('alert')).toHaveTextContent('admin.registrations.remainingDaysHelp');
        expect(mocks.setRemainingDays).not.toHaveBeenCalled();
    });

    it('ignores malformed URL filters and clears a selected unverified filter', async () => {
        renderPage('/admin/registrations?page=-2&status=UNKNOWN&subscriptionStatus=INVALID&emailVerified=false');
        await screen.findAllByText('Ada Operator');
        expect(mocks.list).toHaveBeenCalledWith({ page: 1, pageSize: 25, emailVerified: false });

        fireEvent.change(screen.getByRole('combobox', { name: 'admin.registrations.verificationStatus' }), { target: { value: '' } });
        await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 25 }));
        expect(screen.queryByRole('button', { name: 'common.clearFilters' })).not.toBeInTheDocument();
    });

    it('clears all active filters and resets pagination when requested', async () => {
        renderPage('/admin/registrations?page=3&search=ada&status=APPROVED&subscriptionStatus=TRIALING&emailVerified=true');
        await screen.findAllByText('Ada Operator');
        fireEvent.click(screen.getByRole('button', { name: 'common.clearFilters' }));

        await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 25 }));
        expect(screen.getByRole('textbox', { name: 'common.search' })).toHaveValue('');
        expect(screen.queryByRole('button', { name: 'common.clearFilters' })).not.toBeInTheDocument();
    });
});
