import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import FleetDashboard from './FleetDashboard';
import { useFacilityStore, type FacilityInfo } from '../store/facilityStore';

const api = vi.hoisted(() => ({
    getById: vi.fn(),
    getAll: vi.fn(),
    getOverview: vi.fn(),
    getHealthScores: vi.fn(),
    getAlerts: vi.fn(),
    getComparison: vi.fn(),
}));

vi.mock('../services/api', () => ({
    facilitiesAPI: {
        getById: api.getById,
        getAll: api.getAll,
    },
    fleetAPI: {
        getOverview: api.getOverview,
        getHealthScores: api.getHealthScores,
        getAlerts: api.getAlerts,
        getComparison: api.getComparison,
    },
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        facility: 'Plant',
        facilities: 'Plants',
        system: 'Production Line',
        systems: 'Production Lines',
        part: 'Machine',
        parts: 'Machines',
    }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string, values?: Record<string, string>) => {
            let text = fallback ?? key;
            Object.entries(values ?? {}).forEach(([name, value]) => {
                text = text.split(`{{${name}}}`).join(String(value));
            });
            return text;
        },
    }),
}));

const facilityA: FacilityInfo = {
    id: 'facility-a',
    name: 'Plant Alpha',
    sector: 'MANUFACTURING',
    isActive: true,
};

const facilityB: FacilityInfo = {
    id: 'facility-b',
    name: 'Plant Beta',
    sector: 'MANUFACTURING',
    isActive: true,
};

const alphaDetail = {
    id: facilityA.id,
    name: facilityA.name,
    systems: [{
        id: 'system-a',
        facilityId: facilityA.id,
        name: 'Alpha Line',
        parts: [{ id: 'part-a', systemId: 'system-a', name: 'Alpha Machine' }],
    }],
};

const betaDetail = {
    id: facilityB.id,
    name: facilityB.name,
    systems: [{
        id: 'system-b',
        facilityId: facilityB.id,
        name: 'Beta Line',
        parts: [{ id: 'part-b', systemId: 'system-b', name: 'Beta Machine' }],
    }],
};

const contaminatedPortfolioFixture = {
    data: [alphaDetail, betaDetail],
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

function renderPage() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <FleetDashboard />
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('FleetDashboard selected-facility asset hierarchy', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });

        api.getAll.mockResolvedValue(contaminatedPortfolioFixture);
        api.getOverview.mockResolvedValue({ data: contaminatedPortfolioFixture });
        api.getHealthScores.mockResolvedValue(contaminatedPortfolioFixture);
        api.getAlerts.mockResolvedValue(contaminatedPortfolioFixture);
        api.getComparison.mockResolvedValue(contaminatedPortfolioFixture);
    });

    it('renders only selected A systems and parts despite a contaminated A+B global fixture', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockResolvedValue({
            data: {
                ...alphaDetail,
                systems: [{
                    ...alphaDetail.systems[0],
                    parts: [
                        ...alphaDetail.systems[0].parts,
                        ...betaDetail.systems[0].parts,
                    ],
                }, ...betaDetail.systems],
            },
            portfolio: contaminatedPortfolioFixture,
        });

        renderPage();

        expect(await screen.findByText('Alpha Line')).toBeInTheDocument();
        expect(screen.getByText('Alpha Machine')).toBeInTheDocument();
        expect(screen.queryByText('Beta Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Beta Machine')).not.toBeInTheDocument();
        expect(screen.queryByText(facilityA.name)).not.toBeInTheDocument();
        expect(screen.queryByText(facilityB.name)).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
        expect(api.getById).toHaveBeenCalledTimes(1);
        expect(api.getById).toHaveBeenCalledWith(facilityA.id);
        expect(api.getAll).not.toHaveBeenCalled();
        expect(api.getOverview).not.toHaveBeenCalled();
        expect(api.getHealthScores).not.toHaveBeenCalled();
        expect(api.getAlerts).not.toHaveBeenCalled();
        expect(api.getComparison).not.toHaveBeenCalled();
    });

    it('requires a selected facility without making local or portfolio requests', () => {
        renderPage();

        expect(screen.getByText('Select a Plant to view its Production Lines and Machines.')).toBeInTheDocument();
        expect(api.getById).not.toHaveBeenCalled();
        expect(api.getAll).not.toHaveBeenCalled();
        expect(api.getOverview).not.toHaveBeenCalled();
        expect(api.getHealthScores).not.toHaveBeenCalled();
        expect(api.getAlerts).not.toHaveBeenCalled();
        expect(api.getComparison).not.toHaveBeenCalled();
    });

    it('removes A immediately on A -> B switch and never renders a late A response', async () => {
        const alphaRequest = deferred<{ data: typeof alphaDetail }>();
        const betaRequest = deferred<{ data: typeof betaDetail }>();
        api.getById.mockImplementation((facilityId: string) => (
            facilityId === facilityA.id ? alphaRequest.promise : betaRequest.promise
        ));
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        renderPage();

        await waitFor(() => expect(api.getById).toHaveBeenCalledWith(facilityA.id));

        act(() => {
            useFacilityStore.setState({ currentFacilityId: facilityB.id, currentFacility: facilityB });
        });

        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Alpha Machine')).not.toBeInTheDocument();
        await waitFor(() => expect(api.getById).toHaveBeenCalledWith(facilityB.id));

        await act(async () => {
            alphaRequest.resolve({ data: alphaDetail });
            await Promise.resolve();
        });

        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Alpha Machine')).not.toBeInTheDocument();

        await act(async () => {
            betaRequest.resolve({ data: betaDetail });
        });

        expect(await screen.findByText('Beta Line')).toBeInTheDocument();
        expect(screen.getByText('Beta Machine')).toBeInTheDocument();
        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
    });

    it('rejects a facility detail response whose id does not match the captured selection', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockResolvedValue({ data: betaDetail });

        renderPage();

        expect(await screen.findByText('The selected Plant data could not be verified.')).toBeInTheDocument();
        expect(screen.queryByText('Beta Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Beta Machine')).not.toBeInTheDocument();
    });

    it('shows a localized loading state for the captured facility request', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockReturnValue(new Promise(() => undefined));

        renderPage();

        expect(await screen.findByRole('status')).toHaveTextContent('Loading Production Lines and Machines...');
        expect(api.getById).toHaveBeenCalledWith(facilityA.id);
    });

    it('shows a localized selected-facility empty state', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockResolvedValue({ data: { ...alphaDetail, systems: [] } });

        renderPage();

        expect(await screen.findByText('No Production Lines or Machines have been added to the selected Plant.')).toBeInTheDocument();
    });

    it('shows a localized selected-facility error state without leaking stale assets', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockRejectedValue(new Error('network unavailable'));

        renderPage();

        expect(await screen.findByText('The selected Plant assets could not be loaded.')).toBeInTheDocument();
        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Beta Line')).not.toBeInTheDocument();
    });
});
