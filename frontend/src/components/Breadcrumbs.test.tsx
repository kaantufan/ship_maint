import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        dashboard: 'Dashboard', facilities: 'Facilities', fleet: 'Fleet', systems: 'Systems',
        workOrders: 'Work Orders', maintenance: 'Maintenance', inventory: 'Inventory',
        suppliers: 'Suppliers', manuals: 'Manuals', personnel: 'Personnel', settings: 'Settings',
        myAccount: 'My Account',
    }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import Breadcrumbs from './Breadcrumbs';

describe('Breadcrumbs canonical asset route', () => {
    it('emits /assets for the selected-facility hierarchy breadcrumb', () => {
        render(
            <MemoryRouter initialEntries={['/assets/system-1']}>
                <Breadcrumbs />
            </MemoryRouter>,
        );

        expect(screen.getByRole('link', { name: 'Systems' })).toHaveAttribute('href', '/assets');
        expect(screen.queryByRole('link', { name: 'Fleet' })).not.toBeInTheDocument();
    });
});
