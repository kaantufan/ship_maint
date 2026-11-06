import { useMutation } from '@tanstack/react-query';
import api from '@/api/client';
import { useAuthStore } from '@/stores/authStore';
import type { AdminUser } from '@/types/api';

type AdminSession = { accessToken: string; user: AdminUser; mfaSetupRequired?: boolean };
export type LoginResult = (AdminSession & { mfaRequired?: false }) | { mfaRequired: true; challengeToken: string };

// The control plane refuses password-only sessions, so enrollment must happen in the admin console first.
function startSession(login: (token: string, admin: AdminUser) => void, session: AdminSession) {
  if (session.mfaSetupRequired) {
    throw new Error('Set up an authenticator app in the admin console before using the god dashboard.');
  }
  // Mirrors requirePlatformAdmin on /admin/god; other roles would only see failed requests.
  if (session.user.role !== 'PLATFORM_ADMIN') {
    throw new Error('The god dashboard requires the PLATFORM_ADMIN role.');
  }
  login(session.accessToken, session.user);
}

export function useLogin() {
  const login = useAuthStore((s) => s.login);
  return useMutation({
    mutationFn: async (credentials: { email: string; password: string }) => {
      const { data } = await api.post('/auth/admin/login', credentials);
      const result = data.data as LoginResult;
      if (!result.mfaRequired) startSession(login, result);
      return result;
    },
  });
}

export function useVerifyTotp() {
  const login = useAuthStore((s) => s.login);
  return useMutation({
    mutationFn: async (input: { challengeToken: string; totpCode: string }) => {
      const { data } = await api.post('/auth/admin/login/totp', input);
      startSession(login, data.data as AdminSession);
    },
  });
}
