import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { mockFacilitiesAPI, mockAuthState } = vi.hoisted(() => ({
    mockFacilitiesAPI: { getById: vi.fn() },
    mockAuthState: {
        user: {
            id: 'admin-1',
            name: 'Admin',
            email: 'admin@neryth.test',
            role: 'ADMIN',
            companyId: 'company-1',
            companyName: 'Neryth',
        },
    },
}));

vi.mock('../services/api', () => ({
    facilitiesAPI: mockFacilitiesAPI,
    systemsAPI: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    partsAPI: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    runningHoursAPI: { update: vi.fn() },
    bomAPI: { getByPart: vi.fn(), create: vi.fn(), delete: vi.fn() },
    inventoryAPI: { getAll: vi.fn() },
    qrAPI: { getQRInfo: vi.fn() },
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: typeof mockAuthState) => unknown) => selector(mockAuthState),
    isAdmin: (user: typeof mockAuthState.user) => (
        user.role === 'ADMIN' || user.role === 'SUPER_ADMIN'
    ),
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        facility: 'Facility',
        facilities: 'Facilities',
        system: 'System',
        systems: 'Systems',
        part: 'Part',
        parts: 'Parts',
    }),
}));

const translations: Record<string, string> = {
    'common.edit': 'Edit',
    'common.delete': 'Delete',
    'facilities.backToList': 'Back to Facilities',
    'facilities.addSystem': 'Add System',
    'facilities.addPart': 'Add Part',
    'measurements.addButton': 'Add measurement',
    'bom.title': 'Bill of materials',
    'runningHours.updateCounter': 'Update counter',
    'qr.title': 'QR Code',
    'qrPrint.printLabels': 'Print labels',
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) => translations[key] ?? fallback ?? key,
    }),
}));

import FacilityDetail from './FacilityDetail';

const facility = {
    id: 'facility-1',
    name: 'A Very Long Premium Industrial Facility Name That Must Wrap Safely',
    identifier: 'NR-1000',
    flag: 'TR',
    facilityType: { name: 'Manufacturing Campus' },
    systems: [{
        id: 'system-1',
        name: 'Main Propulsion and Auxiliary Power Generation System',
        parts: [{
            id: 'part-1',
            name: 'High Pressure Cooling Water Circulation Pump Assembly',
            partNumber: 'P-100',
            criticality: 'HIGH',
            runningHoursEnabled: true,
            currentRunningHours: 120,
            nextMaintenanceHours: 500,
            warningHoursBefore: 50,
        }],
    }],
};

function renderPage() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    return render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter
                initialEntries={['/facilities/facility-1']}
                future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
                <Routes>
                    <Route path="/facilities/:id" element={<FacilityDetail />} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('FacilityDetail responsive hierarchy actions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockFacilitiesAPI.getById.mockResolvedValue({ data: facility });
    });

    it('wraps the header and keeps primary actions reachable on narrow screens', async () => {
        renderPage();

        const heading = await screen.findByRole('heading', { name: facility.name });
        expect(heading).toHaveClass('break-words');
        expect(heading.closest('.min-w-0')).not.toBeNull();

        const back = screen.getByRole('button', { name: 'Back to Facilities' });
        expect(back).toHaveClass('min-h-11', 'min-w-11');

        const print = screen.getByRole('button', { name: 'Print labels' });
        expect(print).toHaveClass('min-h-11');
        expect(print.parentElement).toHaveClass('flex-wrap');

        const facilityQr = screen.getByRole('button', { name: `QR Code: ${facility.name}` });
        expect(facilityQr).toHaveClass('min-h-11');
    });

    it('separates long titles from badges and exposes named 44px row actions', async () => {
        renderPage();

        const systemToggle = await screen.findByRole('button', {
            expanded: false,
        });
        expect(systemToggle).toHaveClass('flex-wrap', 'min-h-11');
        expect(systemToggle).toHaveAttribute('aria-expanded', 'false');

        for (const name of [`Add Part: ${facility.systems[0].name}`, `Edit: ${facility.systems[0].name}`, `Delete: ${facility.systems[0].name}`]) {
            expect(screen.getByRole('button', { name })).toHaveClass('min-h-11', 'min-w-11');
        }

        fireEvent.click(systemToggle);
        await waitFor(() => expect(systemToggle).toHaveAttribute('aria-expanded', 'true'));

        const partName = facility.systems[0].parts[0].name;
        const partLabel = screen.getByText(partName);
        expect(partLabel).toHaveClass('break-words', 'min-w-0');
        expect(partLabel.parentElement?.parentElement).toHaveClass('flex-col', 'sm:flex-row');

        for (const name of [
            `Add measurement: ${partName}`,
            `Bill of materials: ${partName}`,
            `Update counter: ${partName}`,
            `Edit: ${partName}`,
            `Delete: ${partName}`,
        ]) {
            expect(screen.getByRole('button', { name })).toHaveClass('min-h-11', 'min-w-11');
        }

        const partQr = screen.getByRole('button', { name: `QR Code: ${partName}` });
        expect(partQr).toHaveClass('min-h-11', 'min-w-11');
        expect(partQr.parentElement).toHaveClass('flex-wrap', 'w-full', 'sm:w-auto');
    });
});
