import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HTMLAttributes, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockAuthAPI, mockLogin, mockToast } = vi.hoisted(() => ({
    mockAuthAPI: { login: vi.fn() },
    mockLogin: vi.fn(),
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { login: typeof mockLogin }) => unknown) => selector({ login: mockLogin }),
}));
vi.mock('../hooks/useBranding', () => ({
    usePublicBranding: () => ({ branding: { appTitle: 'Neryth', logoUrl: null, loginBgImage: null } }),
}));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/AuthTip', () => ({ default: () => <div data-testid="auth-tip" /> }));
vi.mock('../components/LanguageSelector', () => ({ default: () => <div data-testid="language-selector" /> }));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
type MotionDivProps = HTMLAttributes<HTMLDivElement> & {
    children?: ReactNode;
    initial?: unknown;
    animate?: unknown;
};
vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, initial: _initial, animate: _animate, ...props }: MotionDivProps) => (
            <div {...props}>{children}</div>
        ),
    },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, fallback?: string) => ({
        'auth.organization': 'Organization',
        'auth.organizationRequired': 'Organization is required',
        'auth.organizationInvalid': 'Enter a valid organization code',
        'auth.emailOrUsername': 'Email or Username',
        'auth.emailOrUsernameRequired': 'Email or username is required',
        'auth.enterValidCredentials': 'Enter valid credentials',
        'auth.password': 'Password',
        'auth.passwordRequired': 'Password is required',
        'auth.passwordMinLength': 'Password must be at least 8 characters',
        'auth.passwordPolicy': 'Password must be 8-128 characters with uppercase, lowercase, and a number.',
        'auth.signIn': 'Sign In',
    } as Record<string, string>)[key] ?? fallback ?? key }),
}));

import Login from './Login';

function useHostname(hostname: string) {
    const originalWindow = window;
    const testWindow = Object.create(originalWindow) as Window;
    Object.defineProperty(testWindow, 'location', {
        configurable: true,
        value: { ...originalWindow.location, hostname },
    });
    vi.stubGlobal('window', testWindow);
}

function renderPage() {
    render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Login />
        </MemoryRouter>,
    );
}

describe('Login organization routing', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthAPI.login.mockResolvedValue({ success: false });
    });

    afterEach(() => vi.unstubAllGlobals());

    it('requires and submits a normalized organization on app.neryth.com', async () => {
        useHostname('app.neryth.com');
        renderPage();

        fireEvent.change(screen.getByLabelText('Organization'), { target: { value: '  ACME-Maritime  ' } });
        fireEvent.change(screen.getByLabelText('Email or Username'), { target: { value: 'user@example.com' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        await waitFor(() => expect(mockAuthAPI.login).toHaveBeenCalledWith(
            'user@example.com',
            'password123',
            undefined,
            'acme-maritime',
        ));
    });

    it('hides organization on a tenant host and does not send one', async () => {
        useHostname('acme.neryth.com');
        renderPage();

        expect(screen.queryByLabelText('Organization')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Email or Username'), { target: { value: 'user@example.com' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        await waitFor(() => expect(mockAuthAPI.login).toHaveBeenCalledWith(
            'user@example.com',
            'password123',
            undefined,
        ));
    });

    it('rejects passwords over the shared 128-character limit before the API call', async () => {
        useHostname('acme.neryth.com');
        renderPage();

        fireEvent.change(screen.getByLabelText('Email or Username'), { target: { value: 'user@example.com' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'A1' + 'x'.repeat(127) } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        expect(await screen.findByText('Password must be 8-128 characters with uppercase, lowercase, and a number.'))
            .toBeInTheDocument();
        expect(mockAuthAPI.login).not.toHaveBeenCalled();
    });
});
