import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi, canManage } = vi.hoisted(() => ({
    mockApi: { overview: vi.fn(), quotas: vi.fn(), saveQuota: vi.fn(), allowance: vi.fn(), saveAllowance: vi.fn() },
    canManage: { value: true },
}));

vi.mock('../../services/adminApi', () => ({ adminAiUsageAPI: mockApi }));
vi.mock('../../store/adminStore', () => ({ useAdminCan: () => canManage.value }));
vi.mock('../../components/admin/AdminScopeSelector', () => ({
    default: ({ onCompanyChange }: { onCompanyChange: (id: string) => void }) => (
        <button type="button" onClick={() => onCompanyChange('company-1')}>pick-company</button>
    ),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options && 'value' in options ? `${key}:${options.value}` : options && 'used' in options ? `${key}:${options.used}/${options.allowance}` : key) }),
}));

import AdminAiUsage from './AdminAiUsage';

const allowance = { plan: 'free', planPool: 30, poolOverride: null, companyCap: null, allowance: 30, usedThisMonth: 7 };

function renderPage() {
    return render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <AdminAiUsage />
        </QueryClientProvider>,
    );
}

describe('AdminAiUsage company allowance', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        canManage.value = true;
        mockApi.overview.mockResolvedValue({ totals: { calls: 0, tokens: 0, costUsd: 0, successRate: 1 }, companies: [], users: [], models: [] });
        mockApi.quotas.mockResolvedValue([]);
        mockApi.allowance.mockResolvedValue(allowance);
        mockApi.saveAllowance.mockResolvedValue({ aiAssistsMonthlyPool: null, aiAssistsCompanyCap: null });
    });

    it('asks for a company first and does not query the allowance without one', () => {
        renderPage();
        expect(screen.getByText('admin.aiAllowance.selectCompany')).toBeInTheDocument();
        expect(mockApi.allowance).not.toHaveBeenCalled();
    });

    it('shows plan, plan pool, effective allowance, used / allowance with a progress bar and the plan default as placeholder', async () => {
        renderPage();
        await userEvent.click(screen.getByText('pick-company'));

        expect(await screen.findByText('free')).toBeInTheDocument();
        expect(mockApi.allowance).toHaveBeenCalledWith('company-1');
        expect(screen.getByText(/admin\.aiAllowance\.planPool/)).toBeInTheDocument();
        expect(screen.getByText(/admin\.aiAllowance\.effective/)).toBeInTheDocument();
        expect(screen.getAllByText('30')).toHaveLength(2);
        const bar = screen.getByRole('progressbar');
        expect(bar).toHaveAttribute('aria-valuenow', '23');
        expect(screen.getAllByText('admin.aiAllowance.used:7/30').length).toBeGreaterThan(0);
        expect(screen.getByLabelText('admin.aiAllowance.monthlyPool')).toHaveAttribute('placeholder', 'admin.aiAllowance.planDefault:30');
        expect(screen.getByLabelText('admin.aiAllowance.cap')).toHaveValue(null);
    });

    it('saves both fields as integers, sending null for an empty field', async () => {
        renderPage();
        await userEvent.click(screen.getByText('pick-company'));
        await screen.findByText('free');

        await userEvent.type(screen.getByLabelText('admin.aiAllowance.monthlyPool'), '25');
        await userEvent.click(screen.getByRole('button', { name: 'admin.aiAllowance.save' }));

        await waitFor(() => expect(mockApi.saveAllowance).toHaveBeenCalledWith({ companyId: 'company-1', aiAssistsMonthlyPool: 25, aiAssistsCompanyCap: null }));

        await userEvent.type(screen.getByLabelText('admin.aiAllowance.cap'), '100');
        await userEvent.click(screen.getByRole('button', { name: 'admin.aiAllowance.save' }));
        await waitFor(() => expect(mockApi.saveAllowance).toHaveBeenLastCalledWith({ companyId: 'company-1', aiAssistsMonthlyPool: 25, aiAssistsCompanyCap: 100 }));
    });

    it('blocks save for fractional or negative values', async () => {
        renderPage();
        await userEvent.click(screen.getByText('pick-company'));
        await screen.findByText('free');

        fireEvent.change(screen.getByLabelText('admin.aiAllowance.monthlyPool'), { target: { value: '1.5' } });
        expect(screen.getByRole('button', { name: 'admin.aiAllowance.save' })).toBeDisabled();
        fireEvent.change(screen.getByLabelText('admin.aiAllowance.monthlyPool'), { target: { value: '-3' } });
        expect(screen.getByRole('button', { name: 'admin.aiAllowance.save' })).toBeDisabled();
        fireEvent.change(screen.getByLabelText('admin.aiAllowance.monthlyPool'), { target: { value: '0' } });
        expect(screen.getByRole('button', { name: 'admin.aiAllowance.save' })).toBeEnabled();
    });

    it('reset to default clears both overrides and is only offered when overrides exist', async () => {
        mockApi.allowance.mockResolvedValue({ ...allowance, poolOverride: 25, companyCap: 60, allowance: 60 });
        renderPage();
        await userEvent.click(screen.getByText('pick-company'));

        expect(await screen.findByLabelText('admin.aiAllowance.monthlyPool')).toHaveValue(25);
        await userEvent.click(screen.getByRole('button', { name: 'admin.aiAllowance.reset' }));
        await waitFor(() => expect(mockApi.saveAllowance).toHaveBeenCalledWith({ companyId: 'company-1', aiAssistsMonthlyPool: null, aiAssistsCompanyCap: null }));
    });

    it('is read-only without aiQuota.manage: values visible, inputs disabled, no save or reset', async () => {
        canManage.value = false;
        mockApi.allowance.mockResolvedValue({ ...allowance, poolOverride: 25 });
        renderPage();
        await userEvent.click(screen.getByText('pick-company'));

        const perUser = await screen.findByLabelText('admin.aiAllowance.monthlyPool');
        expect(perUser).toHaveValue(25);
        expect(perUser).toBeDisabled();
        expect(screen.getByLabelText('admin.aiAllowance.cap')).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'admin.aiAllowance.save' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'admin.aiAllowance.reset' })).not.toBeInTheDocument();
    });
});
