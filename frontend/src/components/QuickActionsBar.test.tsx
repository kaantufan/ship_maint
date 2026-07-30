import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import QuickActionsBar from './QuickActionsBar';
import { useAuthStore, type User, type UserRole } from '../store/authStore';

const actionLabels = {
    maintenance: 'Planlanmamış Yeni Bakım Kaydı',
    facility: 'Yeni Denizcilik Operasyon Tesisi',
    user: 'Yeni Kullanıcı Hesabı Oluştur',
} as const;

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'dashboard.quickActions.newMaintenance': actionLabels.maintenance,
            'dashboard.quickActions.newFacility': actionLabels.facility,
            'accessManagement.create': actionLabels.user,
        })[key] ?? key,
    }),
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

        const actionGrid = container.firstElementChild;
        expect(actionGrid).toHaveClass('grid-cols-1', 'sm:grid-cols-2', 'xl:grid-cols-4');

        const expectedActions = [
            [actionLabels.maintenance, '/maintenance?create=true'],
            [actionLabels.facility, '/facilities?create=true'],
            [actionLabels.user, '/access-management?create=true'],
        ] as const;
        expectedActions.forEach(([label, href]) => {
            const link = screen.getByRole('link', { name: label });
            expect(link).toHaveAttribute('href', href);
            expect(link).toHaveClass('min-h-[64px]');
            expect(link).not.toHaveClass(
                'truncate',
                'whitespace-nowrap',
                'overflow-hidden',
                'line-clamp-1',
            );

            const labelElement = link.querySelector('span');
            expect(labelElement).toHaveTextContent(label);
            expect(labelElement).not.toHaveClass(
                'truncate',
                'whitespace-nowrap',
                'overflow-hidden',
                'line-clamp-1',
            );
        });

        expect(screen.getAllByRole('link')).toHaveLength(3);
        expect(document.querySelector('[href="/work-orders?create=true"]')).toBeNull();
        expect(document.querySelector('[href="/personnel?create=true"]')).toBeNull();
    });

    it('does not expose tenant account creation to a SUPER_ADMIN', () => {
        renderFor(makeUser('SUPER_ADMIN'));

        expect(document.querySelector('[href="/access-management?create=true"]')).toBeNull();
        expect(screen.queryByRole('link', { name: actionLabels.user })).not.toBeInTheDocument();
    });
});
