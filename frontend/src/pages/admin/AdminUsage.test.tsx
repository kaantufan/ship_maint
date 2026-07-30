import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryOptions {
    queryKey: unknown[];
    queryFn: () => Promise<unknown>;
}

interface MutationOptions {
    mutationFn: (value: string) => Promise<unknown>;
    onSuccess?: () => void;
}

const {
    overview,
    thresholdsApi,
    alertsApi,
    createThresholdApi,
    acknowledgeAlert,
    notifyAlert,
    invalidateQueries,
    queryState,
    mutationState,
} = vi.hoisted(() => ({
    overview: vi.fn(),
    thresholdsApi: vi.fn(),
    alertsApi: vi.fn(),
    createThresholdApi: vi.fn(),
    acknowledgeAlert: vi.fn(),
    notifyAlert: vi.fn(),
    invalidateQueries: vi.fn(),
    queryState: {
        usage: { data: undefined as unknown, isError: false },
        thresholds: { data: [] as unknown[] },
        alerts: { data: [] as unknown[] },
    },
    mutationState: {
        isPending: false,
    },
}));

vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries }),
    useQuery: (options: QueryOptions) => {
        void options.queryFn();
        if (options.queryKey.includes('thresholds')) return queryState.thresholds;
        if (options.queryKey.includes('alerts')) return queryState.alerts;
        return queryState.usage;
    },
    useMutation: (options: MutationOptions) => ({
        isPending: mutationState.isPending,
        mutate: (value?: string) => {
            void Promise.resolve(options.mutationFn(value ?? ''))
                .then(() => options.onSuccess?.());
        },
    }),
}));

vi.mock('../../services/adminApi', () => ({
    adminUsageAPI: {
        overview,
        thresholds: thresholdsApi,
        alerts: alertsApi,
        createThreshold: createThresholdApi,
        acknowledgeAlert,
        notifyAlert,
    },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../../components/admin/AdminScopeSelector', () => ({
    default: ({ companyId, onCompanyChange }: {
        companyId: string;
        onCompanyChange: (id: string) => void;
    }) => (
        <button type="button" onClick={() => onCompanyChange(companyId ? '' : 'company-1')}>
            scope:{companyId || 'all'}
        </button>
    ),
}));

import AdminUsage from './AdminUsage';

function populatedUsage() {
    return {
        totals: {
            requests: 1250,
            errorRate: 0.0312,
            avgLatencyMs: 12.7,
            p95LatencyMs: 44.2,
        },
        companies: [{
            company: { id: 'company-1', name: 'Oceanic' },
            requests: 1000,
            errors: 31,
            blocked: 4,
            avgLatencyMs: 15.6,
        }],
        users: [{
            user: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
            company: { id: 'company-1', name: 'Oceanic' },
            requests: 99,
        }, {
            user: undefined,
            company: { id: 'company-2', name: 'No User Co' },
            requests: 2,
        }],
    };
}

describe('AdminUsage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        queryState.usage = { data: populatedUsage(), isError: false };
        queryState.thresholds = {
            data: [{ id: 'threshold-1', name: 'API ceiling', metric: 'REQUEST_COUNT', limit: 500 }],
        };
        queryState.alerts = {
            data: [{
                id: 'alert-1',
                value: 1200,
                limit: 1000,
                message: 'Exceeded',
                threshold: { name: 'Request ceiling' },
                company: { name: 'Oceanic' },
            }],
        };
        mutationState.isPending = false;
        overview.mockResolvedValue({});
        thresholdsApi.mockResolvedValue([]);
        alertsApi.mockResolvedValue([]);
        createThresholdApi.mockResolvedValue({});
        acknowledgeAlert.mockResolvedValue({});
        notifyAlert.mockResolvedValue({});
    });

    it('loads global and company scopes and performs threshold and alert actions', async () => {
        render(<AdminUsage />);

        expect(screen.getByText('1250')).toBeTruthy();
        expect(screen.getByText('3.12%')).toBeTruthy();
        expect(screen.getByText('13 ms')).toBeTruthy();
        expect(screen.getByText('44 ms')).toBeTruthy();
        expect(screen.getAllByText('Oceanic').length).toBeGreaterThan(0);
        expect(screen.getByText('API ceiling')).toBeTruthy();

        expect(overview).toHaveBeenCalledWith({});
        expect(thresholdsApi).toHaveBeenCalledWith(undefined);
        expect(alertsApi).toHaveBeenCalledWith({ status: 'OPEN' });

        fireEvent.click(screen.getByText('scope:all'));
        await waitFor(() => {
            expect(overview).toHaveBeenCalledWith({ companyId: 'company-1' });
            expect(thresholdsApi).toHaveBeenCalledWith('company-1');
            expect(alertsApi).toHaveBeenCalledWith({ companyId: 'company-1', status: 'OPEN' });
        });

        fireEvent.change(screen.getByPlaceholderText('admin.usage.thresholdNamePlaceholder'), {
            target: { value: 'Route P95' },
        });
        const selects = screen.getAllByRole('combobox');
        fireEvent.change(selects[0], { target: { value: 'ROUTE' } });
        fireEvent.change(selects[1], { target: { value: 'P95_LATENCY_MS' } });
        fireEvent.change(selects[2], { target: { value: 'MINUTE' } });
        fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '250' } });
        fireEvent.click(screen.getByText('admin.usage.save'));

        await waitFor(() => expect(createThresholdApi).toHaveBeenCalledWith({
            companyId: 'company-1',
            name: 'Route P95',
            scope: 'ROUTE',
            metric: 'P95_LATENCY_MS',
            window: 'MINUTE',
            limit: 250,
        }));
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['admin', 'usage'] });

        fireEvent.click(screen.getByText('admin.usage.acknowledge'));
        fireEvent.click(screen.getByText('admin.usage.notify'));
        await waitFor(() => {
            expect(acknowledgeAlert).toHaveBeenCalledWith('alert-1');
            expect(notifyAlert).toHaveBeenCalledWith('alert-1', {
                title: 'admin.usage.notifyTitle',
                message: 'admin.usage.notifyMessage',
            });
        });
        expect(invalidateQueries).toHaveBeenCalledWith({
            queryKey: ['admin', 'usage', 'alerts'],
        });
    });

    it('renders the load error without exposing stale dashboard data', () => {
        queryState.usage = { data: undefined, isError: true };
        render(<AdminUsage />);

        expect(screen.getByRole('alert').textContent).toContain('admin.usage.loadFailed');
        expect(screen.queryByText('admin.usage.requests')).toBeNull();
    });

    it('renders empty states and disables creation without a company and name', () => {
        queryState.usage = {
            data: {
                totals: {
                    requests: 0,
                    errorRate: 0,
                    avgLatencyMs: 0,
                    p95LatencyMs: 0,
                },
                companies: [],
                users: [],
            },
            isError: false,
        };
        queryState.thresholds = { data: [] };
        queryState.alerts = { data: [] };
        render(<AdminUsage />);

        expect(screen.getAllByText('admin.usage.noData').length).toBeGreaterThanOrEqual(3);
        const thresholdSection = screen.getByText('admin.usage.thresholds').closest('section');
        const save = within(thresholdSection as HTMLElement).getByText('admin.usage.save')
            .closest('button');
        expect(save?.disabled).toBe(true);
        expect(screen.getAllByText('0').length).toBeGreaterThan(0);
    });

    it('reflects pending mutations in action controls', () => {
        mutationState.isPending = true;
        render(<AdminUsage />);

        expect(screen.getByText('admin.usage.save').closest('button')?.disabled).toBe(true);
        expect(screen.getByText('admin.usage.acknowledge').closest('button')?.disabled).toBe(true);
        expect(screen.getByText('admin.usage.notify').closest('button')?.disabled).toBe(true);
    });
});
