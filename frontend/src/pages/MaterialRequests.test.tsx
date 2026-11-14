import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import MaterialRequests from './MaterialRequests';

const { facilitiesAPI, inventoryAPI, materialRequestsAPI, procurementInboxAPI, authState, facilityState, networkState, capabilityState, toastMock } = vi.hoisted(() => ({
    facilitiesAPI: { getAll: vi.fn() },
    inventoryAPI: { getAll: vi.fn() },
    materialRequestsAPI: { list: vi.fn(), create: vi.fn() },
    procurementInboxAPI: { list: vi.fn() },
    authState: { user: { id: 'tech-1', role: 'TECHNICIAN', name: 'Tech', companyId: 'company-1' } },
    facilityState: { currentFacility: { id: 'facility-1', name: 'Dock', sector: 'MARITIME' } as { id: string; name: string; sector: string } | null, currentFacilityId: 'facility-1' },
    networkState: { isOnline: true },
    capabilityState: { canCreate: true, canApprove: false },
    toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ facilitiesAPI, inventoryAPI, materialRequestsAPI, procurementInboxAPI, createProcurementIdempotencyKey: () => 'key-1' }));
vi.mock('react-hot-toast', () => ({ default: toastMock }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallbackOrOptions?: unknown) => {
            if (typeof fallbackOrOptions === 'string') return fallbackOrOptions;
            const labels: Record<string, string> = {
                'purchaseOrders.materialRequests': 'Material Requests',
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
vi.mock('../hooks/useCapabilities', () => ({ useCapabilities: () => ({ can: (key: string) => key === 'material-requests.create' ? capabilityState.canCreate : capabilityState.canApprove }) }));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ materialRequests: 'Material Requests' }),
}));

function renderPage(path = '/material-requests') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><MaterialRequests /></MemoryRouter></QueryClientProvider>);
}

describe('MaterialRequests', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        capabilityState.canCreate = true;
        capabilityState.canApprove = false;
        networkState.isOnline = true;
        facilityState.currentFacility = { id: 'facility-1', name: 'Dock', sector: 'MARITIME' };
        facilitiesAPI.getAll.mockResolvedValue({ data: [facilityState.currentFacility] });
        inventoryAPI.getAll.mockResolvedValue({ data: [] });
        materialRequestsAPI.list.mockResolvedValue({ data: [{ id: 'request-1', facilityId: 'facility-1', facility: { id: 'facility-1', name: 'Dock' }, requestedBy: { id: 'tech-1', name: 'Tech' }, status: 'PENDING_APPROVAL', reason: 'Need filters', version: 1, items: [] }] });
        procurementInboxAPI.list.mockResolvedValue({ data: { view: 'pending-approvals', items: [] } });
    });

    it('shows a request link and does not expose supplier or cost fields', async () => {
        renderPage();
        expect(await screen.findByText('Need filters')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1, name: 'Material Requests' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /open request/i })).toHaveAttribute('href', '/material-requests/request-1');
        expect(screen.queryByText(/supplier|unit price|total/i)).not.toBeInTheDocument();
    });

    it('switches to the manager approval inbox and filters out unrelated records', async () => {
        capabilityState.canApprove = true;
        procurementInboxAPI.list.mockResolvedValue({ data: { view: 'pending-approvals', items: [
            { id: 'request-2', kind: 'material-request', facilityId: 'facility-1', facility: { name: 'Dock' }, requestedBy: { name: 'Tech' }, status: 'PENDING_APPROVAL', reason: 'Urgent gasket', itemCount: 2 },
            { id: 'po-1', kind: 'purchase-order', status: 'PENDING_APPROVAL', reason: 'Do not leak PO' },
        ] } });
        renderPage();

        fireEvent.click(await screen.findByRole('tab', { name: 'Pending approvals' }));
        expect(await screen.findByText('Urgent gasket')).toBeInTheDocument();
        expect(screen.queryByText('Do not leak PO')).not.toBeInTheDocument();
        expect(procurementInboxAPI.list).toHaveBeenCalledWith({ view: 'pending-approvals', facilityId: 'facility-1' });
    });

    it('returns an approver from the approval inbox to their own requests', async () => {
        capabilityState.canApprove = true;
        renderPage();

        fireEvent.click(await screen.findByRole('tab', { name: 'Pending approvals' }));
        await waitFor(() => expect(screen.getByRole('tab', { name: 'Pending approvals' })).toHaveAttribute('aria-selected', 'true'));
        fireEvent.click(screen.getByRole('tab', { name: 'My requests' }));

        await waitFor(() => expect(screen.getByRole('tab', { name: 'My requests' })).toHaveAttribute('aria-selected', 'true'));
        expect(screen.getByRole('tab', { name: 'Pending approvals' })).toHaveAttribute('aria-selected', 'false');
        expect(await screen.findByText('Need filters')).toBeInTheDocument();
    });

    it('shows own requests when a non-approver follows a pending-approvals link', async () => {
        renderPage('/material-requests?view=pending-approvals');

        expect(await screen.findByText('Need filters')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'My requests' })).toHaveAttribute('aria-selected', 'true');
        expect(procurementInboxAPI.list).not.toHaveBeenCalled();
    });

    it('validates quantities, merges duplicate draft lines, and submits the request', async () => {
        inventoryAPI.getAll.mockResolvedValue({ data: { items: [{ id: 'item-1', name: 'Filter', unit: 'pcs', currentStock: '10' }] } });
        materialRequestsAPI.create.mockResolvedValue({ data: { id: 'request-new' } });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'New material request' }));
        fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Routine service' } });
        await screen.findByRole('option', { name: /Filter \(10 pcs\)/ });
        fireEvent.change(screen.getByLabelText('Inventory item'), { target: { value: 'item-1' } });
        fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '0' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        expect(toastMock.error).toHaveBeenCalledWith('Enter a valid quantity.');

        fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '1.5' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        fireEvent.change(screen.getByLabelText('Inventory item'), { target: { value: 'item-1' } });
        fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '0.5' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        expect(screen.getByRole('list', { name: 'Requested items' })).toHaveTextContent('2 pcs');

        fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
        await waitFor(() => expect(materialRequestsAPI.create).toHaveBeenCalledWith({
            facilityId: 'facility-1', reason: 'Routine service', items: [{ inventoryItemId: 'item-1', quantity: '2' }], idempotencyKey: 'key-1',
        }));
    });

    it('shows an online-only warning and disables create actions while offline', async () => {
        networkState.isOnline = false;
        renderPage();
        expect(screen.getByRole('status')).toHaveTextContent('An internet connection is required');
        expect(await screen.findByRole('button', { name: 'New material request' })).toBeDisabled();
    });

    it('fails closed when no facility is selected', async () => {
        facilityState.currentFacility = null;
        facilitiesAPI.getAll.mockResolvedValue({ data: [] });
        renderPage();
        expect(await screen.findByText('Select a facility to continue.')).toBeInTheDocument();
        expect(materialRequestsAPI.list).not.toHaveBeenCalled();
    });
});
