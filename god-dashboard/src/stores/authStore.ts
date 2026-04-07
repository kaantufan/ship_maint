import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AdminUser } from '@/types/api';

interface AuthState {
  token: string | null;
  adminUser: AdminUser | null;
  login: (token: string, admin: AdminUser) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      adminUser: null,
      login: (token, adminUser) => set({ token, adminUser }),
      logout: () => set({ token: null, adminUser: null }),
    }),
    {
      name: 'god-auth-storage',
    }
  )
);

// Derived selector — no separate boolean to get out of sync
export const selectIsAuthenticated = (s: AuthState) => !!s.token && !!s.adminUser;
