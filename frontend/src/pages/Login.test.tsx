import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authAPI, login, brandingState, toast } = vi.hoisted(() => ({
    authAPI: { login: vi.fn() },
    login: vi.fn(),
    brandingState: {
        branding: {
            appTitle: 'FleetCare',
            logoUrl: 'https://cdn.example.test/logo.png',
            loginBgImage: 'https://cdn.example.test/background.jpg',
        },
    },
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({ authAPI }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { login: typeof login }) => unknown) => selector({ login }),
}));
vi.mock('../hooks/useBranding', () => ({
    usePublicBranding: () => brandingState,
}));
vi.mock('react-hot-toast', () => ({ default: toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) => fallback ?? key,
    }),
}));
vi.mock('framer-motion', () => ({
    motion: {
        div: ({
            children,
            initial: _initial,
            animate: _animate,
            ...props
        }: React.HTMLAttributes<HTMLDivElement> & { initial?: unknown; animate?: unknown }) => (
            <div {...props}>{children}</div>
        ),
    },
}));
vi.mock('../components/AuthTip', () => ({
    default: () => <div>auth-tip</div>,
}));
vi.mock('../components/LanguageSelector', () => ({
    default: () => <div>language-selector</div>,
}));
vi.mock('../components/NerythLogo', () => ({
    default: ({ size }: { size: number }) => <span>neryth-logo-{size}</span>,
}));

import LoginPage from './Login';

const renderTurnstile = vi.fn();
const resetTurnstile = vi.fn();
const removeTurnstile = vi.fn();

function installTurnstile() {
    window.turnstile = {
        render: renderTurnstile,
        reset: resetTurnstile,
        getResponse: vi.fn(),
        remove: removeTurnstile,
    } as typeof window.turnstile;
}

function renderLogin() {
    return render(
        <MemoryRouter initialEntries={['/login']}>
            <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/" element={<div>authenticated-home</div>} />
                <Route path="/forgot-password" element={<div>forgot-page</div>} />
            </Routes>
        </MemoryRouter>,
    );
}

function fillValidCredentials() {
    fireEvent.change(screen.getByLabelText('auth.emailOrUsername'), {
        target: { value: 'manager@example.test' },
    });
    fireEvent.change(screen.getByLabelText('auth.password'), {
        target: { value: 'strong-password' },
    });
}

describe('Login', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        brandingState.branding = {
            appTitle: 'FleetCare',
            logoUrl: 'https://cdn.example.test/logo.png',
            loginBgImage: 'https://cdn.example.test/background.jpg',
        };
        renderTurnstile.mockReturnValue('widget-1');
        authAPI.login.mockResolvedValue({
            success: true,
            data: {
                accessToken: 'access-token',
                refreshToken: 'refresh-token',
                user: { id: 'manager-1', role: 'MANAGER' },
            },
        });
        installTurnstile();
    });

    it('renders public branding, resets credential fields, and toggles password visibility', async () => {
        const { container, unmount } = renderLogin();

        expect(renderTurnstile).not.toHaveBeenCalled();
        expect(screen.getAllByAltText('FleetCare')).toHaveLength(2);
        expect(container.querySelector('[style*="background-image"]')).toHaveStyle({
            backgroundImage: 'url("https://cdn.example.test/background.jpg")',
        });
        expect(screen.getByLabelText('auth.emailOrUsername')).toHaveValue('');
        const password = screen.getByLabelText('auth.password');
        expect(password).toHaveAttribute('type', 'password');
        fireEvent.click(screen.getByRole('button', { name: 'Show' }));
        expect(password).toHaveAttribute('type', 'text');
        fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
        expect(password).toHaveAttribute('type', 'password');

        fireEvent.click(screen.getByRole('link', { name: 'auth.forgotPassword' }));
        expect(screen.getByText('forgot-page')).toBeInTheDocument();

        unmount();
        expect(removeTurnstile).not.toHaveBeenCalled();
    });

    it('blocks empty and malformed submissions before authentication', async () => {
        renderLogin();

        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));
        expect(await screen.findByText('auth.emailOrUsernameRequired')).toBeInTheDocument();
        expect(screen.getByText('auth.passwordRequired')).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('auth.emailOrUsername'), { target: { value: 'x' } });
        fireEvent.change(screen.getByLabelText('auth.password'), { target: { value: 'short' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));
        expect(await screen.findByText('auth.enterValidCredentials')).toBeInTheDocument();
        expect(screen.getByText('auth.passwordMinLength')).toBeInTheDocument();
        expect(authAPI.login).not.toHaveBeenCalled();
    });

    it('authenticates and navigates to the application when Turnstile is not configured', async () => {
        renderLogin();
        fillValidCredentials();

        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));

        expect(await screen.findByText('authenticated-home')).toBeInTheDocument();
        expect(authAPI.login).toHaveBeenCalledWith(
            'manager@example.test',
            'strong-password',
            '',
        );
        expect(login).toHaveBeenCalledWith(
            'access-token',
            'refresh-token',
            { id: 'manager-1', role: 'MANAGER' },
        );
        expect(toast.success).toHaveBeenCalledWith('auth.welcomeMessage');
    });

    it('reports unsuccessful login envelopes without mutating the session', async () => {
        authAPI.login.mockResolvedValue({ success: false, data: null });
        renderLogin();
        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('auth.loginFailed'));
        expect(login).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'auth.signIn' })).not.toBeDisabled();
    });

    it.each([
        [{ response: { data: { error: 'Account locked' } } }, 'Account locked'],
        [{ response: { data: { error: { message: 'Invalid company' } } } }, 'Invalid company'],
        [{ response: { data: { error: { code: 'UNKNOWN' } } } }, 'auth.loginFailed'],
    ])('normalizes authentication errors, resets the widget, and expires the token (%#)', async (error, message) => {
        authAPI.login.mockRejectedValue(error);
        renderLogin();
        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'auth.signIn' }));

        await waitFor(() => {
            expect(toast.error).toHaveBeenCalledWith(message);
            expect(resetTurnstile).toHaveBeenCalledWith(undefined);
        });
    });

    it('uses logo, title, and background fallbacks without loading a challenge script', async () => {
        delete window.turnstile;
        brandingState.branding = {
            appTitle: '',
            logoUrl: '',
            loginBgImage: '',
        };
        const appendSpy = vi.spyOn(document.head, 'appendChild');

        const { unmount } = renderLogin();
        const script = appendSpy.mock.calls
            .map(([node]) => node)
            .find((node): node is HTMLScriptElement => node instanceof HTMLScriptElement);
        expect(script).toBeUndefined();
        expect(screen.getAllByText(/neryth-logo-/)).toHaveLength(2);
        expect(screen.getAllByText(/Neryth/).length).toBeGreaterThan(0);
        expect(document.querySelector('[style*="background-image"]')).toBeNull();
        unmount();
    });
});
