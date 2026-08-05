import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const { mockAuthAPI } = vi.hoisted(() => ({
    mockAuthAPI: {
        resetPassword: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/AuthTip', () => ({ default: () => <div data-testid="auth-tip" /> }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));
vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: any) => (
            <div {...props}>{children}</div>
        ),
    },
}));

const translations: Record<string, string> = {
    'auth_resetPassword_noToken': 'No reset token was provided.',
    'auth_resetPassword_invalidLink': 'This password reset link is invalid.',
    'forgotPassword.backToLogin': 'Back to login',
    'auth_resetPassword_successTitle': 'Password reset complete',
    'auth_resetPassword_redirecting': 'Redirecting to login...',
    'auth_resetPassword_title': 'Reset your password',
    'auth_resetPassword_subtitle': 'Choose a new password.',
    'account.newPassword': 'New password',
    'account.confirmPassword': 'Confirm password',
    'auth.passwordRequired': 'Password is required.',
    'auth.passwordPolicy': 'Password must be 8-128 characters with uppercase, lowercase, and a number',
    'register.confirmRequired': 'Confirm your new password.',
    'register.passwordsDoNotMatch': 'Passwords do not match.',
    'auth_resetPassword_resetting': 'Resetting password...',
    'auth.resetPassword': 'Reset password',
    'auth_resetPassword_failed': 'Password reset failed.',
    'auth_resetPassword_linkExpired': 'This password reset link is invalid, expired, or has already been used.',
    'auth_resetPassword_rateLimited': 'Too many attempts. Please try again later.',
    'auth_resetPassword_showNewPassword': 'Show new password',
    'auth_resetPassword_hideNewPassword': 'Hide new password',
    'auth_resetPassword_showConfirmPassword': 'Show confirmation password',
    'auth_resetPassword_hideConfirmPassword': 'Hide confirmation password',
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => translations[key] ?? key }),
}));

import ResetPassword from './ResetPassword';

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderPage() {
    return render(
        <MemoryRouter
            initialEntries={['/reset-password?token=signed-test-token']}
        >
            <Routes>
                <Route path="/reset-password" element={<><ResetPassword /><LocationProbe /></>} />
            </Routes>
        </MemoryRouter>,
    );
}

function fillPasswords(password: string) {
    fireEvent.change(document.querySelector('input[name="newPassword"]')!, { target: { value: password } });
    fireEvent.change(document.querySelector('input[name="confirmPassword"]')!, { target: { value: password } });
}

describe('ResetPassword', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthAPI.resetPassword.mockResolvedValue({ success: true });
    });

    it('blocks a six-character password before calling the API', async () => {
        renderPage();
        fillPasswords('Aa1234');
        fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

        expect(mockAuthAPI.resetPassword).not.toHaveBeenCalled();
        expect(await screen.findByText(
            'Password must be 8-128 characters with uppercase, lowercase, and a number',
        )).toBeInTheDocument();
    });

    it('exposes distinct keyboard-operable visibility controls for both password fields', async () => {
        const user = userEvent.setup();
        renderPage();

        const newPassword = screen.getByLabelText('New password');
        const confirmPassword = screen.getByLabelText('Confirm password');
        const showNewPassword = screen.getByRole('button', { name: 'Show new password' });
        const showConfirmPassword = screen.getByRole('button', { name: 'Show confirmation password' });

        expect(showNewPassword).toHaveAttribute('aria-pressed', 'false');
        expect(showConfirmPassword).toHaveAttribute('aria-pressed', 'false');

        newPassword.focus();
        await user.tab();
        expect(showNewPassword).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(newPassword).toHaveAttribute('type', 'text');
        expect(screen.getByRole('button', { name: 'Hide new password' })).toHaveAttribute('aria-pressed', 'true');

        confirmPassword.focus();
        await user.tab();
        expect(showConfirmPassword).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(confirmPassword).toHaveAttribute('type', 'text');
        expect(screen.getByRole('button', { name: 'Hide confirmation password' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('blocks passwords longer than 128 characters before calling the API', async () => {
        renderPage();
        fillPasswords(`Aa1${'x'.repeat(126)}`);
        fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

        expect(mockAuthAPI.resetPassword).not.toHaveBeenCalled();
        expect(await screen.findByText(/128/)).toBeInTheDocument();
    });

    it('submits a valid password with the captured reset token after URL cleanup', async () => {
        renderPage();
        await waitFor(() => {
            expect(screen.getByTestId('location')).toHaveTextContent(/^\/reset-password$/);
        });
        expect(screen.getByLabelText('New password')).toBeInTheDocument();

        fillPasswords('ValidPass1');
        fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

        await waitFor(() => {
            expect(mockAuthAPI.resetPassword).toHaveBeenCalledWith(
                'signed-test-token',
                'ValidPass1',
            );
        });
        expect(await screen.findByRole('heading', { name: 'Password reset complete' })).toBeInTheDocument();
        expect(screen.queryByText('This password reset link is invalid.')).not.toBeInTheDocument();
    });

    it('renders a terminal error for an invalid or expired reset token', async () => {
        mockAuthAPI.resetPassword.mockRejectedValue({
            response: {
                data: {
                    error: {
                        code: 'RESET_TOKEN_INVALID_OR_EXPIRED',
                        message: 'Reset token invalid',
                    },
                },
            },
        });
        renderPage();
        fillPasswords('ValidPass1');
        fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

        expect(await screen.findByText(
            'This password reset link is invalid, expired, or has already been used.',
        )).toBeInTheDocument();
        expect(document.querySelector('input[name="newPassword"]')).not.toBeInTheDocument();
    });
});
