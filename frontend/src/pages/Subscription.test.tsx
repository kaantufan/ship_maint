import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockUseSubscription, mockCreateThread } = vi.hoisted(() => ({ mockUseSubscription: vi.fn(), mockCreateThread: vi.fn() }));
vi.mock('../hooks/useSubscription', () => ({ useSubscription: mockUseSubscription }));
vi.mock('../services/api/support', () => ({ supportAPI: { create: mockCreateThread } }));
vi.mock('../hooks/useTerminology', () => ({ useTerminology: () => ({ facility: 'UNIT' }) }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => {
            if (options && 'perUser' in options) {
                return `${key}|${options.perUser}|${options.users}|${options.total}${options.cap === undefined ? '' : `|cap${options.cap}`}`;
            }
            return options && !('date' in options) ? [key, ...Object.values(options)].join('|') : key;
        },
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
        protectedStorageBytes: '1048576',
        aiAssistsRollingMonth: 5,
        apiRequestsRollingMonth: 42,
        distinctActiveUsersRollingMonth: 1,
        lastActivityAt: '2026-08-23T09:00:00.000Z',
    },
    limits: { maxUsers: 2, maxFacilities: 1, maxStorageBytes: '262144000', maxAiAssists: 10, aiAssistsPerUser: 10, aiAssistsActiveUsers: 1, aiAssistsCompanyCap: null },
    percentages: { users: 50, facilities: 100, storage: 0.4, ai: 20 },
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
        expect(screen.getByText('5 / 10')).toBeInTheDocument();
        expect(screen.getByText('subscription.aiAllowance|10|1|10')).toBeInTheDocument();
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
                limits: { maxUsers: 3, maxFacilities: 1, maxStorageBytes: '262144000', maxAiAssists: 20, aiAssistsPerUser: 10, aiAssistsActiveUsers: 2, aiAssistsCompanyCap: null },
                percentages: { users: 67, facilities: 100, storage: 0.4, ai: 28 },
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
        expect(screen.getByText('subscription.aiAllowance|10|2|20')).toBeInTheDocument();
        expect(screen.getByText('subscription.accessPeriod')).toBeInTheDocument();
        expect(screen.getByText('subscription.noTimeLimit')).toBeInTheDocument();
        expect(screen.queryByText('subscription.expiry')).not.toBeInTheDocument();
        expect(screen.queryByText('subscription.notScheduled')).not.toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/EXPIRED|TRIALING|trial|checkout|date:/i);
    });

    it('shows the per-user x users breakdown with the company cap when one is set', () => {
        mockUseSubscription.mockReturnValue({
            summary,
            usage: { ...usage, limits: { ...usage.limits, maxAiAssists: 60, aiAssistsPerUser: 50, aiAssistsActiveUsers: 4, aiAssistsCompanyCap: 60 } },
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
        });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByText('subscription.aiAllowanceCapped|50|4|60|cap60')).toBeInTheDocument();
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

    it('describes the per-vessel plans from the catalog and offers neither Free nor the legacy Team tier', () => {
        mockUseSubscription.mockReturnValue({ summary: { ...summary, planCode: 'free', status: 'ACTIVE', trialEndsAt: null }, usage, isLoading: false, isError: false, refetch: vi.fn() });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByRole('heading', { name: 'subscription.perVesselTitle|UNIT' })).toBeInTheDocument();
        for (const plan of ['starter', 'pro', 'enterprise']) {
            expect(screen.getByRole('heading', { name: `subscription.plan.${plan}` })).toBeInTheDocument();
        }
        expect(screen.queryByRole('heading', { name: 'subscription.plan.team' })).not.toBeInTheDocument();
        expect(screen.getByText('subscription.priceMonthly|USD:99|UNIT')).toBeInTheDocument();
        expect(screen.getByText('subscription.priceAnnual|USD:79|UNIT')).toBeInTheDocument();
        expect(screen.getByText('subscription.priceMonthly|USD:129|UNIT')).toBeInTheDocument();
        expect(screen.getByText('subscription.priceAnnual|USD:105|UNIT')).toBeInTheDocument();
        expect(screen.getByText('subscription.fleetSize|UNIT|1|3')).toBeInTheDocument();
        expect(screen.getByText('subscription.fleetSize|UNIT|4|15')).toBeInTheDocument();
        expect(screen.getByText('subscription.fleetSizeFrom|UNIT|16')).toBeInTheDocument();
        expect(screen.getByText('subscription.usersPerVessel|5|UNIT')).toBeInTheDocument();
        expect(screen.getByText('subscription.noUserLimit')).toBeInTheDocument();
        expect(screen.getByText('subscription.proExtras')).toBeInTheDocument();
        expect(screen.getAllByText('subscription.byAgreement')).toHaveLength(2);
        expect(screen.getAllByRole('button', { name: 'subscription.requestPlan' })).toHaveLength(3);
        // No payment fields and no computed totals: only the published per-vessel figures.
        expect(document.querySelector('input, select, textarea')).toBeNull();
        expect(document.body.textContent).not.toMatch(/checkout|paddle/i);
        expect([...(document.body.textContent ?? '').matchAll(/USD:(\d+)/g)].map(([, amount]) => Number(amount))).toEqual([99, 79, 129, 105]);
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
            subject: 'Paket değişikliği isteği: Fleet Pro (pro)',
            body: 'Fleet Pro paketine geçmek istiyoruz. Plan kodu: pro. Mevcut kullanım: 1 gemi/tesis, 1 aktif kullanıcı.',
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

    it('shows "no user limit" instead of 999 and uses the tenant word for vessels in the usage card', () => {
        mockUseSubscription.mockReturnValue({
            summary: { ...summary, planCode: 'pro', status: 'ACTIVE', trialEndsAt: null },
            usage: { ...usage, limits: { ...usage.limits, maxUsers: 999, maxFacilities: 7 } },
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
        });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.getByText('1 / subscription.noUserLimit')).toBeInTheDocument();
        expect(screen.queryByText(/\/ 999/)).not.toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'subscription.users' })).not.toHaveAttribute('aria-valuenow');
        expect(screen.getByRole('heading', { name: 'UNIT' })).toBeInTheDocument();
        expect(screen.getByText('1 / 7')).toBeInTheDocument();
    });

    it('shows no plan list to an Enterprise tenant', () => {
        mockUseSubscription.mockReturnValue({ summary: { ...summary, planCode: 'enterprise', status: 'ACTIVE', trialEndsAt: null }, usage, isLoading: false, isError: false, refetch: vi.fn() });
        render(<MemoryRouter><Subscription /></MemoryRouter>);

        expect(screen.queryByText('subscription.perVesselTitle')).not.toBeInTheDocument();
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
