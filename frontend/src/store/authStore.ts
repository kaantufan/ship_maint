import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type UserRole = 'SYSTEM_ADMIN' | 'PERSONNEL';
type PersonnelRank = 'CHIEF_ENGINEER' | 'SECOND_ENGINEER' | 'THIRD_ENGINEER' | 'ETO' | 'JUNIOR_ENGINEER';

interface User {
    id: string;
    email: string;
    name: string;
    role: UserRole;
    rank?: PersonnelRank | null;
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
                localStorage.setItem('token', token);
                set({ token, user, isAuthenticated: true });
            },

            logout: () => {
                localStorage.removeItem('token');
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
    if (user.role === 'PERSONNEL' && user.rank === 'CHIEF_ENGINEER') return true;
    return false;
};

export const getRankDisplayName = (rank: PersonnelRank | null | undefined): string => {
    if (!rank) return '';
    const names: Record<PersonnelRank, string> = {
        CHIEF_ENGINEER: 'Chief Engineer',
        SECOND_ENGINEER: '2nd Engineer',
        THIRD_ENGINEER: '3rd Engineer',
        ETO: 'Electro-Technical Officer',
        JUNIOR_ENGINEER: 'Junior Engineer'
    };
    return names[rank] || rank;
};
