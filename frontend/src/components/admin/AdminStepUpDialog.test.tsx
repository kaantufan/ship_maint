import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAdminStore } from '../../store/adminStore';

const mocks = vi.hoisted(() => ({
    stepUpTotp: vi.fn(),
    prompt: null as null | (() => Promise<boolean>),
}));

vi.mock('../../services/adminApi', () => ({
    adminSecurityAPI: { stepUpTotp: mocks.stepUpTotp },
    adminErrorMessage: (error: { response?: { data?: { error?: { code?: string } } } }, t: (key: string) => string, fallback: string) =>
        error.response?.data?.error?.code === 'ADMIN_TOTP_INVALID' ? t('admin.login.errors.authenticatorFailed') : fallback,
    registerAdminStepUpPrompt: (prompt: () => Promise<boolean>) => {
        mocks.prompt = prompt;
        return () => { if (mocks.prompt === prompt) mocks.prompt = null; };
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, options?: object) => (options ? `${key} ${JSON.stringify(options)}` : key) }),
    initReactI18next: { type: '3rdParty', init: () => undefined },
}));

import AdminStepUpDialog from './AdminStepUpDialog';

function openPrompt(): Promise<boolean> {
    let pending!: Promise<boolean>;
    act(() => { pending = mocks.prompt!(); });
    return pending;
}

beforeEach(() => {
    vi.clearAllMocks();
    useAdminStore.setState({ adminToken: 'session-token', adminAuthLevel: 'PASSWORD_TOTP' });
});

describe('AdminStepUpDialog', () => {
    it('stores the token the server returns and confirms the prompt', async () => {
        mocks.stepUpTotp.mockResolvedValueOnce({ accessToken: 'stepped-up-token', stepUpAt: '2026-12-15T00:00:00.000Z' });
        render(<AdminStepUpDialog />);
        const pending = openPrompt();

        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveAttribute('aria-labelledby', 'admin-step-up-title');
        const input = screen.getByLabelText('admin.login.authenticatorCode');
        expect(input).toHaveFocus();
        fireEvent.change(input, { target: { value: '12a3456' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.stepUp.confirm' }));

        await expect(pending).resolves.toBe(true);
        expect(mocks.stepUpTotp).toHaveBeenCalledWith('123456');
        expect(useAdminStore.getState().adminToken).toBe('stepped-up-token');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('keeps the dialog open on a wrong code and does not confirm or change the token', async () => {
        mocks.stepUpTotp.mockRejectedValueOnce({ response: { status: 401, data: { error: { code: 'ADMIN_TOTP_INVALID' } } } });
        render(<AdminStepUpDialog />);
        const pending = openPrompt();
        const settled = vi.fn();
        void pending.then(settled);

        fireEvent.change(await screen.findByLabelText('admin.login.authenticatorCode'), { target: { value: '000000' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.stepUp.confirm' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('admin.login.errors.authenticatorFailed');
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByLabelText('admin.login.authenticatorCode')).toHaveValue('');
        expect(settled).not.toHaveBeenCalled();
        expect(useAdminStore.getState().adminToken).toBe('session-token');
    });

    const submitRejected = async (rejection: unknown) => {
        mocks.stepUpTotp.mockRejectedValueOnce(rejection);
        render(<AdminStepUpDialog />);
        const pending = openPrompt();
        const settled = vi.fn();
        void pending.then(settled);
        fireEvent.change(await screen.findByLabelText('admin.login.authenticatorCode'), { target: { value: '000000' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.stepUp.confirm' }));
        return { pending, settled };
    };

    it.each([
        ['a short retry as whole minutes', 4 * 60_000 + 1, 'admin.stepUp.retryInMinutes {"minutes":5}'],
        ['the end of the daily cap as minutes', 30_000, 'admin.stepUp.retryInMinutes {"minutes":1}'],
        ['the 24-hour cap as a daily limit, not a countdown', 23 * 60 * 60_000, 'admin.stepUp.dailyLimit'],
    ])('on 429 shows %s and keeps the dialog and session', async (_label, retryAfterMs, message) => {
        const { settled } = await submitRejected({
            response: { status: 429, data: { error: { code: 'ADMIN_MFA_RATE_LIMITED' }, retryAfterMs } },
        });

        expect(await screen.findByRole('alert')).toHaveTextContent(message);
        expect(screen.getByRole('alert')).not.toHaveTextContent(String(retryAfterMs));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByLabelText('admin.login.authenticatorCode')).toHaveValue('');
        expect(settled).not.toHaveBeenCalled();
        expect(useAdminStore.getState().adminToken).toBe('session-token');
    });

    it('on 503 says to try again later and keeps the dialog and session', async () => {
        const { settled } = await submitRejected({
            response: { status: 503, data: { error: { code: 'ADMIN_AUTH_UNAVAILABLE' } } },
        });

        expect(await screen.findByRole('alert')).toHaveTextContent('admin.stepUp.unavailable');
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(settled).not.toHaveBeenCalled();
        expect(useAdminStore.getState().adminToken).toBe('session-token');
    });

    it('closes without confirming when the server ended the session, so the blocked call is not re-sent', async () => {
        const { pending } = await submitRejected({
            response: { status: 401, data: { error: { code: 'ADMIN_MFA_SESSION_ENDED' } } },
        });

        await expect(pending).resolves.toBe(false);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(mocks.stepUpTotp).toHaveBeenCalledTimes(1);
    });

    it('resolves false when the admin cancels with Escape', async () => {
        render(<AdminStepUpDialog />);
        const pending = openPrompt();
        await screen.findByRole('dialog');

        fireEvent.keyDown(document, { key: 'Escape' });

        await expect(pending).resolves.toBe(false);
        expect(mocks.stepUpTotp).not.toHaveBeenCalled();
    });

    it('resolves false and unregisters when the layout unmounts', async () => {
        const { unmount } = render(<AdminStepUpDialog />);
        const pending = openPrompt();
        unmount();
        await expect(pending).resolves.toBe(false);
        expect(mocks.prompt).toBeNull();
    });
});
