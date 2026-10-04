import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockUseSubscription } = vi.hoisted(() => ({ mockUseSubscription: vi.fn() }));
vi.mock('../hooks/useSubscription', () => ({ useSubscription: mockUseSubscription }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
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
    limits: { maxUsers: 2, maxFacilities: 1, maxStorageBytes: '262144000', maxAiAssists: 25 },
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
        expect(screen.getByText('5 / 25')).toBeInTheDocument();
        expect(screen.getByText('subscription.lastActivity')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'subscription.manageAction' })).toHaveAttribute('href', '/settings/subscription/unavailable');
        expect(document.body.textContent).not.toMatch(/checkout|card charged|payment successful/i);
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
