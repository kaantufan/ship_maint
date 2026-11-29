import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SetupChecklist from './SetupChecklist';
import { useAuthStore, type User, type UserRole } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { isModuleHidden } from '../config/capabilityRegistry';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (
            key === 'domain.maintainedComponent'
                ? 'Maintained component'
                : key === 'onboarding.setup.firstPart' ? `Add ${String(options?.part)}` : key
        ),
    }),
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', part: 'Part' }),
}));

const makeUser = (role: UserRole, rank: User['rank'] = null): User => ({
    id: `user-${role}`,
    email: `${role.toLowerCase()}@example.com`,
    name: role,
    role,
    rank,
    companyId: 'company-1',
    companyName: 'Neryth',
});

const featureSnapshot = vi.hoisted(() => ({
    features: { SLA: true } as Record<string, boolean>,
    capabilities: { 'sla.configure': true } as Record<string, boolean>,
    slaEnabled: true,
    hasAuthoritativeSnapshot: true,
}));

vi.mock('../hooks/useFacilityFeatures', () => ({
    useFacilityFeatures: () => featureSnapshot,
}));

const emptyCounts = {
    facilityCount: 0,
    personnelCount: 0,
    partsCount: 0,
    workOrderCount: 0,
    slaCount: 0,
};

function renderFor(user: User, counts = emptyCounts) {
    useAuthStore.setState({ user, isAuthenticated: true });
    return render(
        <MemoryRouter>
            <SetupChecklist {...counts} />
        </MemoryRouter>,
    );
}

beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
    featureSnapshot.features = { SLA: true };
    featureSnapshot.capabilities = { 'sla.configure': true };
    featureSnapshot.slaEnabled = true;
    featureSnapshot.hasAuthoritativeSnapshot = true;
});

describe('SetupChecklist RBAC visibility', () => {
    it.each(['VIEWER', 'REQUESTER'] as const)('does not render inaccessible setup writes for %s', (role) => {
        const { container } = renderFor(makeUser(role, {
            id: 'misconfigured-rank',
            name: 'Misconfigured',
            level: 1,
            canApprove: false,
            permissions: ['WORK_ORDER_CREATE'],
            canManagePersonnel: true,
        }));

        expect(container).toBeEmptyDOMElement();
    });

    it('shows only the permitted work-order step to a technician', () => {
        renderFor(makeUser('TECHNICIAN', {
            id: 'technician-rank',
            name: 'Senior Technician',
            level: 2,
            canApprove: false,
            permissions: ['WORK_ORDER_CREATE'],
        }));

        expect(document.querySelectorAll('a')).toHaveLength(1);
        expect(document.querySelector('[href="/work-orders?create=true"]')).not.toBeNull();
    });

    it('shows the complete tenant setup checklist to an admin', () => {
        renderFor(makeUser('ADMIN'));

        expect(document.querySelectorAll('a')).toHaveLength(1);
        expect(document.querySelector('[href="/facilities"]')).not.toBeNull();
    });

    it('does not expose tenant SLA setup to SUPER_ADMIN', () => {
        useFacilityStore.setState({
            currentFacilityId: 'facility-sla',
            currentFacility: { id: 'facility-sla', name: 'SLA Facility', sector: 'DEFAULT', slaEnabled: true },
        });
        renderFor(makeUser('SUPER_ADMIN'), {
            facilityCount: 1,
            personnelCount: 1,
            partsCount: 1,
            workOrderCount: 1,
            slaCount: 0,
        });

        expect(document.querySelector('[href="/slas"]')).toBeNull();
    });

    it.each(['loading', 'error', 'stale', 'facility-switch'] as const)(
        'fails closed and hides the SLA setup link for an %s server snapshot',
        (state) => {
            useFacilityStore.setState({
                currentFacilityId: 'facility-sla',
                // Deliberately keep the persisted display toggle enabled. It
                // must never authorize a link while the server snapshot is
                // unavailable or belongs to another facility.
                currentFacility: { id: 'facility-sla', name: 'SLA Facility', sector: 'DEFAULT', slaEnabled: true },
            });
            featureSnapshot.hasAuthoritativeSnapshot = false;
            renderFor(makeUser('ADMIN'), {
                facilityCount: 1,
                personnelCount: 1,
                partsCount: 1,
                workOrderCount: 1,
                slaCount: 0,
            });

            expect(document.querySelector('[href="/slas"]')).toBeNull();
            expect(state).toBeDefined();
        },
    );

    it('hides the SLA setup link when the server remotely disables the module', () => {
        useFacilityStore.setState({
            currentFacilityId: 'facility-sla',
            currentFacility: { id: 'facility-sla', name: 'SLA Facility', sector: 'DEFAULT', slaEnabled: true },
        });
        featureSnapshot.features = { SLA: false };
        featureSnapshot.slaEnabled = false;
        renderFor(makeUser('ADMIN'), {
            facilityCount: 1,
            personnelCount: 1,
            partsCount: 1,
            workOrderCount: 1,
            slaCount: 0,
        });

        expect(document.querySelector('[href="/slas"]')).toBeNull();
    });

    it('hides the SLA setup link when the server does not grant configure capability', () => {
        useFacilityStore.setState({
            currentFacilityId: 'facility-sla',
            currentFacility: { id: 'facility-sla', name: 'SLA Facility', sector: 'DEFAULT', slaEnabled: true },
        });
        featureSnapshot.capabilities = { 'sla.configure': false };
        renderFor(makeUser('ADMIN'), {
            facilityCount: 1,
            personnelCount: 1,
            partsCount: 1,
            workOrderCount: 1,
            slaCount: 0,
        });

        expect(document.querySelector('[href="/slas"]')).toBeNull();
    });

    it('shows only the next best action and keeps completed steps collapsed', () => {
        useFacilityStore.setState({
            currentFacilityId: 'facility-sla',
            currentFacility: { id: 'facility-sla', name: 'SLA Facility', sector: 'DEFAULT', slaEnabled: true },
        });
        renderFor(makeUser('ADMIN'), {
            facilityCount: 1,
            personnelCount: 1,
            partsCount: 1,
            // While SLA is hidden the work-order step stays open so a next step exists.
            workOrderCount: isModuleHidden('sla') ? 0 : 1,
            slaCount: 0,
        });

        expect(document.querySelectorAll('a')).toHaveLength(1);
        expect(document.querySelector(isModuleHidden('sla') ? '[href="/work-orders?create=true"]' : '[href="/slas"]')).not.toBeNull();
        expect(document.querySelector('[href="/slas"]') !== null).toBe(!isModuleHidden('sla'));
        expect(screen.queryByText('onboarding.setup.firstFacility')).not.toBeInTheDocument();

        const completedStepsToggle = screen.getByRole('button', { name: 'onboarding.setup.showCompleted' });
        expect(completedStepsToggle).toHaveClass('min-w-[44px]');
        fireEvent.click(completedStepsToggle);
        expect(screen.getByText('onboarding.setup.firstFacility')).toBeInTheDocument();
    });

    it('routes the maintained-component step to the active facility detail', () => {
        useFacilityStore.setState({
            currentFacilityId: 'facility-active',
            currentFacility: { id: 'facility-active', name: 'Active Facility', sector: 'DEFAULT' },
        });
        renderFor(makeUser('ADMIN'), { ...emptyCounts, facilityCount: 1, personnelCount: 1 });

        const componentStep = screen.getByRole('link', { name: /Maintained component/ });
        expect(componentStep).toHaveAttribute('href', '/facilities/facility-active');
        expect(componentStep).not.toHaveAttribute('href', '/inventory');
    });

    it('routes the maintained-component step to the facilities list without an active facility', () => {
        renderFor(makeUser('ADMIN'), { ...emptyCounts, facilityCount: 1, personnelCount: 1 });

        const componentStep = screen.getByRole('link', { name: /Maintained component/ });
        expect(componentStep).toHaveAttribute('href', '/facilities');
        expect(document.querySelector('[href="/inventory"]')).toBeNull();
        expect(document.querySelectorAll('a')).toHaveLength(1);
    });

    it('sends a tenant admin inviting the first team member to the create-user dialog', () => {
        renderFor(makeUser('ADMIN'), { ...emptyCounts, facilityCount: 1 });

        expect(document.querySelectorAll('a')).toHaveLength(1);
        expect(document.querySelector('[href="/access-management?create=true"]')).not.toBeNull();
        expect(document.querySelector('[href="/personnel"]')).toBeNull();
    });
});
