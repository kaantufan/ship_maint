import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';

const { mockAuthAPI } = vi.hoisted(() => ({
    mockAuthAPI: { verifyEmail: vi.fn(), setPassword: vi.fn(), confirmEmailChange: vi.fn(), resendVerification: vi.fn() },
}));
vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/LanguageSelector', () => ({ default: () => <div data-testid="language-selector" /> }));
vi.mock('../components/PublicTurnstile', () => ({ default: () => <div data-testid="turnstile" /> }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import VerifyEmailResult from './VerifyEmailResult';

function renderPage(path = '/verify-email?token=one-time-token', strict = false) {
    const page = <MemoryRouter initialEntries={[path]}><VerifyEmailResult /></MemoryRouter>;
    return render(strict ? <StrictMode>{page}</StrictMode> : page);
}

describe('VerifyEmailResult', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthAPI.verifyEmail.mockResolvedValue({ success: true, active: true });
        mockAuthAPI.setPassword.mockResolvedValue({ success: true });
        mockAuthAPI.confirmEmailChange.mockResolvedValue({ success: true });
        mockAuthAPI.resendVerification.mockResolvedValue({ success: true, data: { status: 'QUEUED_IF_ELIGIBLE' } });
    });

    afterEach(() => vi.unstubAllEnvs());

    it('consumes a self-registration token once and renders the active evaluation result', async () => {
        renderPage('/verify-email?token=one-time-token', true);

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.successTitle' })).toBeInTheDocument();
        expect(mockAuthAPI.verifyEmail).toHaveBeenCalledTimes(1);
        expect(mockAuthAPI.verifyEmail).toHaveBeenCalledWith('one-time-token');
        expect(screen.getByRole('link', { name: 'auth.verifyEmail.goToLogin' })).toHaveAttribute('href', '/login');
    });

    it('shows a pending administrator approval result without claiming that the evaluation started', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            active: false,
            status: 'PENDING_ADMIN_APPROVAL',
        });

        renderPage('/verify-email?token=pending-approval-token');

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.pendingApprovalTitle' })).toBeInTheDocument();
        expect(screen.getByText('verifyEmailResult.pendingApprovalBody')).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'verifyEmailResult.successTitle' })).not.toBeInTheDocument();
        expect(screen.queryByLabelText('auth.verifyEmail.newPassword')).not.toBeInTheDocument();
    });

    it('tells an open-sign-up owner the workspace is ready, with a primary sign-in link and no approval wording', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            active: true,
            registrationOutcome: 'ACTIVE',
        });

        renderPage('/verify-email?token=open-token');

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.readyTitle' })).toBeInTheDocument();
        expect(screen.getByText('verifyEmailResult.readyBody')).toBeInTheDocument();
        const signIn = screen.getByRole('link', { name: 'verifyEmailResult.readyAction' });
        expect(signIn).toHaveAttribute('href', '/login');
        expect(signIn).toHaveClass('btn-accent');
        expect(document.body).not.toHaveTextContent(/pendingApproval/);
    });

    it('lets registrationOutcome win over the legacy flags in both directions', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            active: false,
            status: 'PENDING_ADMIN_APPROVAL',
            registrationOutcome: 'ACTIVE',
        });
        const { unmount } = renderPage('/verify-email?token=a');
        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.readyTitle' })).toBeInTheDocument();
        unmount();

        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            active: true,
            registrationOutcome: 'PENDING_ADMIN_APPROVAL',
        });
        renderPage('/verify-email?token=b');
        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.pendingApprovalTitle' })).toBeInTheDocument();
    });

    it('ignores an unknown registrationOutcome and keeps the legacy behaviour', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({ success: true, active: true, registrationOutcome: 'SOMETHING_NEW' });

        renderPage('/verify-email?token=future-token');

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.successTitle' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'verifyEmailResult.readyTitle' })).not.toBeInTheDocument();
    });

    it('offers a working resend path instead of dead-ending an expired verification link', async () => {
        mockAuthAPI.verifyEmail.mockRejectedValue({
            response: { data: { error: { code: 'VERIFICATION_TOKEN_EXPIRED' } } },
        });
        renderPage('/verify-email?token=expired-token');

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.expiredTitle' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'verifyEmailResult.resendTitle' })).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('register.email'), { target: { value: 'Owner@Example.com' } });
        fireEvent.change(screen.getByLabelText('register.subdomain'), { target: { value: 'Pilot-Co' } });
        fireEvent.click(screen.getByRole('button', { name: 'verifyEmailResult.resendAction' }));

        await waitFor(() => expect(mockAuthAPI.resendVerification).toHaveBeenCalledWith({
            email: 'Owner@Example.com',
            subdomain: 'pilot-co',
            turnstileToken: '',
        }));
        // The confirmation must stay conditional so it never confirms that the
        // workspace or address actually exists.
        expect(await screen.findByText('verifyEmailResult.resendQueued')).toBeInTheDocument();
    });

    it('words a used-or-expired link as recoverable and offers sign-in and a new link', async () => {
        mockAuthAPI.verifyEmail.mockRejectedValue({
            response: { data: { error: { code: 'VERIFICATION_TOKEN_INVALID_OR_EXPIRED' } } },
        });
        renderPage('/verify-email?token=second-click');

        expect(await screen.findByText('verifyEmailResult.linkUsedOrExpiredBody')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'auth.verifyEmail.goToLogin' })).toHaveAttribute('href', '/login');
        expect(screen.getByRole('heading', { name: 'verifyEmailResult.resendTitle' })).toBeInTheDocument();
    });

    it('keeps an already-used link pointed at sign-in rather than offering a resend', async () => {
        mockAuthAPI.verifyEmail.mockRejectedValue({
            response: { data: { error: { code: 'VERIFICATION_TOKEN_ALREADY_USED' } } },
        });
        renderPage('/verify-email?token=used-token');

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.alreadyUsedTitle' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'verifyEmailResult.resendTitle' })).not.toBeInTheDocument();
    });

    it('removes the bearer token from browser history before displaying a result', async () => {
        window.history.replaceState({}, '', '/verify-email?token=browser-secret');
        render(<BrowserRouter><VerifyEmailResult /></BrowserRouter>);

        await screen.findByRole('heading', { name: 'verifyEmailResult.successTitle' });
        await waitFor(() => expect(window.location.search).toBe(''));
        expect(document.body.innerHTML).not.toContain('browser-secret');
    });

    it('preserves invitation setup by exchanging the one-time setup token for a password', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            setupToken: 'one-time-setup-token-with-sufficient-length',
            expiresIn: 900,
        });
        renderPage();

        expect(await screen.findByRole('heading', { name: 'auth.verifyEmail.passwordTitle' })).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.newPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.confirmPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.verifyEmail.completeSetup' }));

        await waitFor(() => expect(mockAuthAPI.setPassword).toHaveBeenCalledWith(
            'one-time-setup-token-with-sufficient-length',
            'StrongPass123',
        ));
        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.successTitle' })).toBeInTheDocument();
        expect(document.body.innerHTML).not.toContain('one-time-setup-token-with-sufficient-length');
    });

    it('keeps invitation setup retryable after a non-terminal password API failure', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            setupToken: 'retryable-setup-token-with-sufficient-length',
            expiresIn: 900,
        });
        mockAuthAPI.setPassword.mockRejectedValue({
            response: { data: { error: { code: 'INTERNAL', message: 'Sensitive infrastructure detail' } } },
        });
        renderPage();

        await screen.findByRole('heading', { name: 'auth.verifyEmail.passwordTitle' });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.newPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.confirmPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.verifyEmail.completeSetup' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('auth.verifyEmail.setupFailed');
        expect(screen.getByRole('heading', { name: 'auth.verifyEmail.passwordTitle' })).toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('Sensitive infrastructure detail');
    });

    it('rejects malformed resend input and requires Turnstile when configured', async () => {
        mockAuthAPI.verifyEmail.mockRejectedValue({
            response: { data: { error: { code: 'VERIFICATION_TOKEN_EXPIRED' } } },
        });
        vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'public-site-key');
        renderPage('/verify-email?token=expired-token');
        await screen.findByRole('heading', { name: 'verifyEmailResult.resendTitle' });

        fireEvent.click(screen.getByRole('button', { name: 'verifyEmailResult.resendAction' }));
        expect(screen.getByRole('alert')).toHaveTextContent('register.requiredFields');

        fireEvent.change(screen.getByLabelText('register.email'), { target: { value: 'not-an-email' } });
        fireEvent.change(screen.getByLabelText('register.subdomain'), { target: { value: 'valid-workspace' } });
        fireEvent.click(screen.getByRole('button', { name: 'verifyEmailResult.resendAction' }));
        expect(screen.getByRole('alert')).toHaveTextContent('register.emailInvalid');

        fireEvent.change(screen.getByLabelText('register.email'), { target: { value: 'owner@example.com' } });
        fireEvent.change(screen.getByLabelText('register.subdomain'), { target: { value: 'bad_workspace' } });
        fireEvent.click(screen.getByRole('button', { name: 'verifyEmailResult.resendAction' }));
        expect(screen.getByRole('alert')).toHaveTextContent('register.subdomainPattern');

        fireEvent.change(screen.getByLabelText('register.subdomain'), { target: { value: 'valid-workspace' } });
        fireEvent.click(screen.getByRole('button', { name: 'verifyEmailResult.resendAction' }));
        expect(screen.getByRole('alert')).toHaveTextContent('register.captchaRequired');
        expect(mockAuthAPI.resendVerification).not.toHaveBeenCalled();
    });

    it('keeps resend retryable and resets its challenge after a generic failure', async () => {
        mockAuthAPI.verifyEmail.mockRejectedValue({
            response: { data: { error: { code: 'VERIFICATION_TOKEN_EXPIRED' } } },
        });
        mockAuthAPI.resendVerification.mockRejectedValue(new Error('provider unavailable'));
        renderPage('/verify-email?token=expired-token');
        await screen.findByRole('heading', { name: 'verifyEmailResult.resendTitle' });
        fireEvent.change(screen.getByLabelText('register.email'), { target: { value: 'owner@example.com' } });
        fireEvent.change(screen.getByLabelText('register.subdomain'), { target: { value: 'valid-workspace' } });
        fireEvent.click(screen.getByRole('button', { name: 'verifyEmailResult.resendAction' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('verifyEmailResult.resendFailed');
        expect(screen.getByRole('button', { name: 'verifyEmailResult.resendAction' })).toBeEnabled();
    });

    it.each([
        ['short', 'short', 'auth.passwordPolicy'],
        ['StrongPass123', 'StrongPass124', 'auth.verifyEmail.passwordsDoNotMatch'],
    ])('validates invitation passwords before submitting (%s)', async (password, confirmation, message) => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            setupToken: 'validation-setup-token-with-sufficient-length',
            expiresIn: 900,
        });
        renderPage();
        await screen.findByRole('heading', { name: 'auth.verifyEmail.passwordTitle' });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.newPassword'), { target: { value: password } });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.confirmPassword'), { target: { value: confirmation } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.verifyEmail.completeSetup' }));
        expect(screen.getByRole('alert')).toHaveTextContent(message);
        expect(mockAuthAPI.setPassword).not.toHaveBeenCalled();
    });

    it('fails closed on a malformed setup response and a false setup result', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValueOnce({ success: true, setupToken: 'too-short' });
        const first = renderPage('/verify-email?token=malformed');
        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.unavailableTitle' })).toBeInTheDocument();
        first.unmount();

        mockAuthAPI.verifyEmail.mockResolvedValueOnce({
            success: true,
            setupToken: 'false-result-token-with-sufficient-length',
            expiresIn: Number.NaN,
        });
        mockAuthAPI.setPassword.mockResolvedValueOnce({ success: false });
        renderPage('/verify-email?token=false-result');
        await screen.findByRole('heading', { name: 'auth.verifyEmail.passwordTitle' });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.newPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.confirmPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.verifyEmail.completeSetup' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('auth.verifyEmail.setupFailed');
    });

    it('treats an already-consumed setup token as successful without exposing it', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            setupToken: 'already-set-token-with-sufficient-length',
            expiresIn: 900,
        });
        mockAuthAPI.setPassword.mockRejectedValue({ response: { data: { error: { code: 'ALREADY_SET' } } } });
        renderPage();
        await screen.findByRole('heading', { name: 'auth.verifyEmail.passwordTitle' });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.newPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.confirmPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.verifyEmail.completeSetup' }));
        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.successTitle' })).toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('already-set-token-with-sufficient-length');
    });

    it('expires a short-lived setup token and clears the password form', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            setupToken: 'short-lived-token-with-sufficient-length',
            expiresIn: 0.05,
        });
        renderPage();
        expect(await screen.findByRole('heading', { name: 'auth.verifyEmail.passwordTitle' })).toBeInTheDocument();
        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.expiredTitle' }, { timeout: 1_000 })).toBeInTheDocument();
        expect(screen.queryByLabelText('auth.verifyEmail.newPassword')).not.toBeInTheDocument();
    });

    it('rejects a success envelope that explicitly reports failure', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({ success: false });
        renderPage();
        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.unavailableTitle' })).toBeInTheDocument();
    });

    it('treats an invalid invitation setup token as terminal without retrying the secret', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            setupToken: 'expired-setup-token-with-sufficient-length',
            expiresIn: 900,
        });
        mockAuthAPI.setPassword.mockRejectedValue({
            response: { data: { error: { code: 'INVALID_TOKEN', message: 'Sensitive token detail' } } },
        });
        renderPage();

        await screen.findByRole('heading', { name: 'auth.verifyEmail.passwordTitle' });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.newPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.change(screen.getByLabelText('auth.verifyEmail.confirmPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.click(screen.getByRole('button', { name: 'auth.verifyEmail.completeSetup' }));

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.expiredTitle' })).toBeInTheDocument();
        expect(screen.queryByLabelText('auth.verifyEmail.newPassword')).not.toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('Sensitive token detail');
    });

    it('routes email-change purpose through its dedicated API without invoking account verification', async () => {
        renderPage('/verify-email?purpose=email-change&token=email-change-secret');

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.successTitle' })).toBeInTheDocument();
        expect(mockAuthAPI.confirmEmailChange).toHaveBeenCalledWith('email-change-secret');
        expect(mockAuthAPI.verifyEmail).not.toHaveBeenCalled();
    });

    it.each([
        ['VERIFICATION_TOKEN_EXPIRED', 'verifyEmailResult.expiredTitle'],
        ['VERIFICATION_TOKEN_ALREADY_USED', 'verifyEmailResult.alreadyUsedTitle'],
        ['VERIFICATION_TOKEN_INVALID_OR_EXPIRED', 'verifyEmailResult.linkUsedOrExpiredTitle'],
        ['SOMETHING_ELSE', 'verifyEmailResult.unavailableTitle'],
    ])('maps %s to a truthful non-sensitive terminal state', async (code, title) => {
        mockAuthAPI.verifyEmail.mockRejectedValue({ response: { data: { error: { code, message: 'Sensitive provider detail' } } } });
        renderPage();

        expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
        expect(document.body).not.toHaveTextContent('Sensitive provider detail');
    });

    it('fails closed without a token and never calls the API', async () => {
        renderPage('/verify-email');

        expect(await screen.findByRole('heading', { name: 'verifyEmailResult.unavailableTitle' })).toBeInTheDocument();
        expect(mockAuthAPI.verifyEmail).not.toHaveBeenCalled();
    });
});
