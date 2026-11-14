import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockUsageAPI } = vi.hoisted(() => ({
    mockUsageAPI: {
        overview: vi.fn(), thresholds: vi.fn(), alerts: vi.fn(),
        createThreshold: vi.fn(), acknowledgeAlert: vi.fn(), notifyAlert: vi.fn(),
    },
}));

vi.mock('../../services/adminApi', () => ({ adminUsageAPI: mockUsageAPI }));
vi.mock('../../store/adminStore', () => ({ useAdminCan: () => false }));
vi.mock('../../components/admin/AdminScopeSelector', () => ({ default: () => null }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import AdminUsage from './AdminUsage';

describe('AdminUsage company table', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockUsageAPI.overview.mockResolvedValue({
            totals: { requests: 120, errorRate: 0.05, avgLatencyMs: 42.4, p95LatencyMs: 180 },
            companies: [{ company: { id: 'c-1', name: 'Acme Marine' }, requests: 120, errors: 6, blocked: 2, avgLatencyMs: 42.4 }],
            users: [],
        });
        mockUsageAPI.thresholds.mockResolvedValue([]);
        mockUsageAPI.alerts.mockResolvedValue([]);
    });

    it('renders per-company usage under column-scoped headers', async () => {
        render(
            <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
                <AdminUsage />
            </QueryClientProvider>,
        );

        const row = (await screen.findByText('Acme Marine')).closest('tr') as HTMLElement;
        expect(within(row).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Acme Marine', '120', '6', '2', '42 ms']);

        const table = row.closest('table') as HTMLElement;
        const headers = within(table).getAllByRole('columnheader');
        expect(headers.map((header) => header.textContent)).toEqual([
            'admin.activity.company', 'admin.usage.requests', 'admin.usage.errors', 'admin.usage.blocked', 'admin.usage.avgLatency',
        ]);
        for (const header of headers) expect(header).toHaveAttribute('scope', 'col');
    });
});
