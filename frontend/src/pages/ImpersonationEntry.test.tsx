import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { useAuthStore } from '../store/authStore';

const mocks = vi.hoisted(() => ({
    me: vi.fn(),
    logout: vi.fn(),
    replaceBrowserLocation: vi.fn(),
}));

vi.mock('../services/api', () => ({
    authAPI: { me: mocks.me, logout: mocks.logout },
}));
vi.mock('../lib/browserNavigation', () => ({
    replaceBrowserLocation: mocks.replaceBrowserLocation,
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import ImpersonationEntry from './ImpersonationEntry';

const shadowUser = {
    id: 'user-1',
    email: 'admin@tenant.test',
    name: 'Tenant Admin',
    role: 'ADMIN' as const,
    companyId: 'tenant-1',
    sessionType: 'impersonation' as const,
    company: { name: 'Tenant One', terminology: { facility: 'Vessel' } },
};

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useAuthStore.setState({ user: null, isAuthenticated: false, sessionEpoch: 0 });
});

describe('ImpersonationEntry', () => {
    it('hydrates only a server-confirmed impersonation cookie and enters the tenant app', async () => {
        mocks.me.mockResolvedValue({ success: true, data: shadowUser });
        render(<ImpersonationEntry />);

        expect(screen.getByRole('status', { name: 'auth.signingIn' })).toBeInTheDocument();
        await waitFor(() => expect(mocks.replaceBrowserLocation).toHaveBeenCalledWith('/'));
        expect(useAuthStore.getState()).toMatchObject({
            isAuthenticated: true,
            user: {
                id: 'user-1',
                companyName: 'Tenant One',
                sessionType: 'impersonation',
            },
        });
        expect(mocks.logout).not.toHaveBeenCalled();
    });

    it.each([
        ['a normal user session', { success: true, data: { ...shadowUser, sessionType: 'user' } }],
        ['an unreadable session', new Error('network')],
    ])('revokes and clears %s instead of entering shadow mode', async (_label, result) => {
        useAuthStore.setState({
            user: { ...shadowUser, companyName: 'Tenant One' },
            isAuthenticated: true,
        });
        localStorage.setItem('auth-storage', 'stale');
        if (result instanceof Error) mocks.me.mockRejectedValue(result);
        else mocks.me.mockResolvedValue(result);

        render(<ImpersonationEntry />);

        await waitFor(() => expect(mocks.replaceBrowserLocation).toHaveBeenCalledWith('/login'));
        expect(mocks.logout).toHaveBeenCalledTimes(1);
        expect(useAuthStore.getState().isAuthenticated).toBe(false);
        expect(localStorage.getItem('auth-storage')).toBeNull();
    });
});
