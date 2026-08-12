import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';

const { mockAuthAPI } = vi.hoisted(() => ({
    mockAuthAPI: {
        verifyEmail: vi.fn(),
        setPassword: vi.fn(),
        confirmEmailChange: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/AuthTip', () => ({ default: () => <div data-testid="auth-tip" /> }));
vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: any) => (
            <div {...props}>{children}</div>
        ),
    },
}));

const translations: Record<string, string> = {
    'auth.verifyEmail.noToken': 'No verification token was provided.',
    'auth.verifyEmail.failedMessage': 'Verification failed. The link may be invalid or expired.',
    'auth.verifyEmail.verifying': 'Verifying your email...',
    'auth.verifyEmail.pleaseWait': 'Please wait a moment.',
    'auth.verifyEmail.successTitle': 'Account Setup Complete',
    'auth.verifyEmail.successDesc': 'Your email is verified and your password is set. You can now sign in.',
    'auth.verifyEmail.emailChangeSuccessTitle': 'Email address changed',
    'auth.verifyEmail.emailChangeSuccessDesc': 'Your new email address is confirmed. Please sign in again.',
    'auth.verifyEmail.goToLogin': 'Go to Login',
    'auth.verifyEmail.failedTitle': 'Verification Failed',
    'auth.verifyEmail.passwordTitle': 'Create Your Password',
    'auth.verifyEmail.passwordDesc': 'This secure link expires in {{minutes}} minutes.',
    'auth.verifyEmail.newPassword': 'New password',
    'auth.verifyEmail.confirmPassword': 'Confirm password',
    'auth.verifyEmail.passwordRequired': 'Enter a new password.',
    'auth.verifyEmail.passwordMinLength': 'Password must be at least 8 characters.',
    'auth.passwordPolicy': 'Password must be 8-128 characters with uppercase, lowercase, and a number.',
    'auth.verifyEmail.confirmRequired': 'Confirm your new password.',
    'auth.verifyEmail.passwordsDoNotMatch': 'Passwords do not match.',
    'auth.verifyEmail.completeSetup': 'Complete Account Setup',
    'auth.verifyEmail.savingPassword': 'Saving your password...',
    'auth.verifyEmail.setupUnavailable': 'Password setup could not start.',
    'auth.verifyEmail.setupExpired': 'This password setup link is invalid or has expired.',
    'auth.verifyEmail.setupFailed': 'We could not set your password. Please try again.',
    'forgotPassword.backToLogin': 'Back to login',
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => {
            const value = translations[key] ?? key;
            return Object.entries(options ?? {}).reduce(
                (copy, [name, replacement]) => copy.replace(`{{${name}}}`, String(replacement)),
                value,
            );
        },
    }),
}));

import EmailVerification from './EmailVerification';

const SETUP_TOKEN = 'setup-token-that-is-long-enough';
const PASSWORD = 'SecurePass123!';

function renderPage(path = '/verify-email?token=email-token', strict = false) {
    const page = (
        <MemoryRouter
            initialEntries={[path]}
        >
            <EmailVerification />
        </MemoryRouter>
    );
    return render(strict ? <StrictMode>{page}</StrictMode> : page);
}

function renderBrowserPage(path = '/verify-email?token=email-token') {
    window.history.replaceState({}, '', path);
    return render(
        <BrowserRouter>
            <EmailVerification />
        </BrowserRouter>,
    );
}

async function reachPasswordForm() {
    expect(await screen.findByRole('heading', { name: 'Create Your Password' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Go to Login' })).not.toBeInTheDocument();
}

async function submitValidPassword() {
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: PASSWORD } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: PASSWORD } });
    await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Complete Account Setup' }));
        await Promise.resolve();
    });
}

describe('EmailVerification onboarding', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.history.replaceState({}, '', '/');
        mockAuthAPI.verifyEmail.mockResolvedValue({
            success: true,
            setupToken: SETUP_TOKEN,
            expiresIn: 1800,
        });
        mockAuthAPI.setPassword.mockResolvedValue({ success: true });
        mockAuthAPI.confirmEmailChange.mockResolvedValue({ success: true });
    });

    it('verifies once, requires password completion, and only then shows login success', async () => {
        renderPage('/verify-email?token=email-token', true);

        await reachPasswordForm();
        expect(mockAuthAPI.verifyEmail).toHaveBeenCalledTimes(1);
        expect(mockAuthAPI.verifyEmail).toHaveBeenCalledWith('email-token');

        await submitValidPassword();

        expect(await screen.findByRole('heading', { name: 'Account Setup Complete' })).toBeInTheDocument();
        expect(mockAuthAPI.setPassword).toHaveBeenCalledWith(SETUP_TOKEN, PASSWORD);
        expect(screen.getByRole('link', { name: 'Go to Login' })).toHaveAttribute('href', '/login');
    });

    it('removes the one-time verification token from browser history without exposing either token', async () => {
        renderBrowserPage('/verify-email?token=email-token');

        await reachPasswordForm();
        await waitFor(() => expect(window.location.search).toBe(''));
        expect(window.location.pathname).toBe('/verify-email');
        expect(document.body.innerHTML).not.toContain('email-token');
        expect(document.body.innerHTML).not.toContain(SETUP_TOKEN);
        expect(mockAuthAPI.verifyEmail).toHaveBeenCalledTimes(1);
    });

    it('shows a terminal localized error when set-password reports an expired structured token', async () => {
        mockAuthAPI.setPassword.mockRejectedValue({
            response: {
                data: {
                    error: { code: 'INVALID_TOKEN', message: 'Setup token is invalid or expired' },
                },
            },
        });
        renderPage();
        await reachPasswordForm();

        await submitValidPassword();

        expect(await screen.findByRole('heading', { name: 'Verification Failed' })).toBeInTheDocument();
        expect(screen.getByText('This password setup link is invalid or has expired.')).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Go to Login' })).not.toBeInTheDocument();
    });

    it('does not verify or expose the password form without a URL token', async () => {
        renderPage('/verify-email');

        expect(await screen.findByRole('heading', { name: 'Verification Failed' })).toBeInTheDocument();
        expect(screen.getByText('No verification token was provided.')).toBeInTheDocument();
        expect(mockAuthAPI.verifyEmail).not.toHaveBeenCalled();
        expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
    });

    it('uses explicit POST confirmation for an email-change link and never calls invitation verification', async () => {
        mockAuthAPI.confirmEmailChange.mockResolvedValue({ success: true, message: 'Email address changed' });
        renderPage('/verify-email?purpose=email-change&token=email-change-token', true);

        expect(await screen.findByRole('heading', { name: 'Email address changed' })).toBeInTheDocument();
        expect(mockAuthAPI.confirmEmailChange).toHaveBeenCalledTimes(1);
        expect(mockAuthAPI.confirmEmailChange).toHaveBeenCalledWith('email-change-token');
        expect(mockAuthAPI.verifyEmail).not.toHaveBeenCalled();
    });

    it('treats an activated self-registration response as terminal success without password setup', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({ success: true, active: true });
        renderPage('/verify-email?token=self-registration-token', true);

        expect(await screen.findByRole('heading', { name: 'Account Setup Complete' })).toBeInTheDocument();
        expect(mockAuthAPI.verifyEmail).toHaveBeenCalledTimes(1);
        expect(mockAuthAPI.setPassword).not.toHaveBeenCalled();
    });

    it('does not claim success when verification returns no setup token', async () => {
        mockAuthAPI.verifyEmail.mockResolvedValue({ success: true, expiresIn: 1800 });
        renderPage();

        expect(await screen.findByRole('heading', { name: 'Verification Failed' })).toBeInTheDocument();
        expect(screen.getByText('Password setup could not start.')).toBeInTheDocument();
        expect(mockAuthAPI.setPassword).not.toHaveBeenCalled();
    });

    it('keeps the password form retryable for a non-terminal set-password failure', async () => {
        mockAuthAPI.setPassword.mockRejectedValue({
            response: { data: { error: { code: 'INTERNAL', message: 'Failed to set password' } } },
        });
        renderPage();
        await reachPasswordForm();

        await submitValidPassword();

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('We could not set your password. Please try again.');
        });
        expect(screen.getByRole('heading', { name: 'Create Your Password' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Go to Login' })).not.toBeInTheDocument();
    });

    it('blocks a weak password before calling the setup API', async () => {
        renderPage();
        await reachPasswordForm();

        fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'Aa1234' } });
        fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Aa1234' } });
        fireEvent.click(screen.getByRole('button', { name: 'Complete Account Setup' }));

        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Password must be 8-128 characters with uppercase, lowercase, and a number.',
        );
        expect(mockAuthAPI.setPassword).not.toHaveBeenCalled();
    });

    it('blocks passwords longer than 128 characters before calling the setup API', async () => {
        renderPage();
        await reachPasswordForm();
        const tooLong = `Aa1${'x'.repeat(126)}`;

        fireEvent.change(screen.getByLabelText('New password'), { target: { value: tooLong } });
        fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: tooLong } });
        fireEvent.click(screen.getByRole('button', { name: 'Complete Account Setup' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('128');
        expect(mockAuthAPI.setPassword).not.toHaveBeenCalled();
    });
});
