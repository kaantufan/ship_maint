import { create } from 'zustand';

export interface AdminUser {
    id: string;
    email: string;
    name: string;
    role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';
    type?: 'admin';
}

export type AdminAuthLevel = 'PASSWORD_TOTP' | 'PASSWORD_WEBAUTHN' | 'RECOVERY';

interface ImpersonationState {
    isImpersonating: boolean;
    impersonatedCompanyName: string | null;
}

interface AdminState {
    adminUser: AdminUser | null;
    adminAuthLevel: AdminAuthLevel | null;
    adminSessionId: string | null;
    isRecoveryRestricted: boolean;
    isAdminAuthenticated: boolean;
    impersonation: ImpersonationState;
    adminLogin: (admin: AdminUser, options?: {
        authLevel?: AdminAuthLevel | null;
        sessionId?: string | null;
        recoveryRestricted?: boolean;
    }) => void;
    adminSyncSession: (payload: Partial<Pick<AdminState, 'adminUser' | 'adminAuthLevel' | 'adminSessionId' | 'isRecoveryRestricted'>>) => void;
    adminLogout: () => void;
    startImpersonation: (companyName: string) => void;
    stopImpersonation: () => void;
}

export const useAdminStore = create<AdminState>()((set, get) => ({
    adminUser: null,
    adminAuthLevel: null,
    adminSessionId: null,
    isRecoveryRestricted: false,
    isAdminAuthenticated: false,
    impersonation: {
        isImpersonating: false,
        impersonatedCompanyName: null
    },

    adminLogin: (admin, options) => {
        set({
            adminUser: admin,
            adminAuthLevel: options?.authLevel ?? get().adminAuthLevel,
            adminSessionId: options?.sessionId ?? get().adminSessionId,
            isRecoveryRestricted: options?.recoveryRestricted ?? false,
            isAdminAuthenticated: true,
        });
    },

    adminSyncSession: (payload) => {
        set((state) => {
            const nextUser = payload.adminUser === undefined ? state.adminUser : payload.adminUser;
            return {
                adminUser: nextUser,
                adminAuthLevel: payload.adminAuthLevel === undefined ? state.adminAuthLevel : payload.adminAuthLevel,
                adminSessionId: payload.adminSessionId === undefined ? state.adminSessionId : payload.adminSessionId,
                isRecoveryRestricted: payload.isRecoveryRestricted === undefined ? state.isRecoveryRestricted : payload.isRecoveryRestricted,
                isAdminAuthenticated: Boolean(nextUser),
            };
        });
    },

    adminLogout: () => {
        set({
            adminUser: null,
            adminAuthLevel: null,
            adminSessionId: null,
            isRecoveryRestricted: false,
            isAdminAuthenticated: false,
            impersonation: {
                isImpersonating: false,
                impersonatedCompanyName: null
            }
        });
    },

    startImpersonation: (companyName) => {
        set({
            impersonation: {
                isImpersonating: true,
                impersonatedCompanyName: companyName
            }
        });
    },

    stopImpersonation: () => {
        set({
            impersonation: {
                isImpersonating: false,
                impersonatedCompanyName: null
            }
        });
    }
}));

// Helper
export const isPlatformAdmin = (admin: AdminUser | null): boolean => {
    return admin?.role === 'PLATFORM_ADMIN';
};
