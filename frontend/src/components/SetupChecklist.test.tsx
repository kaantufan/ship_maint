import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SetupChecklist from './SetupChecklist';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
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
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <SetupChecklist {...counts} />
        </MemoryRouter>,
    );
}

beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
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

    it('shows only the next best action and keeps completed steps collapsed', () => {
        renderFor(makeUser('ADMIN'), {
            facilityCount: 1,
            personnelCount: 1,
            partsCount: 1,
            workOrderCount: 1,
            slaCount: 0,
        });

        expect(document.querySelectorAll('a')).toHaveLength(1);
        expect(document.querySelector('[href="/slas"]')).not.toBeNull();
        expect(screen.queryByText('onboarding.setup.firstFacility')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'onboarding.setup.showCompleted' }));
        expect(screen.getByText('onboarding.setup.firstFacility')).toBeInTheDocument();
    });
});
