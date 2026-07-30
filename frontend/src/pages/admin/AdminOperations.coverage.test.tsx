import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryOptions {
    queryKey: unknown[];
    queryFn: () => Promise<unknown>;
}

interface MutationOptions {
    mutationFn: () => Promise<unknown>;
    onSuccess?: () => void;
}

const {
    listActivity,
    aiOverview,
    aiQuotas,
    saveQuota,
    invalidateQueries,
    activityState,
    aiState,
    quotaState,
    mutationState,
} = vi.hoisted(() => ({
    listActivity: vi.fn(),
    aiOverview: vi.fn(),
    aiQuotas: vi.fn(),
    saveQuota: vi.fn(),
    invalidateQueries: vi.fn(),
    activityState: {
        data: undefined as unknown,
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
    },
    aiState: { data: undefined as unknown },
    quotaState: { data: [] as unknown[] },
    mutationState: { isPending: false },
}));

vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries }),
    useQuery: (options: QueryOptions) => {
        void options.queryFn();
        const key = JSON.stringify(options.queryKey);
        if (key.includes('activity')) return activityState;
        if (key.includes('quotas')) return quotaState;
        return aiState;
    },
    useMutation: (options: MutationOptions) => ({
        isPending: mutationState.isPending,
        mutate: () => {
            void options.mutationFn().then(() => options.onSuccess?.());
        },
    }),
}));
vi.mock('../../services/adminApi', () => ({
    adminActivityAPI: { list: listActivity },
    adminAiUsageAPI: {
        overview: aiOverview,
        quotas: aiQuotas,
        saveQuota,
    },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (
            values ? `${key}:${JSON.stringify(values)}` : key
        ),
    }),
}));
vi.mock('../../components/admin/AdminActivityFilters', () => ({
    default: ({ companyId, eventCode, userId, onChange }: {
        companyId: string;
        eventCode: string;
        userId: string;
        onChange: (key: string, value: string) => void;
    }) => (
        <div>
            <button type="button" onClick={() => onChange('companyId', companyId ? '' : 'company-1')}>
                activity-company:{companyId || 'all'}
            </button>
            <button type="button" onClick={() => onChange('eventCode', eventCode ? '' : 'WO_DONE')}>
                activity-event:{eventCode || 'all'}
            </button>
            <button type="button" onClick={() => onChange('userId', userId ? '' : 'user-1')}>
                activity-user:{userId || 'all'}
            </button>
        </div>
    ),
}));
vi.mock('../../components/admin/AdminActivityTimeline', () => ({
    default: ({ items }: { items: Array<{ id: string }> }) => (
        <div>timeline:{items.map(item => item.id).join(',')}</div>
    ),
}));
vi.mock('../../components/admin/AdminScopeSelector', () => ({
    default: ({ companyId, onCompanyChange }: {
        companyId: string;
        onCompanyChange: (value: string) => void;
    }) => (
        <button type="button" onClick={() => onCompanyChange(companyId ? '' : 'company-1')}>
            ai-company:{companyId || 'all'}
        </button>
    ),
}));

import AdminActivity from './AdminActivity';
import AdminAiUsage from './AdminAiUsage';

function renderActivity(path = '/admin/activity') {
    return render(
        <MemoryRouter initialEntries={[path]}>
            <AdminActivity />
        </MemoryRouter>,
    );
}

describe('AdminActivity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        activityState.data = undefined;
        activityState.isLoading = false;
        activityState.isError = false;
        activityState.refetch.mockResolvedValue({});
        listActivity.mockResolvedValue({});
    });

    it('loads default and filtered activity, resets cursor and paginates', async () => {
        activityState.data = {
            items: [{ id: 'event-1' }, { id: 'event-2' }],
            nextCursor: 'cursor-2',
        };
        renderActivity('/admin/activity?cursor=old-cursor');

        expect(screen.getByText('timeline:event-1,event-2')).toBeTruthy();
        expect(listActivity).toHaveBeenCalledWith({
            companyId: undefined,
            eventCode: undefined,
            userId: undefined,
            cursor: 'old-cursor',
            pageSize: 50,
        });

        fireEvent.click(screen.getByText('activity-company:all'));
        await waitFor(() => expect(listActivity).toHaveBeenCalledWith(
            expect.objectContaining({ companyId: 'company-1', cursor: undefined }),
        ));
        fireEvent.click(screen.getByText('activity-event:all'));
        await waitFor(() => expect(listActivity).toHaveBeenCalledWith(
            expect.objectContaining({ eventCode: 'WO_DONE' }),
        ));
        fireEvent.click(screen.getByText('activity-user:all'));
        await waitFor(() => expect(listActivity).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'user-1' }),
        ));

        fireEvent.click(screen.getByText('admin.activity.loadMore'));
        await waitFor(() => expect(listActivity).toHaveBeenCalledWith(
            expect.objectContaining({ cursor: 'cursor-2' }),
        ));
        fireEvent.click(screen.getByText('activity-company:company-1'));
        await waitFor(() => expect(listActivity).toHaveBeenCalledWith(
            expect.objectContaining({ companyId: undefined, cursor: undefined }),
        ));
    });

    it('renders loading, retryable error and both empty messages', () => {
        activityState.isLoading = true;
        const view = renderActivity();
        expect(screen.getByText('common.loading')).toBeTruthy();
        view.unmount();

        activityState.isLoading = false;
        activityState.isError = true;
        const errorView = renderActivity();
        fireEvent.click(screen.getByText('common.retry'));
        expect(activityState.refetch).toHaveBeenCalled();
        errorView.unmount();

        activityState.isError = false;
        activityState.data = { items: [], nextCursor: null };
        const emptyView = renderActivity();
        expect(screen.getByText('admin.activity.empty')).toBeTruthy();
        emptyView.unmount();

        renderActivity('/admin/activity?eventCode=LOGIN');
        expect(screen.getByText('admin.activity.filteredEmpty')).toBeTruthy();
    });
});

describe('AdminAiUsage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mutationState.isPending = false;
        aiOverview.mockResolvedValue({});
        aiQuotas.mockResolvedValue([]);
        saveQuota.mockResolvedValue({});
        aiState.data = {
            totals: {
                calls: 24,
                tokens: 12500,
                costUsd: 1.23456,
                successRate: 0.875,
            },
            companies: [{
                company: { id: 'company-1', name: 'Oceanic' },
                tokens: 10000,
                costUsd: 0.75,
            }],
            users: [{
                user: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
                company: { id: 'company-1', name: 'Oceanic' },
                tokens: 2500,
            }, {
                user: undefined,
                company: { id: 'company-2', name: 'Unknown Co' },
                tokens: 1,
            }],
        };
        quotaState.data = [{
            id: 'quota-1',
            userId: null,
            monthlyTokenLimit: 100000,
            monthlyCostLimitUsd: 25,
        }, {
            id: 'quota-2',
            userId: 'user-1',
            monthlyTokenLimit: null,
            monthlyCostLimitUsd: null,
        }];
    });

    it('loads global/company usage and saves normalized hard-stop quota values', async () => {
        render(<AdminAiUsage />);

        expect(screen.getByText('24')).toBeTruthy();
        expect(screen.getByText('12500')).toBeTruthy();
        expect(screen.getByText('$1.2346')).toBeTruthy();
        expect(screen.getByText('12.50%')).toBeTruthy();
        expect(screen.getAllByText('Oceanic').length).toBeGreaterThan(0);
        expect(aiOverview).toHaveBeenCalledWith({});
        expect(aiQuotas).toHaveBeenCalledWith(undefined);

        fireEvent.click(screen.getByText('ai-company:all'));
        await waitFor(() => {
            expect(aiOverview).toHaveBeenCalledWith({ companyId: 'company-1' });
            expect(aiQuotas).toHaveBeenCalledWith('company-1');
        });
        const inputs = screen.getAllByRole('spinbutton');
        fireEvent.change(inputs[0], { target: { value: '250000' } });
        fireEvent.change(inputs[1], { target: { value: '99.95' } });
        fireEvent.click(screen.getByText('admin.usage.save'));

        await waitFor(() => expect(saveQuota).toHaveBeenCalledWith({
            companyId: 'company-1',
            monthlyTokenLimit: 250000,
            monthlyCostLimitUsd: 99.95,
            hardStop: true,
        }));
        expect(invalidateQueries).toHaveBeenCalledWith({
            queryKey: ['admin', 'ai-usage', 'quotas'],
        });
    });

    it('renders zero and empty states and disables quota changes without scope', () => {
        aiState.data = undefined;
        quotaState.data = [];
        render(<AdminAiUsage />);
        expect(screen.getAllByText('0').length).toBeGreaterThanOrEqual(2);
        expect(screen.getByText('$0.0000')).toBeTruthy();
        expect(screen.getByText('100.00%')).toBeTruthy();
        expect(screen.getAllByText('admin.dashboard.noAiUsage')).toHaveLength(2);
        expect(screen.getByText('admin.usage.save').closest('button')?.disabled).toBe(true);
    });

    it('reflects pending quota mutation state', () => {
        mutationState.isPending = true;
        render(<AdminAiUsage />);
        expect(screen.getByText('admin.usage.save').closest('button')?.disabled).toBe(true);
    });
});
