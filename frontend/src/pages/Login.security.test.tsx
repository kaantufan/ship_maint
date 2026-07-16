import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Login from './Login';
import { useAuthStore } from '../store/authStore';

const mocks = vi.hoisted(() => ({
    login: vi.fn(),
    navigate: vi.fn(),
}));

vi.mock('../services/api', () => ({
    authAPI: { login: mocks.login },
}));

vi.mock('react-router-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router-dom')>();
    return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock('../hooks/useBranding', () => ({
    usePublicBranding: () => ({ branding: { appTitle: 'Neryth', logoUrl: null } }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-hot-toast', () => ({
    default: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('framer-motion', () => ({
    motion: { div: ({ children, initial: _initial, animate: _animate, ...props }: React.HTMLAttributes<HTMLDivElement> & { initial?: unknown; animate?: unknown }) => (
        <div {...props}>{children}</div>
    ) },
}));

vi.mock('../components/NerythLogo', () => ({ default: () => <span>Neryth</span> }));
vi.mock('../components/AuthTip', () => ({ default: () => null }));
vi.mock('../components/LanguageSelector', () => ({ default: () => null }));

const user = {
    id: 'user-1',
    email: 'user@neryth.test',
    name: 'User',
    role: 'ADMIN' as const,
    companyId: 'company-1',
    companyName: 'Neryth Test',
};

describe('Login cookie-only session bootstrap', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useAuthStore.setState({ user: null, isAuthenticated: false, sessionEpoch: 0 });
        mocks.login.mockResolvedValue({ success: true, data: { user } });
    });

    it('hydrates only the returned user while cookies remain the credential', async () => {
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Login />
            </MemoryRouter>,
        );

        fireEvent.change(screen.getByLabelText('auth.emailOrUsername'), {
            target: { value: 'user@neryth.test' },
        });
        fireEvent.change(screen.getByLabelText('auth.password'), {
            target: { value: 'Password123!' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));

        await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/'));
        expect(mocks.login).toHaveBeenCalledWith(
            'user@neryth.test',
            'Password123!',
            '',
        );
        expect(useAuthStore.getState()).toMatchObject({
            user,
            isAuthenticated: true,
        });
        expect(useAuthStore.getState()).not.toHaveProperty('token');
        expect(useAuthStore.getState()).not.toHaveProperty('refreshToken');
    });
});
