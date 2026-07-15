import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import MaterialRequests from './MaterialRequests';

const { facilitiesAPI, inventoryAPI, materialRequestsAPI, procurementInboxAPI, authState, facilityState, networkState } = vi.hoisted(() => ({
    facilitiesAPI: { getAll: vi.fn() },
    inventoryAPI: { getAll: vi.fn() },
    materialRequestsAPI: { list: vi.fn(), create: vi.fn() },
    procurementInboxAPI: { list: vi.fn() },
    authState: { user: { id: 'tech-1', role: 'TECHNICIAN', name: 'Tech', companyId: 'company-1' } },
    facilityState: { currentFacility: { id: 'facility-1', name: 'Dock', sector: 'MARITIME' }, currentFacilityId: 'facility-1' },
    networkState: { isOnline: true },
}));

vi.mock('../services/api', () => ({ facilitiesAPI, inventoryAPI, materialRequestsAPI, procurementInboxAPI, createProcurementIdempotencyKey: () => 'key-1' }));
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
vi.mock('../store/facilityStore', () => ({ useFacilityStore: (selector: (state: typeof facilityState) => unknown) => selector(facilityState) }));
vi.mock('../store/networkStore', () => ({ useNetworkStore: (selector: (state: typeof networkState) => unknown) => selector(networkState) }));
vi.mock('../hooks/useCapabilities', () => ({ useCapabilities: () => ({ can: (key: string) => key === 'material-requests.create' }) }));

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={client}><MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><MaterialRequests /></MemoryRouter></QueryClientProvider>);
}

describe('MaterialRequests', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        facilitiesAPI.getAll.mockResolvedValue({ data: [facilityState.currentFacility] });
        inventoryAPI.getAll.mockResolvedValue({ data: [] });
        materialRequestsAPI.list.mockResolvedValue({ data: [{ id: 'request-1', facilityId: 'facility-1', facility: { id: 'facility-1', name: 'Dock' }, requestedBy: { id: 'tech-1', name: 'Tech' }, status: 'PENDING_APPROVAL', reason: 'Need filters', version: 1, items: [] }] });
        procurementInboxAPI.list.mockResolvedValue({ data: { view: 'pending-approvals', items: [] } });
    });

    it('shows a request link and does not expose supplier or cost fields', async () => {
        renderPage();
        expect(await screen.findByText('Need filters')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /open request/i })).toHaveAttribute('href', '/material-requests/request-1');
        expect(screen.queryByText(/supplier|unit price|total/i)).not.toBeInTheDocument();
    });
});
