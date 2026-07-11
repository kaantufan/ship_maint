import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';

interface RankInfo {
    id: string;
    name: string;
    level: number;
    canApprove: boolean;
    department?: string;
    permissions?: string[];
    canManagePersonnel?: boolean;
    maxManageableLevel?: number | null;
    canAssignPermissions?: boolean;
    canCreateRanks?: boolean;
}

export interface Terminology {
    // Core entities
    facility: string;
    facilities: string;
    system: string;
    systems: string;
    part: string;
    parts: string;
    // Navigation & modules
    dashboard: string;
    fleet: string;
    workOrders: string;
    maintenance: string;
    inventory: string;
    suppliers: string;
    manuals: string;
    certificates: string;
    personnel: string;
    settings: string;
    // UI labels
    management: string;
    mainMenu: string;
    systemAdmin: string;
    myAccount: string;
    logOut: string;
    collapseMenu: string;
    expandMenu: string;
    maintenanceSystem: string;
}

export const DEFAULT_TERMINOLOGY: Terminology = {
    // Core entities
    facility: 'Facility',
    facilities: 'Facilities',
    system: 'System',
    systems: 'Systems',
    part: 'Part',
    parts: 'Parts',
    // Navigation & modules
    dashboard: 'Dashboard',
    fleet: 'Fleet',
    workOrders: 'Work Orders',
    maintenance: 'Maintenance',
    inventory: 'Inventory',
    suppliers: 'Suppliers',
    manuals: 'Manuals',
    certificates: 'Certificates',
    personnel: 'Personnel',
    settings: 'Settings',
    // UI labels
    management: 'Management',
    mainMenu: 'Main Menu',
    systemAdmin: 'System Admin',
    myAccount: 'My Account',
    logOut: 'Log Out',
    collapseMenu: 'Collapse Menu',
    expandMenu: 'Expand Menu',
    maintenanceSystem: 'Maintenance Management System',
};

export interface User {
    id: string;
    email: string;
    username?: string | null;
    name: string;
    role: UserRole;
    rankId?: string | null;
    rank?: RankInfo | null;
    companyId: string;
    companyName: string;
    terminology?: Partial<Terminology>;
    emailVerified?: boolean;
}

interface AuthState {
    token: string | null;
    refreshToken: string | null;
    user: User | null;
    isAuthenticated: boolean;
    login: (accessToken: string, refreshToken: string, user: User) => void;
    setTokens: (accessToken: string, refreshToken: string) => void;
    logout: () => void;
    updateUser: (user: Partial<User>) => void;
}

export const useAuthStore = create<AuthState>()(
    persist(
        (set) => ({
            token: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,

            login: (accessToken, refreshToken, user) => {
                set({ token: accessToken, refreshToken, user, isAuthenticated: true });
            },

            setTokens: (accessToken, refreshToken) => {
                set({ token: accessToken, refreshToken });
            },

            logout: () => {
                set({ token: null, refreshToken: null, user: null, isAuthenticated: false });
            },

            updateUser: (userData) => {
                set((state) => ({
                    user: state.user ? { ...state.user, ...userData } : null
                }));
            }
        }),
        {
            name: 'auth-storage',
            // SECURITY: tokens NEVER persisted (memory + httpOnly cookies handle
            // auth refresh — XSS cannot steal them via localStorage).
            //
            // PII strip on persist: `email`, `companyName`, `terminology`, and
            // verification flags are the post-XSS exfiltration surface (phishing
            // target list, tenant fingerprint, billing tier hint). They are
            // re-fetched from /api/auth/me on every page load, so removing them
            // from localStorage does not break UX.
            //
            // We KEEP `id`, `name`, `role`, `companyId`, `rank` because the
            // permission helpers (canApprove, hasPermission, canManageRank,
            // canManagePersonnel) read them synchronously during render and
            // must work before /me completes.
            partialize: (state) => ({
                user: state.user
                    ? {
                          id: state.user.id,
                          name: state.user.name,
                          role: state.user.role,
                          rankId: state.user.rankId,
                          rank: state.user.rank,
                          companyId: state.user.companyId,
                          // STRIPPED: email, companyName, terminology, emailVerified, username
                      }
                    : null,
                isAuthenticated: state.isAuthenticated,
            }),
        }
    )
);

// Helper functions
const ROLE_HIERARCHY: UserRole[] = [
    'REQUESTER',
    'VIEWER',
    'TECHNICIAN',
    'MANAGER',
    'ADMIN',
    'SUPER_ADMIN',
];

/**
 * Frontend mirror of backend/config/rbac.ts `isRoleAtLeast`.
 * Keep hierarchy checks centralized so role-gated UI does not grow scattered
 * `role !== ...` conditionals that drift from the API contract.
 */
export const isRoleAtLeast = (user: User | null, minimumRole: UserRole): boolean => {
    if (!user) return false;
    return ROLE_HIERARCHY.indexOf(user.role) >= ROLE_HIERARCHY.indexOf(minimumRole);
};

export const isAdmin = (user: User | null): boolean => {
    return user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN';
};

export const isManager = (user: User | null): boolean => {
    return user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN' || user?.role === 'MANAGER';
};

export const canApprove = (user: User | null): boolean => {
    if (!user) return false;
    if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
    if (user.role === 'MANAGER' && user.rank?.canApprove) return true;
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
    if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
    if (user.rank?.permissions?.includes(permission)) return true;
    return false;
};

/**
 * Fine-grained write permission with the global RBAC write floor applied.
 * REQUESTER writes are intentionally limited to their dedicated request flow;
 * VIEWER never gains write access through a misconfigured rank.
 */
export const canWriteWithPermission = (user: User | null, permission: string): boolean => {
    return isRoleAtLeast(user, 'TECHNICIAN') && hasPermission(user, permission);
};

export const canManagePersonnel = (user: User | null): boolean => {
    if (!user) return false;
    if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
    if (!isRoleAtLeast(user, 'TECHNICIAN')) return false;
    if (user.rank?.canManagePersonnel) return true;
    return false;
};

export const canManageRank = (user: User | null, targetLevel: number): boolean => {
    if (!user) return false;
    if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
    if (!user.rank) return false;
    return targetLevel > user.rank.level
        && user.rank.maxManageableLevel !== null
        && user.rank.maxManageableLevel !== undefined
        && targetLevel <= user.rank.maxManageableLevel;
};
