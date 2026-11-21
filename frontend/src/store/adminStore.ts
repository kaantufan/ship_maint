import { create } from 'zustand';

export interface AdminUser {
    id: string;
    email: string;
    name: string;
    role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';
    type?: 'admin';
    /** From /auth/admin/me (backend ADMIN_ROLE_PERMISSIONS); absent until the session is bootstrapped. */
    permissions?: readonly AdminPermission[];
}

export type AdminPermission =
    | 'tenant.read' | 'tenant.manage' | 'tenant.impersonate'
    | 'activity.read' | 'usage.read' | 'threshold.manage'
    | 'aiUsage.read' | 'aiQuota.manage'
    | 'support.read' | 'support.reply' | 'support.message'
    | 'adminUser.read' | 'adminUser.manage'
    | 'security.read' | 'security.manage';

export type AdminAuthLevel = 'PASSWORD' | 'PASSWORD_TOTP' | 'PASSWORD_WEBAUTHN' | 'RECOVERY';

interface ImpersonationState {
    isImpersonating: boolean;
    originalAdminToken: string | null;
    impersonatedCompanyName: string | null;
}

interface AdminState {
    adminToken: string | null;
    adminUser: AdminUser | null;
    adminAuthLevel: AdminAuthLevel | null;
    adminSessionId: string | null;
    isRecoveryRestricted: boolean;
    isAdminAuthenticated: boolean;
    impersonation: ImpersonationState;
    adminLogin: (token: string, admin: AdminUser, options?: {
        authLevel?: AdminAuthLevel | null;
        sessionId?: string | null;
        recoveryRestricted?: boolean;
    }) => void;
    adminSyncSession: (payload: Partial<Pick<AdminState, 'adminToken' | 'adminUser' | 'adminAuthLevel' | 'adminSessionId' | 'isRecoveryRestricted'>>) => void;
    adminLogout: () => void;
    startImpersonation: (token: string, companyName: string) => void;
    stopImpersonation: () => void;
}

export const useAdminStore = create<AdminState>()((set, get) => ({
    adminToken: null,
    adminUser: null,
    adminAuthLevel: null,
    adminSessionId: null,
    isRecoveryRestricted: false,
    isAdminAuthenticated: false,
    impersonation: {
        isImpersonating: false,
        originalAdminToken: null,
        impersonatedCompanyName: null
    },

    adminLogin: (token, admin, options) => {
        set({
            adminToken: token,
            adminUser: admin,
            adminAuthLevel: options?.authLevel ?? get().adminAuthLevel,
            adminSessionId: options?.sessionId ?? get().adminSessionId,
            isRecoveryRestricted: options?.recoveryRestricted ?? false,
            isAdminAuthenticated: true,
        });
    },

    adminSyncSession: (payload) => {
        set((state) => {
            const nextToken = payload.adminToken === undefined ? state.adminToken : payload.adminToken;
            const nextUser = payload.adminUser === undefined ? state.adminUser : payload.adminUser;
            return {
                adminToken: nextToken,
                adminUser: nextUser,
                adminAuthLevel: payload.adminAuthLevel === undefined ? state.adminAuthLevel : payload.adminAuthLevel,
                adminSessionId: payload.adminSessionId === undefined ? state.adminSessionId : payload.adminSessionId,
                isRecoveryRestricted: payload.isRecoveryRestricted === undefined ? state.isRecoveryRestricted : payload.isRecoveryRestricted,
                isAdminAuthenticated: Boolean(nextToken && nextUser),
            };
        });
    },

    adminLogout: () => {
        set({
            adminToken: null,
            adminUser: null,
            adminAuthLevel: null,
            adminSessionId: null,
            isRecoveryRestricted: false,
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
}));

// Helper
export const isPlatformAdmin = (admin: AdminUser | null): boolean => {
    return admin?.role === 'PLATFORM_ADMIN';
};

/** Hides admin controls the role cannot use; deny-by-default until permissions are known. */
export const useAdminCan = (permission: AdminPermission): boolean =>
    useAdminStore((state) => Boolean(state.adminUser?.permissions?.includes(permission)));
