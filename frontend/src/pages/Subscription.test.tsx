import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockUseSubscription, mockCreateThread } = vi.hoisted(() => ({ mockUseSubscription: vi.fn(), mockCreateThread: vi.fn() }));
vi.mock('../hooks/useSubscription', () => ({ useSubscription: mockUseSubscription }));
vi.mock('../services/api/support', () => ({ supportAPI: { create: mockCreateThread } }));
vi.mock('../hooks/useTerminology', () => ({ useTerminology: () => ({ facility: 'UNIT' }) }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (options && !('date' in options) ? [key, ...Object.values(options)].join('|') : key),
    }),
}));
vi.mock('../lib/format', () => ({
    formatCurrency: (value: number, currency: string) => `${currency}:${value}`,
    formatDateTime: (value: string) => `date:${value}`,
    formatFileSize: (value: number) => `bytes:${value}`,
    formatNumber: (value: number) => String(value),
}));

import Subscription from './Subscription';

const summary = {
    id: 'subscription-id',
    companyId: 'company-id',
    planCode: 'evaluation',
    status: 'TRIALING',
    source: 'SELF_SERVICE',
    provider: 'NONE',
    startedAt: null,
    trialStartedAt: '2026-08-23T00:00:00.000Z',
    trialEndsAt: '2026-09-22T00:00:00.000Z',
    readOnlyEndsAt: '2026-09-29T00:00:00.000Z',
    currentPeriodStart: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    canceledAt: null,
    endedAt: null,
    version: 1,
    createdAt: '2026-08-23T00:00:00.000Z',
    updatedAt: '2026-08-23T00:00:00.000Z',
};
const usage = {
    companyId: 'company-id',
    subscriptionId: 'subscription-id',
    day: '2026-08-23',
    planCode: 'evaluation',
    status: 'TRIALING',
    measuredAt: '2026-08-23T10:00:00.000Z',
    usage: {
        activeUsers: 1,
        facilities: 1,
        systems: 3,
        equipment: 40,
        protectedStorageBytes: '1048576',
        aiAssistsRollingMonth: 5,
        apiRequestsRollingMonth: 42,
        distinctActiveUsersRollingMonth: 1,
        lastActivityAt: '2026-08-23T09:00:00.000Z',
    },
    limits: { maxUsers: 2, maxFacilities: 1, maxEquipment: 100, maxStorageBytes: '262144000', maxAiAssists: 10 },
    percentages: { users: 50, facilities: 100, equipment: 40, storage: 0.4, ai: 20 },
};

describe('Subscription page', () => {
    beforeEach(() => {
        mockUseSubscription.mockReturnValue({ summary, usage, isLoading: false, isError: false, refetch: vi.fn() });
        mockCreateThread.mockReset();
    });

    it('shows lifecycle, expiry, exact limits and current usage without payment claims', () => {
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByRole('heading', { name: 'subscription.title' })).toBeInTheDocument();
        expect(screen.getByText('subscription.state.TRIALING')).toBeInTheDocument();
        expect(screen.getByText('date:2026-09-22T00:00:00.000Z')).toBeInTheDocument();
        expect(screen.getByText('1 / 2')).toBeInTheDocument();
        expect(screen.getByText('1 / 1')).toBeInTheDocument();
        expect(screen.getByText('bytes:1048576 / bytes:262144000')).toBeInTheDocument();
        expect(screen.getByText('40 / 100')).toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'subscription.equipment' })).toHaveAttribute('aria-valuenow', '40');
        expect(screen.getByText('5 / 10')).toBeInTheDocument();
        expect(screen.getByText('subscription.aiPool')).toBeInTheDocument();
        expect(screen.getByText('subscription.usersDetail')).toBeInTheDocument();
        expect(screen.getByText('subscription.lastActivity')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'subscription.contactSupport' }).getAttribute('href'))
            .toMatch(/^mailto:.+\?subject=subscription\.moreCapacitySubject$/);
        expect(document.body.textContent).not.toMatch(/checkout|card charged|payment successful/i);
    });

    it('shows a Free tenant its plan, limits and usage with no expiry, trial or payment wording', () => {
        mockUseSubscription.mockReturnValue({
            summary: { ...summary, planCode: 'free', status: 'ACTIVE', trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            usage: {
                ...usage,
                planCode: 'free',
                status: 'ACTIVE',
                usage: { ...usage.usage, activeUsers: 2, aiAssistsRollingMonth: 7 },
                limits: { maxUsers: 3, maxFacilities: 1, maxEquipment: 100, maxStorageBytes: '262144000', maxAiAssists: 20 },
                percentages: { users: 67, facilities: 100, equipment: 40, storage: 0.4, ai: 28 },
            },
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
        });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByText('subscription.plan.free')).toBeInTheDocument();
        expect(screen.getByText('subscription.state.ACTIVE')).toBeInTheDocument();
        expect(screen.getByText('2 / 3')).toBeInTheDocument();
        expect(screen.getByText('1 / 1')).toBeInTheDocument();
        expect(screen.getByText('7 / 20')).toBeInTheDocument();
        expect(screen.getByText('subscription.accessPeriod')).toBeInTheDocument();
        expect(screen.getByText('subscription.noTimeLimit')).toBeInTheDocument();
        expect(screen.queryByText('subscription.expiry')).not.toBeInTheDocument();
        expect(screen.queryByText('subscription.notScheduled')).not.toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/EXPIRED|TRIALING|trial|checkout|date:/i);
    });

    it('tells a Free tenant to contact support for more seats, with a pre-addressed mail', () => {
        mockUseSubscription.mockReturnValue({
            summary: { ...summary, planCode: 'free', status: 'ACTIVE', trialEndsAt: null },
            usage,
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
        });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByText('subscription.contactOnly')).toBeInTheDocument();
        expect(screen.getByText(/subscription\.freeMoreSeats/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'subscription.freeContact' }).getAttribute('href'))
            .toMatch(/^mailto:.+\?subject=subscription\.freeMoreSeatsSubject$/);
    });

    it('keeps the evaluation expiry wording and no contact line for non-free plans', () => {
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByText('subscription.expiry')).toBeInTheDocument();
        expect(screen.queryByText('subscription.freeContact')).not.toBeInTheDocument();
    });

    it('describes the packages from the catalog and offers neither Free nor the legacy Team tier', () => {
        mockUseSubscription.mockReturnValue({ summary: { ...summary, planCode: 'free', status: 'ACTIVE', trialEndsAt: null }, usage, isLoading: false, isError: false, refetch: vi.fn() });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByRole('heading', { name: 'subscription.packagesTitle' })).toBeInTheDocument();
        for (const plan of ['starter', 'pro', 'enterprise']) {
            expect(screen.getByRole('heading', { name: `subscription.plan.${plan}` })).toBeInTheDocument();
        }
        expect(screen.queryByRole('heading', { name: 'subscription.plan.team' })).not.toBeInTheDocument();
        expect(screen.getByText('subscription.priceMonthly|USD:119')).toBeInTheDocument();
        expect(screen.getByText('subscription.priceAnnual|USD:99')).toBeInTheDocument();
        expect(screen.getByText('subscription.priceMonthly|USD:299')).toBeInTheDocument();
        expect(screen.getByText('subscription.priceAnnual|USD:249')).toBeInTheDocument();
        expect(screen.getByText('subscription.limitUsers|8')).toBeInTheDocument();
        expect(screen.getByText('subscription.limitUsers|25')).toBeInTheDocument();
        expect(screen.getAllByText('subscription.limitSites|UNIT')).toHaveLength(2);
        expect(screen.getByText('subscription.limitEquipment|2000')).toBeInTheDocument();
        expect(screen.getByText('subscription.limitEquipment|10000')).toBeInTheDocument();
        expect(screen.getByText(`subscription.limitStorage|bytes:${10240 * 1024 * 1024}`)).toBeInTheDocument();
        expect(screen.getByText('subscription.limitAi|400')).toBeInTheDocument();
        expect(screen.getByText('subscription.limitAi|1500')).toBeInTheDocument();
        expect(screen.getByText('subscription.enterpriseScope')).toBeInTheDocument();
        expect(screen.getByText('subscription.proExtras')).toBeInTheDocument();
        expect(screen.getByText('subscription.byAgreement')).toBeInTheDocument();
        expect(screen.getByText('subscription.addOns|USD:15|USD:12|2000|USD:25|USD:20')).toBeInTheDocument();
        expect(screen.getByText('subscription.priceNote')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: 'subscription.requestPlan' })).toHaveLength(3);
        // No payment fields and no computed totals: only the published package and add-on figures.
        expect(document.querySelector('input, select, textarea')).toBeNull();
        expect(document.body.textContent).not.toMatch(/checkout|paddle|perVessel|fleetSize/i);
        expect([...(document.body.textContent ?? '').matchAll(/USD:(\d+)/g)].map(([, amount]) => Number(amount))).toEqual([119, 99, 299, 249, 15, 12, 25, 20]);
    });

    it('opens a Turkish support thread with the plan code and counts, then keeps the button disabled', async () => {
        mockCreateThread.mockResolvedValue({ id: 'thread-1' });
        mockUseSubscription.mockReturnValue({ summary: { ...summary, planCode: 'basic', status: 'ACTIVE', trialEndsAt: null }, usage, isLoading: false, isError: false, refetch: vi.fn() });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        const buttons = screen.getAllByRole('button', { name: 'subscription.requestPlan' });
        expect(buttons).toHaveLength(2);
        fireEvent.click(buttons[0]);

        expect(await screen.findByText('subscription.requestPlanSent')).toBeInTheDocument();
        // Fixed Turkish text for Neryth's operator, whatever the admin's interface language.
        expect(mockCreateThread).toHaveBeenCalledWith({
            subject: 'Paket değişikliği isteği: Professional',
            body: 'Professional paketine geçmek istiyoruz. Plan kodu: pro. Mevcut kullanım: 1 operasyon kullanıcısı, 1 saha, 40 ekipman.',
        });
        for (const button of screen.getAllByRole('button', { name: 'subscription.requestPlan' })) expect(button).toBeDisabled();
        fireEvent.click(buttons[1]);
        expect(mockCreateThread).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('link', { name: 'feedback.support.title' })).toHaveAttribute('href', '/support');
    });

    it('says so when the hourly support-thread limit is reached', async () => {
        mockCreateThread.mockRejectedValue({ response: { status: 429 } });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        fireEvent.click(screen.getAllByRole('button', { name: 'subscription.requestPlan' })[0]);

        expect(await screen.findByRole('alert')).toHaveTextContent('subscription.requestPlanRateLimited');
    });

    it('shows "no user limit" and unlimited sites instead of 999, without a bar, and uses the tenant word for sites', () => {
        mockUseSubscription.mockReturnValue({
            summary: { ...summary, planCode: 'enterprise', status: 'ACTIVE', trialEndsAt: null },
            usage: { ...usage, usage: { ...usage.usage, facilities: 7 }, limits: { ...usage.limits, maxUsers: 999, maxFacilities: 999 } },
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
        });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByText('1 / subscription.noUserLimit')).toBeInTheDocument();
        expect(screen.getByText('7 / subscription.unlimited')).toBeInTheDocument();
        expect(screen.queryByText(/\/ 999/)).not.toBeInTheDocument();
        expect(screen.queryByRole('progressbar', { name: 'subscription.users' })).not.toBeInTheDocument();
        expect(screen.queryByRole('progressbar', { name: 'UNIT' })).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'UNIT' })).toBeInTheDocument();
    });

    it('shows no plan list to an Enterprise tenant', () => {
        mockUseSubscription.mockReturnValue({ summary: { ...summary, planCode: 'enterprise', status: 'ACTIVE', trialEndsAt: null }, usage, isLoading: false, isError: false, refetch: vi.fn() });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.queryByText('subscription.packagesTitle')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'subscription.requestPlan' })).not.toBeInTheDocument();
    });

    it('renders an accessible retry path when either tenant-scoped query fails', () => {
        const refetch = vi.fn();
        mockUseSubscription.mockReturnValue({ summary: undefined, usage: undefined, isLoading: false, isError: true, refetch });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByRole('alert')).toHaveTextContent('subscription.loadFailed');
        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
        expect(refetch).toHaveBeenCalledTimes(1);
    });

    it('uses an aria-busy loading state without inventing zero usage', () => {
        mockUseSubscription.mockReturnValue({ summary: undefined, usage: undefined, isLoading: true, isError: false, refetch: vi.fn() });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByRole('region', { name: 'subscription.title' })).toHaveAttribute('aria-busy', 'true');
        expect(screen.getByRole('status')).toHaveTextContent('common.loading');
        expect(screen.queryByText('0 / 0')).not.toBeInTheDocument();
    });
});
