import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import QuickActionsBar from './QuickActionsBar';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility' }),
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

function renderFor(user: User) {
    useAuthStore.setState({ user, isAuthenticated: true });
    return render(
        <MemoryRouter>
            <QuickActionsBar />
        </MemoryRouter>,
    );
}

beforeEach(() => {
    useAuthStore.setState({ user: null, isAuthenticated: false, token: null, refreshToken: null });
});

describe('QuickActionsBar RBAC visibility', () => {
    it.each(['VIEWER', 'REQUESTER'] as const)('renders no write actions for %s', (role) => {
        renderFor(makeUser(role, {
            id: 'misconfigured-rank',
            name: 'Misconfigured',
            level: 1,
            canApprove: false,
            permissions: ['WORK_ORDER_CREATE', 'MAINTENANCE_CREATE'],
            canManagePersonnel: true,
        }));

        expect(document.querySelector('a')).toBeNull();
    });

    it('keeps only the non-duplicate permission-backed action for a technician', () => {
        renderFor(makeUser('TECHNICIAN', {
            id: 'technician-rank',
            name: 'Senior Technician',
            level: 2,
            canApprove: false,
            permissions: ['WORK_ORDER_CREATE', 'MAINTENANCE_CREATE'],
        }));

        expect(document.querySelector('[href="/work-orders?create=true"]')).toBeNull();
        expect(document.querySelector('[href="/maintenance?create=true"]')).not.toBeNull();
        expect(document.querySelector('[href="/facilities?create=true"]')).toBeNull();
        expect(document.querySelector('[href="/personnel?create=true"]')).toBeNull();
        expect(document.querySelector('[href="/access-management?create=true"]')).toBeNull();
    });

    it('shows all tenant setup actions to an admin', () => {
        const { container } = renderFor(makeUser('ADMIN'));

        expect(document.querySelectorAll('a')).toHaveLength(3);
        expect(container.firstElementChild).toHaveClass('grid-cols-1', 'min-[380px]:grid-cols-2');
        expect(document.querySelector('[href="/work-orders?create=true"]')).toBeNull();
        expect(screen.getByRole('link', { name: 'accessManagement.create' }))
            .toHaveAttribute('href', '/access-management?create=true');
        expect(document.querySelector('[href="/personnel?create=true"]')).toBeNull();
    });

    it('does not expose tenant account creation to a SUPER_ADMIN', () => {
        renderFor(makeUser('SUPER_ADMIN'));

        expect(document.querySelector('[href="/access-management?create=true"]')).toBeNull();
        expect(screen.queryByRole('link', { name: 'accessManagement.create' })).not.toBeInTheDocument();
    });
});
