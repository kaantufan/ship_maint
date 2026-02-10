import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type UserRole = 'SYSTEM_ADMIN' | 'PERSONNEL';

interface RankInfo {
    id: string;
    name: string;
    level: number;
    canApprove: boolean;
    department?: string;
    permissions?: string[];
}

interface User {
    id: string;
    email: string;
    name: string;
    role: UserRole;
    rankId?: string | null;
    rank?: RankInfo | null;
    companyId: string;
    companyName: string;
}

interface AuthState {
    token: string | null;
    user: User | null;
    isAuthenticated: boolean;
    login: (token: string, user: User) => void;
    logout: () => void;
    updateUser: (user: Partial<User>) => void;
}

export const useAuthStore = create<AuthState>()(
    persist(
        (set) => ({
            token: null,
            user: null,
            isAuthenticated: false,

            login: (token, user) => {
                set({ token, user, isAuthenticated: true });
            },

            logout: () => {
                set({ token: null, user: null, isAuthenticated: false });
            },

            updateUser: (userData) => {
                set((state) => ({
                    user: state.user ? { ...state.user, ...userData } : null
                }));
            }
        }),
        {
            name: 'auth-storage',
            partialize: (state) => ({ token: state.token, user: state.user, isAuthenticated: state.isAuthenticated })
        }
    )
);

// Helper functions
export const isAdmin = (user: User | null): boolean => {
    return user?.role === 'SYSTEM_ADMIN';
};

export const canApprove = (user: User | null): boolean => {
    if (!user) return false;
    if (user.role === 'SYSTEM_ADMIN') return true;
    if (user.rank?.canApprove) return true;
    return false;
};

export const getRankDisplayName = (rank: RankInfo | string | null | undefined): string => {
    if (!rank) return '';
    if (typeof rank === 'string') return rank;
    return rank.name || '';
};

export const hasPermission = (user: User | null, permission: string): boolean => {
    if (!user) return false;
    if (user.role === 'SYSTEM_ADMIN') return true;
    if (user.rank?.permissions?.includes(permission)) return true;
    return false;
};
