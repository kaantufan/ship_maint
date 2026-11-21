import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import api from '@/api/client';
import Login from '@/pages/Login';
import { useAuthStore } from '@/stores/authStore';
import { adminUser, renderAt, signIn } from '@/test/render';

const post = vi.spyOn(api, 'post');

afterEach(() => {
  post.mockReset();
  useAuthStore.getState().logout();
});

const session = (over: Record<string, unknown> = {}) => ({
  data: { data: { accessToken: 'tok', user: adminUser, ...over } },
});

async function submitPassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Email'), 'root@example.test');
  await user.type(screen.getByLabelText('Password'), 'hunter2');
  await user.click(screen.getByRole('button', { name: 'Access Dashboard' }));
}

describe('Login page', () => {
  it('signs in with email and password and navigates home', async () => {
    post.mockResolvedValueOnce(session());
    const user = userEvent.setup();
    renderAt(<Login />, { route: '/login', path: '/login' });

    await submitPassword(user);

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/'));
    expect(post).toHaveBeenCalledWith('/auth/admin/login', { email: 'root@example.test', password: 'hunter2' });
    expect(useAuthStore.getState().token).toBe('tok');
  });

  it('redirects an already-authenticated admin without rendering the form', async () => {
    signIn();
    renderAt(<Login />, { route: '/login', path: '/login' });

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/'));
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
  });

  it('shows the server message when the password step fails', async () => {
    post.mockRejectedValueOnce(new Error('Invalid credentials'));
    const user = userEvent.setup();
    renderAt(<Login />, { route: '/login', path: '/login' });

    await submitPassword(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid credentials');
    expect(useAuthStore.getState().token).toBeNull();
  });

  it('falls back to a generic message when the error has none', async () => {
    post.mockRejectedValueOnce(new Error(''));
    const user = userEvent.setup();
    renderAt(<Login />, { route: '/login', path: '/login' });

    await submitPassword(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('Login failed. Please try again.');
  });

  it('refuses a password-only session that still needs authenticator enrollment', async () => {
    post.mockResolvedValueOnce(session({ mfaSetupRequired: true }));
    const user = userEvent.setup();
    renderAt(<Login />, { route: '/login', path: '/login' });

    await submitPassword(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('Set up an authenticator app');
    expect(useAuthStore.getState().token).toBeNull();
  });

  it('refuses roles other than PLATFORM_ADMIN', async () => {
    post.mockResolvedValueOnce(session({ user: { ...adminUser, role: 'PLATFORM_SUPPORT' } }));
    const user = userEvent.setup();
    renderAt(<Login />, { route: '/login', path: '/login' });

    await submitPassword(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('requires the PLATFORM_ADMIN role');
    expect(useAuthStore.getState().token).toBeNull();
  });

  describe('MFA step', () => {
    async function reachTotpStep(user: ReturnType<typeof userEvent.setup>) {
      post.mockResolvedValueOnce({ data: { data: { mfaRequired: true, challengeToken: 'challenge-1' } } });
      renderAt(<Login />, { route: '/login', path: '/login' });
      await submitPassword(user);
      return screen.findByLabelText('Authenticator code');
    }

    it('asks for the authenticator code, keeps only digits, and verifies a full code', async () => {
      const user = userEvent.setup();
      const code = await reachTotpStep(user);
      const verify = screen.getByRole('button', { name: 'Verify' });
      expect(verify).toBeDisabled();

      await user.type(code, '12a3-45');
      expect(code).toHaveValue('12345');
      expect(verify).toBeDisabled();

      post.mockResolvedValueOnce(session());
      await user.type(code, '6');
      expect(verify).toBeEnabled();
      await user.click(verify);

      await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/'));
      expect(post).toHaveBeenLastCalledWith('/auth/admin/login/totp', {
        challengeToken: 'challenge-1',
        totpCode: '123456',
      });
      expect(useAuthStore.getState().token).toBe('tok');
    });

    it('keeps the code form after a wrong code and shows the server message', async () => {
      const user = userEvent.setup();
      const code = await reachTotpStep(user);

      post.mockRejectedValueOnce(
        Object.assign(new Error('Invalid code'), { response: { data: { error: { code: 'ADMIN_TOTP_INVALID' } } } }),
      );
      await user.type(code, '000000');
      await user.click(screen.getByRole('button', { name: 'Verify' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Invalid code');
      expect(screen.getByLabelText('Authenticator code')).toHaveValue('000000');
    });

    it('returns to the password step when the challenge is spent', async () => {
      const user = userEvent.setup();
      const code = await reachTotpStep(user);

      post.mockRejectedValueOnce(
        Object.assign(new Error('Challenge expired'), {
          response: { data: { error: { code: 'ADMIN_MFA_CHALLENGE_INVALID' } } },
        }),
      );
      await user.type(code, '123456');
      await user.click(screen.getByRole('button', { name: 'Verify' }));

      expect(await screen.findByLabelText('Email')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('Challenge expired');
    });

    it('clears the previous verification error when the password step is submitted again', async () => {
      const user = userEvent.setup();
      const code = await reachTotpStep(user);
      post.mockRejectedValueOnce(
        Object.assign(new Error('Challenge expired'), {
          response: { data: { error: { code: 'ADMIN_MFA_CHALLENGE_INVALID' } } },
        }),
      );
      await user.type(code, '123456');
      await user.click(screen.getByRole('button', { name: 'Verify' }));
      await screen.findByLabelText('Email');

      post.mockResolvedValueOnce(session());
      await user.click(screen.getByRole('button', { name: 'Access Dashboard' }));

      await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/'));
    });
  });
});
