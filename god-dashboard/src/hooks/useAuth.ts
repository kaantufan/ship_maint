import { useMutation } from '@tanstack/react-query';
import api from '@/api/client';
import { useAuthStore } from '@/stores/authStore';

export function useLogin() {
  const login = useAuthStore((s) => s.login);
  return useMutation({
    mutationFn: async (credentials: { email: string; password: string }) => {
      const { data } = await api.post('/auth/admin/login', credentials);
      return data;
    },
    onSuccess: (response) => {
      login(response.data.token, response.data.user);
    },
  });
}
