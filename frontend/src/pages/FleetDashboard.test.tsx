import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import FleetDashboard from './FleetDashboard';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, type User } from '../store/authStore';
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

const companyAId = 'company-a';
const companyBId = 'company-b';

const authenticatedUser: User = {
    id: 'user-a',
    email: 'admin@company-a.example',
    name: 'Admin A',
    role: 'ADMIN',
    companyId: companyAId,
    companyName: 'Company A',
};

const alphaDetail = {
    id: facilityA.id,
    companyId: companyAId,
    name: facilityA.name,
    systems: [{
        id: 'system-a',
        companyId: companyAId,
        facilityId: facilityA.id,
        name: 'Alpha Line',
        parts: [{
            id: 'part-a',
            companyId: companyAId,
            systemId: 'system-a',
            name: 'Alpha Machine',
        }],
    }],
};

const betaDetail = {
    id: facilityB.id,
    companyId: companyAId,
    name: facilityB.name,
    systems: [{
        id: 'system-b',
        companyId: companyAId,
        facilityId: facilityB.id,
        name: 'Beta Line',
        parts: [{
            id: 'part-b',
            companyId: companyAId,
            systemId: 'system-b',
            name: 'Beta Machine',
        }],
    }],
};

const contaminatedPortfolioFixture = {
    data: [alphaDetail, betaDetail],
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, reject, resolve };
}

function createQueryClient(staleTime = 0) {
    return new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime } },
    });
}

function renderPage(client = createQueryClient()) {
    const view = render(
        <QueryClientProvider client={client}>
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <FleetDashboard />
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return { client, view };
}

function FacilityDetailCacheConsumer({ facilityId }: { facilityId: string }) {
    const { data } = useQuery({
        queryKey: queryKeys.facilities.detail(facilityId),
        queryFn: () => api.getById(facilityId),
        staleTime: Infinity,
    });
    return <output>{data?.data?.name ?? 'Missing canonical facility envelope'}</output>;
}

describe('FleetDashboard selected-facility asset hierarchy', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useAuthStore.setState({ user: authenticatedUser, isAuthenticated: true });
        useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });

        api.getAll.mockResolvedValue(contaminatedPortfolioFixture);
        api.getOverview.mockResolvedValue({ data: contaminatedPortfolioFixture });
        api.getHealthScores.mockResolvedValue(contaminatedPortfolioFixture);
        api.getAlerts.mockResolvedValue(contaminatedPortfolioFixture);
        api.getComparison.mockResolvedValue(contaminatedPortfolioFixture);
    });

    it('uses the selected-sector systems identity for the page heading', async () => {
        useFacilityStore.setState({
            currentFacilityId: facilityA.id,
            currentFacility: facilityA,
        });
        api.getById.mockResolvedValue({ success: true, data: alphaDetail });
        renderPage();

        expect(await screen.findByRole('heading', { level: 1, name: 'Production Lines' }))
            .toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 1, name: 'Fleet' }))
            .not.toBeInTheDocument();
    });

    it('fails closed instead of partially rendering a contaminated selected-facility payload', async () => {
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

        expect(await screen.findByText('The selected Plant data could not be verified.')).toBeInTheDocument();
        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Alpha Machine')).not.toBeInTheDocument();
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

    it('consumes a fresh canonical detail envelope without rewriting the shared FacilityDetail cache shape', async () => {
        const client = createQueryClient(Infinity);
        const canonicalEnvelope = {
            success: true,
            data: {
                ...alphaDetail,
                systems: [...alphaDetail.systems],
            },
            requestId: 'request-a',
        };
        client.setQueryData(queryKeys.facilities.detail(facilityA.id), canonicalEnvelope);
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });

        const { view } = renderPage(client);

        expect(await screen.findByText('Alpha Line')).toBeInTheDocument();
        expect(screen.getByText('Alpha Machine')).toBeInTheDocument();
        expect(screen.queryByText('Beta Line')).not.toBeInTheDocument();
        expect(api.getById).not.toHaveBeenCalled();
        expect(client.getQueryData(queryKeys.facilities.detail(facilityA.id))).toBe(canonicalEnvelope);

        view.unmount();
        render(
            <QueryClientProvider client={client}>
                <FacilityDetailCacheConsumer facilityId={facilityA.id} />
            </QueryClientProvider>,
        );

        expect(await screen.findByText(facilityA.name)).toBeInTheDocument();
        expect(api.getById).not.toHaveBeenCalled();
    });

    it('applies selected-id validation to a fresh canonical envelope produced by another observer', async () => {
        const client = createQueryClient(Infinity);
        const mismatchedEnvelope = { success: true, data: betaDetail };
        client.setQueryData(queryKeys.facilities.detail(facilityA.id), mismatchedEnvelope);
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });

        renderPage(client);

        expect(await screen.findByText('The selected Plant data could not be verified.')).toBeInTheDocument();
        expect(screen.queryByText('Beta Line')).not.toBeInTheDocument();
        expect(api.getById).not.toHaveBeenCalled();
        expect(client.getQueryData(queryKeys.facilities.detail(facilityA.id))).toBe(mismatchedEnvelope);
    });

    it('fails closed when the root facility belongs to another authenticated tenant', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockResolvedValue({
            data: {
                ...alphaDetail,
                companyId: companyBId,
                systems: alphaDetail.systems.map((system) => ({
                    ...system,
                    companyId: companyBId,
                    parts: system.parts.map((part) => ({ ...part, companyId: companyBId })),
                })),
            },
        });

        renderPage();

        expect(await screen.findByText('The selected Plant data could not be verified.')).toBeInTheDocument();
        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Alpha Machine')).not.toBeInTheDocument();
    });

    it('fails closed when required tenant and relation scope ids are omitted', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockResolvedValue({
            data: {
                id: facilityA.id,
                companyId: companyAId,
                systems: [{
                    id: 'system-without-facility-id',
                    name: 'Legacy Alpha Line',
                    parts: [
                        { id: 'part-without-system-id', name: 'Legacy Alpha Machine' },
                        { id: 'wrong-part', systemId: 'system-b', name: 'Wrong Beta Machine' },
                    ],
                }, betaDetail.systems[0]],
            },
        });

        renderPage();

        expect(await screen.findByText('The selected Plant data could not be verified.')).toBeInTheDocument();
        expect(screen.queryByText('Legacy Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Legacy Alpha Machine')).not.toBeInTheDocument();
        expect(screen.queryByText('Wrong Beta Machine')).not.toBeInTheDocument();
        expect(screen.queryByText('Beta Line')).not.toBeInTheDocument();
    });

    it('fails closed when a system belongs to another company', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockResolvedValue({
            data: {
                ...alphaDetail,
                systems: [{ ...alphaDetail.systems[0], companyId: companyBId }],
            },
        });

        renderPage();

        expect(await screen.findByText('The selected Plant data could not be verified.')).toBeInTheDocument();
        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Alpha Machine')).not.toBeInTheDocument();
    });

    it('fails closed when a part belongs to another company or system', async () => {
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        api.getById.mockResolvedValue({
            data: {
                ...alphaDetail,
                systems: [{
                    ...alphaDetail.systems[0],
                    parts: [{
                        ...alphaDetail.systems[0].parts[0],
                        companyId: companyBId,
                        systemId: betaDetail.systems[0].id,
                    }],
                }],
            },
        });

        renderPage();

        expect(await screen.findByText('The selected Plant data could not be verified.')).toBeInTheDocument();
        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Alpha Machine')).not.toBeInTheDocument();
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

    it('removes rendered A immediately during B loading and keeps it absent after B fails', async () => {
        const client = createQueryClient(Infinity);
        const betaRequest = deferred<{ data: typeof betaDetail }>();
        api.getById.mockImplementation((facilityId: string) => (
            facilityId === facilityA.id
                ? Promise.resolve({ data: alphaDetail })
                : betaRequest.promise
        ));
        useFacilityStore.setState({ currentFacilityId: facilityA.id, currentFacility: facilityA });
        renderPage(client);

        expect(await screen.findByText('Alpha Line')).toBeInTheDocument();

        act(() => {
            useFacilityStore.setState({ currentFacilityId: facilityB.id, currentFacility: facilityB });
        });

        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Alpha Machine')).not.toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Loading Production Lines and Machines...');
        await waitFor(() => expect(api.getById).toHaveBeenCalledWith(facilityB.id));

        act(() => {
            client.setQueryData(queryKeys.facilities.detail(facilityA.id), {
                data: {
                    ...alphaDetail,
                    systems: [{ ...alphaDetail.systems[0], name: 'Late Alpha Line' }],
                },
            });
        });
        expect(screen.queryByText('Late Alpha Line')).not.toBeInTheDocument();

        await act(async () => {
            betaRequest.reject(new Error('beta unavailable'));
        });

        expect(await screen.findByText('The selected Plant assets could not be loaded.')).toBeInTheDocument();
        expect(screen.queryByText('Alpha Line')).not.toBeInTheDocument();
        expect(screen.queryByText('Late Alpha Line')).not.toBeInTheDocument();
    });

    it('never renders a late A network response after switching to B', async () => {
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
