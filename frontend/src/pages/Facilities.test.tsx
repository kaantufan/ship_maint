import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Facilities from './Facilities';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

const api = vi.hoisted(() => ({
    getAll: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
}));

vi.mock('../services/api', () => ({ facilitiesAPI: api }));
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
