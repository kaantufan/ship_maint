import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HTMLAttributes, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

const { mockAuthAPI, mockLogin, mockBeginWorkspaceSelection, mockClearWorkspaceSelection, mockUsePublicBranding, mockToast } = vi.hoisted(() => ({
    mockAuthAPI: { login: vi.fn() },
    mockLogin: vi.fn(),
    mockBeginWorkspaceSelection: vi.fn(),
    mockClearWorkspaceSelection: vi.fn(),
    mockUsePublicBranding: vi.fn(),
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
        login: mockLogin,
        beginWorkspaceSelection: mockBeginWorkspaceSelection,
        clearWorkspaceSelection: mockClearWorkspaceSelection,
    }),
}));
vi.mock('../hooks/useBranding', () => ({
    usePublicBranding: (subdomain: string | undefined) => mockUsePublicBranding(subdomain),
}));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/AuthTip', () => ({ default: () => <div data-testid="auth-tip" /> }));
vi.mock('../components/LanguageSelector', () => ({ default: () => <div data-testid="language-selector" /> }));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
type MotionDivProps = HTMLAttributes<HTMLDivElement> & { children?: ReactNode; initial?: unknown; animate?: unknown };
vi.mock('framer-motion', () => ({ motion: { div: ({ children, initial: _initial, animate: _animate, ...props }: MotionDivProps) => <div {...props}>{children}</div> } }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, fallback?: string) => ({
        'auth.email': 'Email',
        'auth.emailRequired': 'Email is required',
        'auth.emailInvalid': 'Enter a valid email address',
        'auth.emailPlaceholder': 'you@company.com',
        'auth.emailOrUsername': 'Email or Username',
        'auth.emailOrUsernameRequired': 'Email or username is required',
        'auth.identifierPlaceholder': 'user@company.com or username',
        'auth.password': 'Password',
        'auth.passwordRequired': 'Password is required',
        'auth.passwordMinLength': 'Password must be at least 8 characters',
        'auth.passwordPolicy': 'Password must be 8-128 characters with uppercase, lowercase, and a number.',
        'auth.signIn': 'Sign In',
        'auth.loginFailed': 'Login failed',
    } as Record<string, string>)[key] ?? fallback ?? key }),
}));

import Login from './Login';

function useHostname(hostname: string) {
    const originalWindow = window;
    const testWindow = Object.create(originalWindow) as Window;
    Object.defineProperty(testWindow, 'location', { configurable: true, value: { ...originalWindow.location, hostname } });
    vi.stubGlobal('window', testWindow);
}

function LocationProbe() {
    return <output data-testid="location">{useLocation().pathname}</output>;
}

function renderPage() {
    render(<MemoryRouter><Login /><LocationProbe /></MemoryRouter>);
}

describe('Login workspace routing', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthAPI.login.mockResolvedValue({ success: false });
        mockUsePublicBranding.mockReturnValue({ branding: { appTitle: 'Neryth', logoUrl: null, loginBgImage: null } });
    });

    afterEach(() => vi.unstubAllGlobals());

    it('uses email-only shared-host login and navigates to workspace selection without creating a session', async () => {
        useHostname('app.neryth.com');
        mockAuthAPI.login.mockResolvedValue({ success: true, data: {
            status: 'workspace_selection_required', workspaceSelectionToken: 'selection-token',
            workspaces: [{ opaqueId: 'opaque-one', displayName: 'Fleet One', logoUrl: null }], expiresInSeconds: 300,
        } });
        renderPage();

        expect(screen.queryByLabelText(/organization/i)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Email')).toHaveAttribute('placeholder', 'Email');
        expect(screen.getByLabelText('Password')).toHaveAttribute('placeholder', 'Password');
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.com' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        await waitFor(() => {
            expect(mockAuthAPI.login).toHaveBeenCalledWith('user@example.com', 'password123', undefined);
            expect(mockBeginWorkspaceSelection).toHaveBeenCalledWith(
                'selection-token', [{ opaqueId: 'opaque-one', displayName: 'Fleet One', logoUrl: null }], 300,
            );
            expect(screen.getByTestId('location')).toHaveTextContent('/select-workspace');
        });
        expect(mockLogin).not.toHaveBeenCalled();
    });

    it('keeps tenant-host username behavior without a workspace hint', async () => {
        useHostname('acme.neryth.com');
        renderPage();

        expect(screen.getByRole('main')).toBeInTheDocument();
        expect(mockUsePublicBranding).toHaveBeenCalledWith('acme');
        expect(screen.getByLabelText('Email or Username')).toHaveAttribute('placeholder', 'Email or Username');

        fireEvent.change(screen.getByLabelText('Email or Username'), { target: { value: 'chief-engineer' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        await waitFor(() => expect(mockAuthAPI.login).toHaveBeenCalledWith('chief-engineer', 'password123', undefined));
    });

    it('rejects invalid shared-host email before the API call', async () => {
        useHostname('app.neryth.com');
        renderPage();
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not-an-email' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        expect(mockAuthAPI.login).not.toHaveBeenCalled();
    });

    it('shows the normalized backend login error instead of replacing it with the generic fallback', async () => {
        useHostname('app.neryth.com');
        mockAuthAPI.login.mockRejectedValue({
            response: { data: { error: 'Invalid credentials', errorCode: 'INVALID_CREDENTIALS' } },
        });
        renderPage();

        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'missing@example.com' } });
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'WrongPassword' } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Invalid credentials'));
    });

    it('renders mobile copyright with the full accessible muted-text token', () => {
        useHostname('app.neryth.com');
        renderPage();

        const copyright = screen.getAllByText(new RegExp(`© ${new Date().getFullYear()} Neryth`))
            .find((element) => element.classList.contains('lg:hidden'));
        expect(copyright).toBeDefined();
        expect(copyright).toHaveClass('text-n-muted');
        expect(copyright).not.toHaveClass('text-n-muted/60');
    });
});
