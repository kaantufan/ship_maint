import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockUseSubscription } = vi.hoisted(() => ({ mockUseSubscription: vi.fn() }));
vi.mock('../hooks/useSubscription', () => ({ useSubscription: mockUseSubscription }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (options && 'perUser' in options
            ? `${key}|${options.perUser}|${options.users}|${options.total}${options.cap === undefined ? '' : `|cap${options.cap}`}`
            : key),
    }),
}));
vi.mock('../lib/format', () => ({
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
