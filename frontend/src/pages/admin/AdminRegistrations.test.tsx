import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
    list: vi.fn(),
    t: (key: string) => key,
}));

vi.mock('../../services/adminApi', () => ({
    adminRegistrationsAPI: { list: mocks.list },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: mocks.t, i18n: { language: 'en' } }),
}));

import AdminRegistrations from './AdminRegistrations';

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/admin/registrations']}>
                <AdminRegistrations />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('AdminRegistrations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.list.mockResolvedValue({
            data: [{
                id: 'enrollment-1', status: 'VERIFIED', expiresAt: '2026-09-01T00:00:00.000Z',
                verifiedAt: '2026-08-23T12:00:00.000Z', createdAt: '2026-08-23T11:00:00.000Z',
                owner: { id: 'user-1', name: 'Ada Operator', email: 'ada@example.com', role: 'ADMIN', status: 'APPROVED', isActive: true, emailVerified: true, onboardingCompleted: false, createdAt: '2026-08-23T11:00:00.000Z', updatedAt: '2026-08-23T12:00:00.000Z', lastActivityAt: '2026-08-23T13:00:00.000Z' },
                company: { id: 'company-1', name: 'Acme Operations', subdomain: 'acme', status: 'trial', isActive: true, createdAt: '2026-08-23T11:00:00.000Z', suspendedAt: null },
                subscription: { id: 'subscription-1', planCode: 'evaluation', status: 'TRIALING', trialEndsAt: '2026-09-22T12:00:00.000Z', updatedAt: '2026-08-23T12:00:00.000Z' },
            }],
            total: 1,
            page: 1,
            pageSize: 25,
            totalPages: 1,
        });
    });

    it('shows self-service owners with verification, subscription and tenant management link', async () => {
        renderPage();

        expect((await screen.findAllByText('Ada Operator')).length).toBeGreaterThan(0);
        expect(screen.getAllByText('ada@example.com').length).toBeGreaterThan(0);
        expect(screen.getAllByText('admin.registrations.verified').length).toBeGreaterThan(0);
        expect(screen.getAllByText('subscription.state.TRIALING').length).toBeGreaterThan(0);
        expect(screen.getAllByRole('link', { name: 'admin.registrations.manage' })[0]).toHaveAttribute('href', '/admin/tenants/company-1');
    });

    it('sends bounded search and status filters to the API', async () => {
        renderPage();
        await screen.findAllByText('Ada Operator');

        fireEvent.change(screen.getByRole('textbox', { name: 'common.search' }), { target: { value: '  ada  ' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.search' }));
        fireEvent.change(screen.getByRole('combobox', { name: 'admin.registrations.enrollmentStatus' }), { target: { value: 'VERIFIED' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'nav.subscription' }), { target: { value: 'ACTIVE' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'admin.registrations.verificationStatus' }), { target: { value: 'true' } });

        await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({
            search: 'ada',
            status: 'VERIFIED',
            subscriptionStatus: 'ACTIVE',
            emailVerified: true,
            page: 1,
        })));
    });

    it('keeps loading failures visible and retryable', async () => {
        mocks.list.mockRejectedValueOnce(new Error('offline'));
        renderPage();

        expect(await screen.findByRole('alert')).toHaveTextContent('admin.registrations.loadFailed');
        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    });
});
