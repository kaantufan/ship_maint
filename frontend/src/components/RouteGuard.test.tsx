/**
 * RouteGuard.test.tsx — Tier 1 route guard suite
 *
 * Verifies:
 *  (1) Unauthenticated user → redirect to /login
 *  (2) 'admin' rule → denies non-admin roles with 403-style content
 *  (3) 'can-manage-personnel' rule → denies REQUESTER/VIEWER/TECHNICIAN
 *  (4) Authenticated user with matching role → renders children
 *  (5) 'authenticated' rule → passes for any authenticated user
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RouteGuard from './RouteGuard';
import { useAuthStore } from '../store/authStore';

// ─── Mock react-router Navigate — captures where/replace ─────────────────────

const navigateMock = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router-dom')>();
    return {
        ...actual,
        Navigate: (props: { to: string; replace?: boolean }) => {
            navigateMock(props.to, props.replace);
            return null;
        },
        useLocation: () => ({ pathname: '/protected', state: null }),
    };
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

const makeUser = (role: string, extra: Record<string, unknown> = {}) => ({
    id: 'u-1',
    email: 'test@neryth.com',
    name: 'Test User',
    role: role as any,
    companyId: 'c-1',
    companyName: 'Neryth Co',
    ...extra,
});

function renderWithGuard(guardProps: React.ComponentProps<typeof RouteGuard>) {
    return render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <RouteGuard {...guardProps} />
        </MemoryRouter>
    );
}

// ─── Reset ────────────────────────────────────────────────────────────────────

beforeEach(() => {
    useAuthStore.setState({ token: null, refreshToken: null, user: null, isAuthenticated: false });
    navigateMock.mockClear();
});

// ─────────────────────────────────────────────────────────────────────────────
// Unauthenticated redirect
// ─────────────────────────────────────────────────────────────────────────────

describe('RouteGuard — unauthenticated', () => {
    it('redirects to /login when not authenticated (authenticated rule)', () => {
        renderWithGuard({ require: 'authenticated', children: <div>Secret</div> });

        expect(navigateMock).toHaveBeenCalledWith('/login', expect.anything());
        expect(screen.queryByText('Secret')).toBeNull();
    });

    it('redirects to /login when not authenticated (admin rule)', () => {
        renderWithGuard({ require: 'admin', children: <div>Admin content</div> });

        expect(navigateMock).toHaveBeenCalledWith('/login', expect.anything());
    });

    it('redirects to /login when not authenticated (can-manage-personnel rule)', () => {
        renderWithGuard({ require: 'can-manage-personnel', children: <div>HR</div> });

        expect(navigateMock).toHaveBeenCalledWith('/login', expect.anything());
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 'authenticated' rule
// ─────────────────────────────────────────────────────────────────────────────

describe("RouteGuard — 'authenticated' rule", () => {
    it('renders children for any authenticated user (REQUESTER)', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('REQUESTER'), isAuthenticated: true });
        renderWithGuard({ require: 'authenticated', children: <div>My Page</div> });

        expect(screen.getByText('My Page')).toBeDefined();
        expect(navigateMock).not.toHaveBeenCalledWith('/login', expect.anything());
    });

    it('renders children for VIEWER', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('VIEWER'), isAuthenticated: true });
        renderWithGuard({ require: 'authenticated', children: <div>Viewer Page</div> });

        expect(screen.getByText('Viewer Page')).toBeDefined();
    });

    it('renders children for TECHNICIAN', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('TECHNICIAN'), isAuthenticated: true });
        renderWithGuard({ require: 'authenticated', children: <div>Tech Page</div> });

        expect(screen.getByText('Tech Page')).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 'admin' rule
// ─────────────────────────────────────────────────────────────────────────────

describe("RouteGuard — 'admin' rule", () => {
    it('renders children for ADMIN', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('ADMIN'), isAuthenticated: true });
        renderWithGuard({ require: 'admin', children: <div>Admin Panel</div> });

        expect(screen.getByText('Admin Panel')).toBeDefined();
    });

    it('renders children for SUPER_ADMIN', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('SUPER_ADMIN'), isAuthenticated: true });
        renderWithGuard({ require: 'admin', children: <div>Super Panel</div> });

        expect(screen.getByText('Super Panel')).toBeDefined();
    });

    it('shows Access Restricted for MANAGER', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('MANAGER'), isAuthenticated: true });
        renderWithGuard({ require: 'admin', children: <div>Admin Panel</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
        expect(screen.queryByText('Admin Panel')).toBeNull();
    });

    it('shows Access Restricted for TECHNICIAN', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('TECHNICIAN'), isAuthenticated: true });
        renderWithGuard({ require: 'admin', children: <div>Admin Panel</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
    });

    it('shows Access Restricted for VIEWER', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('VIEWER'), isAuthenticated: true });
        renderWithGuard({ require: 'admin', children: <div>Admin Panel</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
    });

    it('shows Access Restricted for REQUESTER', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('REQUESTER'), isAuthenticated: true });
        renderWithGuard({ require: 'admin', children: <div>Admin Panel</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 'can-manage-personnel' rule
// ─────────────────────────────────────────────────────────────────────────────

describe("RouteGuard — 'can-manage-personnel' rule", () => {
    it('renders children for ADMIN', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('ADMIN'), isAuthenticated: true });
        renderWithGuard({ require: 'can-manage-personnel', children: <div>HR Panel</div> });

        expect(screen.getByText('HR Panel')).toBeDefined();
    });

    it('renders children for rank with canManagePersonnel=true', () => {
        const user = makeUser('MANAGER', {
            rank: { id: 'r1', name: 'HR Lead', level: 3, canApprove: true, canManagePersonnel: true },
        });
        useAuthStore.setState({ token: 'tok', user, isAuthenticated: true });
        renderWithGuard({ require: 'can-manage-personnel', children: <div>HR Panel</div> });

        expect(screen.getByText('HR Panel')).toBeDefined();
    });

    it('shows Access Restricted for REQUESTER', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('REQUESTER'), isAuthenticated: true });
        renderWithGuard({ require: 'can-manage-personnel', children: <div>HR Panel</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
    });

    it('shows Access Restricted for VIEWER', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('VIEWER'), isAuthenticated: true });
        renderWithGuard({ require: 'can-manage-personnel', children: <div>HR Panel</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
    });

    it('shows Access Restricted for TECHNICIAN without rank override', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('TECHNICIAN'), isAuthenticated: true });
        renderWithGuard({ require: 'can-manage-personnel', children: <div>HR Panel</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Permission-based rule { permission: '...' }
// ─────────────────────────────────────────────────────────────────────────────

describe("RouteGuard — { permission: '...' } rule", () => {
    it('renders children for ADMIN (always has all permissions)', () => {
        useAuthStore.setState({ token: 'tok', user: makeUser('ADMIN'), isAuthenticated: true });
        renderWithGuard({ require: { permission: 'WORK_ORDER_MANAGE' }, children: <div>WO Mgmt</div> });

        expect(screen.getByText('WO Mgmt')).toBeDefined();
    });

    it('renders children for user whose rank includes the permission', () => {
        const user = makeUser('TECHNICIAN', {
            rank: { id: 'r1', name: 'Sr Tech', level: 2, canApprove: false, permissions: ['WORK_ORDER_MANAGE'] },
        });
        useAuthStore.setState({ token: 'tok', user, isAuthenticated: true });
        renderWithGuard({ require: { permission: 'WORK_ORDER_MANAGE' }, children: <div>WO Mgmt</div> });

        expect(screen.getByText('WO Mgmt')).toBeDefined();
    });

    it('shows Access Restricted for user without the permission', () => {
        const user = makeUser('TECHNICIAN', {
            rank: { id: 'r1', name: 'Jr Tech', level: 1, canApprove: false, permissions: [] },
        });
        useAuthStore.setState({ token: 'tok', user, isAuthenticated: true });
        renderWithGuard({ require: { permission: 'WORK_ORDER_MANAGE' }, children: <div>WO Mgmt</div> });

        expect(screen.getByText('Access Restricted')).toBeDefined();
    });
});
