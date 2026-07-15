import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import MaterialRequestDetail from './MaterialRequestDetail';

const { materialRequestsAPI, authState, networkState } = vi.hoisted(() => ({
    materialRequestsAPI: { get: vi.fn(), approve: vi.fn(), submit: vi.fn(), reject: vi.fn(), convertToPurchaseOrder: vi.fn() },
    authState: { user: { id: 'requester-1', role: 'MANAGER', name: 'Manager', companyId: 'company-1' } },
    networkState: { isOnline: true },
}));

vi.mock('../services/api', () => ({ materialRequestsAPI, createProcurementIdempotencyKey: () => 'key-1' }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallbackOrOptions?: unknown) => {
            if (typeof fallbackOrOptions === 'string') return fallbackOrOptions;
            const labels: Record<string, string> = {
                'procurement.openRequest': 'Open request',
                'procurement.noActionsAvailable': 'No actions are available',
            };
            return labels[key] ?? key;
        },
    }),
}));
vi.mock('../store/authStore', () => ({ useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState) }));
vi.mock('../store/networkStore', () => ({ useNetworkStore: (selector: (state: typeof networkState) => unknown) => selector(networkState) }));
vi.mock('../hooks/useCapabilities', () => ({ useCapabilities: () => ({ can: () => true }) }));

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={client}><MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={['/material-requests/request-1']}><Routes><Route path="/material-requests/:id" element={<MaterialRequestDetail />} /></Routes></MemoryRouter></QueryClientProvider>);
}

describe('MaterialRequestDetail', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        materialRequestsAPI.get.mockResolvedValue({ data: {
            id: 'request-1', facilityId: 'facility-1', facility: { id: 'facility-1', name: 'Dock' }, requestedBy: { id: 'requester-1', name: 'Manager' }, approvedBy: null,
            status: 'PENDING_APPROVAL', reason: 'Need a filter', version: 3, items: [{ id: 'line-1', inventoryItemId: 'item-1', quantity: '2', itemNameSnapshot: 'Filter', unitSnapshot: 'pcs' }],
        } });
    });

    it('does not offer self-approval even when the actor has approval capability', async () => {
        renderPage();
        expect(await screen.findByText('Need a filter')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /approve request/i })).not.toBeInTheDocument();
        expect(screen.getByText(/no actions are available/i)).toBeInTheDocument();
    });
});
