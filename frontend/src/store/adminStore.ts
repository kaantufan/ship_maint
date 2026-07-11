import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface AdminUser {
    id: string;
    email: string;
    name: string;
    role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';
}

interface ImpersonationState {
    isImpersonating: boolean;
    originalAdminToken: string | null;
    impersonatedCompanyName: string | null;
}

interface AdminState {
    adminToken: string | null;
    adminUser: AdminUser | null;
    isAdminAuthenticated: boolean;
    impersonation: ImpersonationState;
    adminLogin: (token: string, admin: AdminUser) => void;
    adminLogout: () => void;
    startImpersonation: (token: string, companyName: string) => void;
    stopImpersonation: () => void;
}

export const useAdminStore = create<AdminState>()(
    persist(
        (set, get) => ({
            adminToken: null,
            adminUser: null,
            isAdminAuthenticated: false,
            impersonation: {
                isImpersonating: false,
                originalAdminToken: null,
                impersonatedCompanyName: null
            },

            adminLogin: (token, admin) => {
                set({ adminToken: token, adminUser: admin, isAdminAuthenticated: true });
            },

            adminLogout: () => {
                set({
                    adminToken: null,
                    adminUser: null,
                    isAdminAuthenticated: false,
                    impersonation: {
                        isImpersonating: false,
                        originalAdminToken: null,
                        impersonatedCompanyName: null
                    }
                });
            },

            startImpersonation: (_token, companyName) => {
                const currentToken = get().adminToken;
                set({
                    impersonation: {
                        isImpersonating: true,
                        originalAdminToken: currentToken,
                        impersonatedCompanyName: companyName
                    }
                });
                // The impersonation token is stored in authStore for tenant-side usage
            },

            stopImpersonation: () => {
                set({
                    impersonation: {
                        isImpersonating: false,
                        originalAdminToken: null,
                        impersonatedCompanyName: null
                    }
                });
            }
        }),
        {
            name: 'admin-storage',
            // SECURITY: Only persist non-sensitive state.
            // Tokens and impersonation state are kept in memory only.
            // Admin must re-authenticate after page refresh.
            storage: {
                getItem: (name) => {
                    const str = sessionStorage.getItem(name);
                    return str ? JSON.parse(str) : null;
                },
                setItem: (name, value) => {
                    sessionStorage.setItem(name, JSON.stringify(value));
                },
                removeItem: (name) => {
                    sessionStorage.removeItem(name);
                },
            },
            // The admin access token is intentionally memory-only. Persisting a
            // bearer credential in sessionStorage still exposes it to every
            // script running in the origin and also creates stale-session drift.
            // A full page refresh must require a fresh platform-admin login.
            partialize: () => ({} as unknown as AdminState)
        }
    )
);

// Helper
export const isPlatformAdmin = (admin: AdminUser | null): boolean => {
    return admin?.role === 'PLATFORM_ADMIN';
};
