import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        dashboard: 'Dashboard',
        facilities: 'Facilities',
        facility: 'Facility',
        fleet: 'Fleet',
        systems: 'Systems',
        system: 'System',
        workOrders: 'Work Orders',
        maintenance: 'Maintenance',
        inventory: 'Inventory',
        suppliers: 'Suppliers',
        manuals: 'Manuals',
        certificates: 'Certificates',
        personnel: 'Personnel',
        settings: 'Settings',
        myAccount: 'My Account',
    }),
}));

const labels: Record<string, string> = {
    'common.details': 'Details',
    'common.new': 'New',
    'common.edit': 'Edit',
    'accessManagement.title': 'Access Management',
    'feedback.support.title': 'Support messages',
    'surveys.title': 'Surveys',
    'compliance.title': 'Compliance',
    'reports.title': 'Reports',
    'welcome.actions.myFacilities': 'My Facilities',
    'facilitySetup.title': 'Facility Setup',
    'devices.title': 'Active Sessions',
    'scan.label': 'QR / Barcode Scan',
    'purchaseOrders.title': 'Purchase Orders',
    'purchaseOrders.materialRequests': 'Material Requests',
    'purchaseOrders.create.title': 'New Purchase Order',
    'checklists.title': 'Checklists',
    'sla.title': 'SLA Configurations',
    'certificates.create': 'New Certificate',
    'certificates.edit': 'Edit Certificate',
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => labels[key] ?? key,
    }),
}));

import Breadcrumbs from './Breadcrumbs';

const uuid = '4551b6a4-246d-4e5a-b634-e7d860b47e88';

function renderAt(pathname: string) {
    return render(
        <MemoryRouter
            initialEntries={[pathname]}
            future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
            <Breadcrumbs />
        </MemoryRouter>,
    );
}

describe('Breadcrumbs canonical route identities', () => {
    it('uses Systems for /assets and never exposes the legacy Fleet label', () => {
        renderAt('/assets');

        expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/');
        expect(screen.getByText('Systems')).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByRole('link', { name: 'Systems' })).not.toBeInTheDocument();
        expect(screen.queryByText('Fleet')).not.toBeInTheDocument();
    });

    it.each([
        ['/facilities', 'Facilities'],
        ['/work-orders', 'Work Orders'],
        ['/certificates', 'Certificates'],
        ['/surveys', 'Surveys'],
        ['/compliance', 'Compliance'],
        ['/purchase-orders', 'Purchase Orders'],
        ['/material-requests', 'Material Requests'],
    ])('ends %s/:id in localized Details without rendering the id', (collection, collectionLabel) => {
        renderAt(`${collection}/${uuid}`);

        expect(screen.getByRole('link', { name: collectionLabel })).toHaveAttribute(
            'href',
            collection,
        );
        expect(screen.getByText('Details')).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByRole('link', { name: 'Details' })).not.toBeInTheDocument();
        expect(screen.queryByText(uuid)).not.toBeInTheDocument();
    });

    it.each([
        ['/certificates/new', 'New Certificate'],
        [`/certificates/${uuid}/edit`, 'Edit Certificate'],
        ['/surveys/new', 'New'],
        [`/surveys/${uuid}/edit`, 'Edit'],
        ['/purchase-orders/new', 'New Purchase Order'],
        ['/purchase-orders/create', 'New Purchase Order'],
    ])('uses a localized create/edit identity for %s', (pathname, currentLabel) => {
        renderAt(pathname);

        expect(screen.getByText(currentLabel)).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByRole('link', { name: currentLabel })).not.toBeInTheDocument();
        expect(screen.queryByText(uuid)).not.toBeInTheDocument();
    });

    it.each([
        ['/access-management', 'Access Management'],
        ['/support', 'Support messages'],
        ['/material-requests', 'Material Requests'],
        ['/slas', 'SLA Configurations'],
        ['/sla', 'SLA Configurations'],
        ['/my-facilities', 'My Facilities'],
    ])('covers the authenticated route %s with a non-link current crumb', (pathname, label) => {
        renderAt(pathname);

        expect(screen.getByText(label)).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByRole('link', { name: label })).not.toBeInTheDocument();
    });

    it('covers scan resolution without exposing entity type or raw entity id', () => {
        renderAt(`/scan/work-order/${uuid}`);

        expect(screen.getByText('QR / Barcode Scan')).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByText('work-order')).not.toBeInTheDocument();
        expect(screen.queryByText(uuid)).not.toBeInTheDocument();
    });

    it('fails closed for an unknown path instead of title-casing raw URL data', () => {
        renderAt(`/future-route/${uuid}`);

        expect(screen.getByText('Details')).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByText('Future Route')).not.toBeInTheDocument();
        expect(screen.queryByText(uuid)).not.toBeInTheDocument();
    });
});
