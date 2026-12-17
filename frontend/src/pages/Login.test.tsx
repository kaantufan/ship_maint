import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HTMLAttributes, ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

const { mockAuthAPI, mockLogin, mockBeginWorkspaceSelection, mockClearWorkspaceSelection, mockUsePublicBranding, mockToast, mockLanguage } = vi.hoisted(() => ({
    mockLanguage: { value: 'en' },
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
    useTranslation: () => ({ t: (key: string, fallback?: string) => (mockLanguage.value === 'tr' ? ({
        'auth.email': 'E-posta',
        'auth.emailRequired': 'E-posta gerekli',
        'auth.password': 'Parola',
        'auth.passwordRequired': 'Parola gerekli',
        'auth.signIn': 'Giriş Yap',
        'auth.loginFailed': 'Giriş başarısız',
    } as Record<string, string>)[key] : undefined) ?? ({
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
        'auth.signingIn': 'Signing in...',
        'auth.loginFailed': 'Login failed',
    } as Record<string, string>)[key] ?? fallback ?? key }),
}));

import i18next from 'i18next';
import Login from './Login';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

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
    return render(<MemoryRouter><Login /><LocationProbe /></MemoryRouter>);
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
    return { promise, resolve };
}

function fillValidCredentials() {
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
}

describe('Login workspace routing', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockLanguage.value = 'en';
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

    it('explains the device limit and links to the pre-login recovery path', async () => {
        useHostname('app.neryth.com');
        mockAuthAPI.login.mockRejectedValue({
            response: { status: 409, data: { error: 'Device limit text', errorCode: 'DEVICE_LIMIT_REACHED' } },
        });
        renderPage();

        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Device limit text');
        expect(within(alert).getByRole('link', { name: 'auth.resetPasswordEverywhere' }))
            .toHaveAttribute('href', '/forgot-password');
        expect(en.errors.DEVICE_LIMIT_REACHED).toMatch(/Active Sessions/);
        expect(tr.errors.DEVICE_LIMIT_REACHED).toMatch(/şifrenizi sıfırlayın/);
    });

    it('does not offer the device recovery link for other login errors', async () => {
        useHostname('app.neryth.com');
        mockAuthAPI.login.mockRejectedValue({
            response: { data: { error: 'Invalid credentials', errorCode: 'INVALID_CREDENTIALS' } },
        });
        renderPage();

        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        const alert = await screen.findByRole('alert');
        expect(within(alert).queryByRole('link')).not.toBeInTheDocument();
    });

    it('starts only one auth request for same-tick valid submissions while the request is pending', async () => {
        useHostname('app.neryth.com');
        const request = deferred<{ success: boolean }>();
        mockAuthAPI.login.mockReturnValue(request.promise);
        renderPage();
        fillValidCredentials();
        const form = screen.getByRole('button', { name: 'Sign In' }).closest('form')!;

        await act(async () => {
            fireEvent.submit(form);
            fireEvent.submit(form);
        });

        expect(mockAuthAPI.login).toHaveBeenCalledTimes(1);
        expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('Signing in...');
        expect(screen.getByRole('button', { name: 'Signing in...' })).toBeDisabled();

        await act(async () => request.resolve({ success: false }));
        expect(screen.getByRole('alert')).toHaveTextContent('Login failed');
        expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled();
    });

    it('associates field errors with stable descriptions and focuses the first invalid field', async () => {
        useHostname('app.neryth.com');
        renderPage();
        const identifier = screen.getByLabelText('Email');
        const password = screen.getByLabelText('Password');
        const submit = screen.getByRole('button', { name: 'Sign In' });

        fireEvent.click(submit);

        await waitFor(() => expect(identifier).toHaveAttribute('aria-invalid', 'true'));
        expect(password).toHaveAttribute('aria-invalid', 'true');
        const identifierDescription = identifier.getAttribute('aria-describedby');
        const passwordDescription = password.getAttribute('aria-describedby');
        expect(identifierDescription).toBeTruthy();
        expect(passwordDescription).toBeTruthy();
        expect(document.getElementById(identifierDescription!)).toHaveTextContent('Email is required');
        expect(document.getElementById(passwordDescription!)).toHaveTextContent('Password is required');
        expect(identifier).toHaveFocus();

        fireEvent.click(submit);
        await waitFor(() => expect(identifier).toHaveAttribute('aria-describedby', identifierDescription));
        expect(password).toHaveAttribute('aria-describedby', passwordDescription);
        expect(mockAuthAPI.login).not.toHaveBeenCalled();

        fillValidCredentials();
        await waitFor(() => expect(identifier).toHaveAttribute('aria-invalid', 'false'));
        expect(password).toHaveAttribute('aria-invalid', 'false');
        expect(identifier).not.toHaveAttribute('aria-describedby');
        expect(password).not.toHaveAttribute('aria-describedby');
    });

    it('returns to the protected deep link that redirected to login', async () => {
        useHostname('app.neryth.com');
        mockAuthAPI.login.mockResolvedValue({ success: true, data: { accessToken: 'access-token', user: { id: 'user-id' } } });
        render(
            <MemoryRouter initialEntries={[{ pathname: '/login', state: { from: { pathname: '/work-orders/wo-1', search: '?tab=checklist', hash: '' } } }]}>
                <Login />
                <LocationProbe />
            </MemoryRouter>,
        );
        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/work-orders/wo-1'));
    });

    describe('after the session expired', () => {
        function FullLocationProbe() {
            const location = useLocation();
            return <output data-testid="full-location">{`${location.pathname}${location.search}${location.hash}`}</output>;
        }
        const signInFrom = async (entry: string) => {
            mockAuthAPI.login.mockResolvedValue({ success: true, data: { accessToken: 'access-token', user: { id: 'user-id' } } });
            render(<MemoryRouter initialEntries={[entry]}><Login /><FullLocationProbe /></MemoryRouter>);
            fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'user@example.com' } });
            fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
            fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
            await waitFor(() => expect(mockLogin).toHaveBeenCalled());
            return screen.getByTestId('full-location');
        };

        it('says why the user is at the login page, in a live region filled after the first paint', async () => {
            render(<MemoryRouter initialEntries={['/login?reason=expired&next=%2Fwork-orders']}><Login /></MemoryRouter>);
            const notice = await screen.findByText('auth.sessionExpired');
            expect(notice.closest('[role="status"]')).toBeInTheDocument();
        });

        it('says so too when a remembered sign-in was refused on reload', async () => {
            render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { reason: 'expired', from: { pathname: '/work-orders' } } }]}><Login /></MemoryRouter>);
            expect(await screen.findByText('auth.sessionExpired')).toBeInTheDocument();
        });

        it('carries the return address through workspace selection', async () => {
            mockAuthAPI.login.mockResolvedValue({ success: true, data: {
                status: 'workspace_selection_required', workspaceSelectionToken: 'selection-token',
                workspaces: [{ opaqueId: 'opaque-one', displayName: 'Fleet One', logoUrl: null }], expiresInSeconds: 300,
            } });
            function StateProbe() {
                const location = useLocation();
                return <output data-testid="state">{`${location.pathname} ${JSON.stringify(location.state)}`}</output>;
            }
            render(<MemoryRouter initialEntries={['/login?reason=expired&next=%2Fwork-orders%2Fwo-1']}><Login /><StateProbe /></MemoryRouter>);
            fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'user@example.com' } });
            fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
            fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

            await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('/select-workspace {"returnTo":"/work-orders/wo-1"}'));
        });

        it('shows no session notice on an ordinary visit', () => {
            renderPage();
            expect(screen.queryByText('auth.sessionExpired')).not.toBeInTheDocument();
        });

        it('returns to the page the user was on after signing in again', async () => {
            const location = await signInFrom('/login?reason=expired&next=%2Fwork-orders%2Fwo-1%3Ftab%3Dchecklist%23step-2');
            await waitFor(() => expect(location).toHaveTextContent('/work-orders/wo-1?tab=checklist#step-2'));
        });

        it.each([
            ['another site', 'https%3A%2F%2Fevil.example%2Fphish'],
            ['a protocol-relative address', '%2F%2Fevil.example'],
            ['a script URL', 'javascript%3Aalert(1)'],
            ['a backslash host', '%2F%5Cevil.example'],
            ['an encoded double slash', '%2F%252F%252Fevil.example'],
        ])('ignores a return address to %s and goes to the dashboard', async (_label, next) => {
            const location = await signInFrom(`/login?reason=expired&next=${next}`);
            await waitFor(() => expect(location).toHaveTextContent(/^\/$/));
        });
    });

    it('keeps a failed login accessible and recovers on a successful retry', async () => {
        useHostname('app.neryth.com');
        const retry = deferred<{ success: boolean; data: { accessToken: string; user: { id: string } } }>();
        mockAuthAPI.login
            .mockRejectedValueOnce({ response: { data: { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' } } } })
            .mockReturnValueOnce(retry.promise);
        renderPage();
        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        const error = await screen.findByRole('alert');
        expect(error).toHaveTextContent('Invalid credentials');
        expect(mockToast.error).toHaveBeenCalledWith('Invalid credentials');
        expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled();
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-password' } });
        expect(screen.getByRole('alert')).toHaveTextContent('Invalid credentials');

        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
        await waitFor(() => expect(mockAuthAPI.login).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('Signing in...');

        await act(async () => retry.resolve({ success: true, data: { accessToken: 'access-token', user: { id: 'user-id' } } }));
        expect(mockLogin).toHaveBeenCalledWith('access-token', { id: 'user-id' });
        expect(mockToast.success).toHaveBeenCalled();
        expect(screen.getByTestId('location')).toHaveTextContent('/');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(within(screen.getByRole('main')).queryByRole('status')).not.toBeInTheDocument();
    });

    it('updates existing field error descriptions after a locale change without resubmitting or moving focus', async () => {
        useHostname('app.neryth.com');
        const page = renderPage();
        const identifier = screen.getByLabelText('Email');
        const password = screen.getByLabelText('Password');
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
        await screen.findByText('Email is required');
        const identifierDescription = identifier.getAttribute('aria-describedby')!;
        const passwordDescription = password.getAttribute('aria-describedby')!;

        mockLanguage.value = 'tr';
        page.rerender(<MemoryRouter><Login /><LocationProbe /></MemoryRouter>);

        expect(screen.getByLabelText('E-posta')).toBe(identifier);
        expect(identifier).toHaveAttribute('aria-describedby', identifierDescription);
        expect(password).toHaveAttribute('aria-describedby', passwordDescription);
        expect(document.getElementById(identifierDescription)).toHaveTextContent('E-posta gerekli');
        expect(document.getElementById(passwordDescription)).toHaveTextContent('Parola gerekli');
        expect(identifier).toHaveFocus();
        expect(mockAuthAPI.login).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'generic fallback', error: {}, before: 'Login failed', after: 'Giriş başarısız' },
        { name: 'normalized server message', error: { response: { data: { error: { message: 'Invalid credentials' } } } }, before: 'Invalid credentials', after: 'Invalid credentials' },
    ])('handles locale changes for an inline $name without retrying auth', async ({ error, before, after }) => {
        useHostname('app.neryth.com');
        mockAuthAPI.login.mockRejectedValue(error);
        const page = renderPage();
        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(before);

        mockLanguage.value = 'tr';
        page.rerender(<MemoryRouter><Login /><LocationProbe /></MemoryRouter>);

        expect(screen.getByRole('alert')).toHaveTextContent(after);
        expect(mockAuthAPI.login).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['short', 'Password must be at least 8 characters'],
        ['x'.repeat(129), 'Password must be 8-128 characters with uppercase, lowercase, and a number.'],
    ])('rejects a password outside the existing length policy (%s)', async (password, message) => {
        useHostname('app.neryth.com');
        renderPage();
        fillValidCredentials();
        fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        expect(await screen.findByText(message)).toBeInTheDocument();
        expect(mockAuthAPI.login).not.toHaveBeenCalled();
    });

    it('keeps password-manager autocomplete and toggles password visibility without submitting', () => {
        useHostname('app.neryth.com');
        renderPage();
        const password = screen.getByLabelText('Password');
        expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'username');
        expect(password).toHaveAttribute('autocomplete', 'current-password');

        fireEvent.click(screen.getByRole('button', { name: 'Show' }));
        expect(password).toHaveAttribute('type', 'text');
        fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
        expect(password).toHaveAttribute('type', 'password');
        expect(mockAuthAPI.login).not.toHaveBeenCalled();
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

    // Runs last: it initialises i18next for the module.
    it.each([
        ['en', () => en.errors.COMPANY_INACTIVE],
        ['tr', () => tr.errors.COMPANY_INACTIVE],
    ])('shows the inactive-company text with the support address after a correct password (%s)', async (language, expected) => {
        if (!i18next.isInitialized) {
            await i18next.init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, tr: { translation: tr } } });
        }
        await i18next.changeLanguage(language);
        useHostname('app.neryth.com');
        // The 401 handler hands /auth/login errors back untouched, so the page sees the coded body.
        mockAuthAPI.login.mockRejectedValue({
            response: { status: 401, data: { success: false, error: { code: 'COMPANY_INACTIVE', message: 'Company account is inactive' } } },
        });
        renderPage();

        fillValidCredentials();
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(expected());
        expect(alert).toHaveTextContent('support.neryth@gmail.com');
        expect(within(alert).getByRole('link')).toHaveAttribute('href', expect.stringMatching(/^mailto:support\.neryth@gmail\.com\?subject=/));
        await i18next.changeLanguage('en');
    });
});
