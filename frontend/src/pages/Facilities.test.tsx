import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Facilities, { mostUsedSector } from './Facilities';
import { useFacilityStore } from '../store/facilityStore';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

const api = vi.hoisted(() => ({
    getAll: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    getSectors: vi.fn(),
}));
const toastError = vi.hoisted(() => vi.fn());

vi.mock('../services/api', () => ({ facilitiesAPI: api }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: toastError } }));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        facility: 'Facility', facilities: 'Facilities', system: 'System', systems: 'Systems', part: 'Part', parts: 'Parts',
    }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string, values?: Record<string, string>) => {
            let text = fallback ?? key;
            Object.entries(values ?? {}).forEach(([name, value]) => {
                text = text.replace(`{{${name}}}`, String(value));
            });
            return text;
        },
    }),
}));
vi.mock('../components/HintButton', () => ({ default: () => null }));
vi.mock('../components/SectorBadge', () => ({ default: ({ sector }: { sector: string }) => <span>{sector}</span> }));
vi.mock('../components/CountrySelect', () => ({ default: () => <div data-testid="country-select" /> }));
vi.mock('../components/ConfirmDialog', () => ({ default: () => null }));
vi.mock('../components/Modal', () => ({
    default: ({ isOpen, onClose, title, children }: { isOpen: boolean; onClose: () => void; title: string; children: React.ReactNode }) => isOpen ? (
        <section role="dialog" aria-label={title}>
            <button type="button" onClick={onClose}>Close test modal</button>
            {children}
        </section>
    ) : null,
}));

const makeUser = (role: UserRole): User => ({
    id: `user-${role}`,
    email: `${role.toLowerCase()}@neryth.test`,
    name: role,
    role,
    companyId: 'company-1',
    companyName: 'Neryth',
});

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderPage(user: User, path = '/facilities') {
    useAuthStore.setState({ user, isAuthenticated: true });
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="/facilities" element={<><Facilities /><LocationProbe /></>} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('Facilities create deep-link and RBAC contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.getAll.mockResolvedValue({ data: [] });
        api.getSectors.mockResolvedValue({ data: [{ code: 'DEFAULT' }, { code: 'MARITIME' }, { code: 'ENERGY' }] });
        useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
    });

    it('opens ?create=true for an admin and removes only create when closed', async () => {
        renderPage(makeUser('ADMIN'), '/facilities?create=true&view=cards');

        expect(await screen.findByRole('dialog', { name: 'New Facility' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Close test modal' }));

        await waitFor(() => {
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(screen.getByTestId('location')).toHaveTextContent('/facilities?view=cards');
        });
    });

    it('keeps create controls and a direct create modal hidden from non-admin roles', async () => {
        renderPage(makeUser('VIEWER'), '/facilities?create=true');

        await screen.findByText('No facility added yet');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'New Facility' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Add First Facility' })).not.toBeInTheDocument();
    });

    it('opens the empty-state create action for an admin', async () => {
        renderPage(makeUser('ADMIN'));

        fireEvent.click(await screen.findByRole('button', { name: 'Add First Facility' }));
        expect(screen.getByRole('dialog', { name: 'New Facility' })).toBeInTheDocument();
    });

    it('keeps facility card headings directly below the page heading', async () => {
        api.getAll.mockResolvedValue({
            data: [{
                id: 'facility-a',
                name: 'Audit Agriculture',
                sector: 'AGRICULTURE',
                categoryId: 'other',
                _count: { systems: 0, parts: 0 },
            }],
        });

        renderPage(makeUser('ADMIN'));

        const heading = await screen.findByRole('heading', { level: 2, name: 'Audit Agriculture' });
        await waitFor(() => expect(heading).toBeVisible());
        expect(screen.queryByRole('heading', { level: 3, name: 'Audit Agriculture' })).not.toBeInTheDocument();
    });

    it('totals the parts of every system on the facility card', async () => {
        api.getAll.mockResolvedValue({
            data: [{
                id: 'facility-b',
                name: 'Parts Facility',
                sector: 'MARITIME',
                categoryId: 'other',
                systems: [{ id: 's1', name: 'A', _count: { parts: 3 } }, { id: 's2', name: 'B', _count: { parts: 4 } }],
                _count: { systems: 2 },
            }],
        });

        renderPage(makeUser('ADMIN'));

        expect(await screen.findByText('7')).toBeInTheDocument();
    });
});

describe('Facilities sector (audit item 1)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.getSectors.mockResolvedValue({ data: [{ code: 'DEFAULT' }, { code: 'MARITIME' }, { code: 'ENERGY' }] });
        api.create.mockResolvedValue({ data: {} });
        api.update.mockResolvedValue({ data: {} });
    });

    it('picks the sector most of the fleet uses and ignores DEFAULT', () => {
        expect(mostUsedSector([])).toBe('');
        expect(mostUsedSector([{ sector: 'DEFAULT' }, { sector: 'DEFAULT' }, { sector: 'ENERGY' }])).toBe('ENERGY');
        expect(mostUsedSector([{ sector: 'MARITIME' }, { sector: 'ENERGY' }, { sector: 'MARITIME' }, { sector: null }])).toBe('MARITIME');
    });

    it('creates a new facility with the fleet sector instead of dropping it', async () => {
        api.getAll.mockResolvedValue({ data: [{ id: 'f1', name: 'Ship One', sector: 'MARITIME', _count: { systems: 0 } }] });
        renderPage(makeUser('ADMIN'));

        fireEvent.click(await screen.findByRole('button', { name: 'New Facility' }));
        fireEvent.change(screen.getByPlaceholderText('E.g.: Ocean Voyager'), { target: { value: 'Ship Two' } });
        await screen.findByRole('button', { name: /Maritime/ });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));

        await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
        const payload = api.create.mock.calls[0][0];
        expect(payload).toMatchObject({ name: 'Ship Two', sector: 'MARITIME' });
        expect(payload).not.toHaveProperty('categoryId');
    });

    it('requires a sector when the tenant has no facility to copy one from', async () => {
        api.getAll.mockResolvedValue({ data: [] });
        renderPage(makeUser('ADMIN'));

        fireEvent.click(await screen.findByRole('button', { name: 'Add First Facility' }));
        fireEvent.change(screen.getByPlaceholderText('E.g.: Ocean Voyager'), { target: { value: 'First' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));

        expect(await screen.findByText('Select a sector')).toBeInTheDocument();
        expect(api.create).not.toHaveBeenCalled();
        fireEvent.click(await screen.findByRole('button', { name: /Energy/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'First', sector: 'ENERGY' })));
    });

    it('lets an admin correct the sector of an existing facility and refreshes the selected one', async () => {
        const facility = { id: 'f1', name: 'Ship One', sector: 'DEFAULT', _count: { systems: 0 } };
        api.getAll.mockResolvedValue({ data: [facility] });
        useFacilityStore.setState({ currentFacility: { id: 'f1', name: 'Ship One', sector: 'DEFAULT', isActive: true }, currentFacilityId: 'f1' });
        renderPage(makeUser('ADMIN'));

        fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
        fireEvent.click(await screen.findByRole('button', { name: /Maritime/ }));
        expect(screen.getByText(/Existing records are kept/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => expect(api.update).toHaveBeenCalledWith('f1', expect.objectContaining({ sector: 'MARITIME' })));
        await waitFor(() => expect(useFacilityStore.getState().currentFacility?.sector).toBe('MARITIME'));
    });

    it('shows the message, never the error object, when saving a facility fails', async () => {
        const envelope = (message: string) => ({ response: { data: { error: { code: 'SOME_RULE', message } } } });
        api.getAll.mockResolvedValue({ data: [{ id: 'f1', name: 'Ship One', sector: 'MARITIME', _count: { systems: 0 } }] });
        api.create.mockRejectedValueOnce(envelope('Facility limit reached'));
        api.update.mockRejectedValueOnce(envelope('Name already used'));
        renderPage(makeUser('ADMIN'));

        fireEvent.click(await screen.findByRole('button', { name: 'New Facility' }));
        fireEvent.change(screen.getByPlaceholderText('E.g.: Ocean Voyager'), { target: { value: 'Ship Two' } });
        await screen.findByRole('button', { name: /Maritime/ });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Facility limit reached'));
        fireEvent.click(screen.getByRole('button', { name: 'Close test modal' }));

        fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Name already used'));
        expect(toastError).not.toHaveBeenCalledWith(expect.any(Object));
    });

    it('says a package limit once, inside the dialog, without a second toast', async () => {
        api.getAll.mockResolvedValue({ data: [{ id: 'f1', name: 'Ship One', sector: 'MARITIME', _count: { systems: 0 } }] });
        api.create.mockRejectedValueOnce({ response: { data: { error: { code: 'FACILITY_LIMIT_REACHED', message: 'Facility limit reached' } } } });
        renderPage(makeUser('ADMIN'));

        fireEvent.click(await screen.findByRole('button', { name: 'New Facility' }));
        fireEvent.change(screen.getByPlaceholderText('E.g.: Ocean Voyager'), { target: { value: 'Ship Two' } });
        await screen.findByRole('button', { name: /Maritime/ });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Facility limit reached');
        expect(toastError).not.toHaveBeenCalled();
    });

    it('still says a package limit in a toast when the dialog was closed while saving', async () => {
        let rejectCreate!: (reason: unknown) => void;
        api.getAll.mockResolvedValue({ data: [{ id: 'f1', name: 'Ship One', sector: 'MARITIME', _count: { systems: 0 } }] });
        api.create.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectCreate = reject; }));
        renderPage(makeUser('ADMIN'));

        fireEvent.click(await screen.findByRole('button', { name: 'New Facility' }));
        fireEvent.change(screen.getByPlaceholderText('E.g.: Ocean Voyager'), { target: { value: 'Ship Two' } });
        await screen.findByRole('button', { name: /Maritime/ });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(api.create).toHaveBeenCalled());
        fireEvent.click(screen.getByRole('button', { name: 'Close test modal' }));
        await waitFor(() => expect(screen.queryByPlaceholderText('E.g.: Ocean Voyager')).not.toBeInTheDocument());

        rejectCreate({ response: { data: { error: { code: 'FACILITY_LIMIT_REACHED', message: 'Facility limit reached' } } } });

        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Facility limit reached'));
    });
});

describe('Facilities create link and sector list failure (review point 8)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.getSectors.mockResolvedValue({ data: [{ code: 'DEFAULT' }, { code: 'MARITIME' }, { code: 'ENERGY' }] });
        api.create.mockResolvedValue({ data: {} });
    });

    it('fills the fleet sector once the list arrives after a ?create=true link opened the dialog', async () => {
        let resolveList!: (value: unknown) => void;
        api.getAll.mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));
        renderPage(makeUser('ADMIN'), '/facilities?create=true');

        resolveList({ data: [{ id: 'f1', name: 'Ship One', sector: 'MARITIME', _count: { systems: 0 } }] });
        fireEvent.change(await screen.findByPlaceholderText('E.g.: Ocean Voyager'), { target: { value: 'Ship Two' } });
        await screen.findByRole('button', { name: /Maritime/ });
        fireEvent.click(screen.getByRole('button', { name: 'Add' }));

        await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Ship Two', sector: 'MARITIME' })));
    });

    it('lets the user retry when the sector list fails to load', async () => {
        api.getAll.mockResolvedValue({ data: [] });
        api.getSectors.mockRejectedValueOnce(new Error('offline'));
        renderPage(makeUser('ADMIN'), '/facilities?create=true');

        fireEvent.click(await screen.findByRole('button', { name: 'common.retry' }));

        expect(await screen.findByRole('button', { name: /Energy/ })).toBeInTheDocument();
        expect(api.getSectors).toHaveBeenCalledTimes(2);
    });
});
