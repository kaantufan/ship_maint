import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
    resetAuthorizationScopedClientState,
    resetSessionScopedClientState,
    hydratePrincipalScopedClientState,
    clearPrincipalContext,
} from '../services/sessionBoundary';
import {
    publishAuthorizationChanged,
    publishSessionCleared,
    publishSessionReplaced,
    subscribeToSessionEvents,
} from '../services/sessionCoordination';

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

interface UserFacilityAssignment {
    facilityId?: string | null;
    facility?: { id?: string | null } | null;
}

interface UserPartAssignment {
    partId?: string | null;
    part?: { id?: string | null } | null;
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
    /** Server-authoritative global capability map; never trusted for API auth. */
    capabilities?: Record<string, boolean>;
    authzEpoch?: string;
    facilityAssignments?: UserFacilityAssignment[];
    partAssignments?: UserPartAssignment[];
    company?: {
        name?: string | null;
        terminology?: Partial<Terminology> | null;
        status?: string | null;
        plan?: string | null;
        trialEndsAt?: string | null;
    } | null;
}

interface AuthState {
    token: string | null;
    refreshToken: string | null;
    user: User | null;
    isAuthenticated: boolean;
    /** RAM-only proof that the current user came from login or a validated /auth/me. */
    isAuthorizationReady: boolean;
    sessionEpoch: number;
    login: (accessToken: string, refreshToken: string, user: User) => void;
    setTokens: (accessToken: string, refreshToken: string) => void;
    applyHydratedSession: (
        accessToken: string,
        refreshToken: string,
        user: User,
        expectedEpoch: number,
    ) => boolean;
    applyValidatedPrincipal: (user: User, expectedEpoch: number) => boolean;
    logout: () => void;
    updateUser: (user: Partial<User>) => void;
}

const AUTH_STORAGE_KEY = 'auth-storage';
const VALID_USER_ROLES: readonly UserRole[] = [
    'SUPER_ADMIN',
    'ADMIN',
    'MANAGER',
    'TECHNICIAN',
    'VIEWER',
    'REQUESTER',
];

function sortedUnique(values: Array<string | null | undefined>): string[] {
    return [...new Set(values.filter((value): value is string => Boolean(value)))].sort();
}

/**
 * Server capability objects are ordinary JSON maps and therefore inherit the
 * insertion order of whichever serializer produced them.  Fingerprinting the
 * object directly would make an equivalent authorization snapshot look
 * different across tabs.  A sorted tuple list is deliberately used instead
 * of a sorted object so the canonical representation does not depend on
 * JavaScript's integer-key ordering rules.
 */
function canonicalCapabilities(
    capabilities: Record<string, boolean> | undefined,
): Array<[string, boolean]> {
    return Object.entries(capabilities ?? {})
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, allowed]) => [key, allowed]);
}

export function isAuthoritativeAuthorizationPrincipal(user: User): boolean {
    if (typeof user.authzEpoch !== 'string' || user.authzEpoch.length === 0) return false;
    if (!user.capabilities || Array.isArray(user.capabilities)) return false;
    if (!Object.values(user.capabilities).every((allowed) => typeof allowed === 'boolean')) {
        return false;
    }
    return Array.isArray(user.facilityAssignments) && Array.isArray(user.partAssignments);
}

/**
 * Canonical snapshot of every user field that can change frontend visibility,
 * write affordances, approvals, or facility/part scope. Display-only profile
 * edits intentionally do not invalidate the whole application cache.
 */
function authorizationPrincipalSignature(user: User): string {
    return JSON.stringify({
        id: user.id,
        companyId: user.companyId,
        role: user.role,
        rankId: user.rankId ?? null,
        rank: user.rank
            ? {
                  id: user.rank.id,
                  level: user.rank.level,
                  canApprove: user.rank.canApprove,
                  permissions: sortedUnique(user.rank.permissions ?? []),
                  canManagePersonnel: user.rank.canManagePersonnel ?? false,
                  maxManageableLevel: user.rank.maxManageableLevel ?? null,
                  canAssignPermissions: user.rank.canAssignPermissions ?? false,
                  canCreateRanks: user.rank.canCreateRanks ?? false,
              }
            : null,
        capabilities: canonicalCapabilities(user.capabilities),
        authzEpoch: user.authzEpoch ?? null,
        facilityIds: sortedUnique(
            (user.facilityAssignments ?? []).map(
                (assignment) => assignment.facilityId ?? assignment.facility?.id,
            ),
        ),
        partIds: sortedUnique(
            (user.partAssignments ?? []).map(
                (assignment) => assignment.partId ?? assignment.part?.id,
            ),
        ),
    });
}

function readPersistedAuthState(): string | null {
    try {
        return localStorage.getItem(AUTH_STORAGE_KEY);
    } catch {
        return null;
    }
}

function hasSamePrincipal(left: User, right: User): boolean {
    return left.id === right.id && left.companyId === right.companyId;
}

function principalForUser(user: User): { companyId: string; userId: string } {
    return { companyId: user.companyId, userId: user.id };
}

function publishCurrentPrincipal(user: User): void {
    publishSessionReplaced(
        user.id,
        user.companyId,
        authorizationPrincipalSignature(user),
        readPersistedAuthState(),
    );
}

function publishCurrentAuthorization(user: User): void {
    publishAuthorizationChanged(
        user.id,
        user.companyId,
        authorizationPrincipalSignature(user),
    );
}

function persistedFacilityAssignments(assignments: UserFacilityAssignment[] | undefined) {
    if (!assignments) return undefined;
    return sortedUnique(assignments.map((assignment) => (
        assignment.facilityId ?? assignment.facility?.id
    )))
        .map((facilityId) => ({ facilityId }));
}

function persistedPartAssignments(assignments: UserPartAssignment[] | undefined) {
    if (!assignments) return undefined;
    return sortedUnique(assignments.map((assignment) => (
        assignment.partId ?? assignment.part?.id
    )))
        .map((partId) => ({ partId }));
}

function sanitizePersistedPrincipal(value: unknown): User | null {
    if (!value || typeof value !== 'object') return null;
    const candidate = value as Partial<User>;
    if (
        typeof candidate.id !== 'string'
        || typeof candidate.name !== 'string'
        || typeof candidate.role !== 'string'
        || !VALID_USER_ROLES.includes(candidate.role as UserRole)
        || typeof candidate.companyId !== 'string'
    ) {
        return null;
    }
    return {
        id: candidate.id,
        email: '',
        name: candidate.name,
        role: candidate.role as UserRole,
        rankId: typeof candidate.rankId === 'string' ? candidate.rankId : null,
        rank: candidate.rank && typeof candidate.rank === 'object' ? candidate.rank : null,
        companyId: candidate.companyId,
        companyName: '',
        facilityAssignments: persistedFacilityAssignments(
            Array.isArray(candidate.facilityAssignments)
                ? candidate.facilityAssignments.filter(
                    (assignment) => Boolean(assignment) && typeof assignment === 'object',
                )
                : undefined,
        ),
        partAssignments: persistedPartAssignments(
            Array.isArray(candidate.partAssignments)
                ? candidate.partAssignments.filter(
                    (assignment) => Boolean(assignment) && typeof assignment === 'object',
                )
                : undefined,
        ),
    };
}

export const useAuthStore = create<AuthState>()(
    persist(
        (set, get) => ({
            token: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,
            isAuthorizationReady: false,
            sessionEpoch: 0,

            login: (accessToken, refreshToken, user) => {
                // Login can replace an existing principal without a full page
                // reload. Purge the previous tenant before exposing the next one.
                resetSessionScopedClientState();
                hydratePrincipalScopedClientState(principalForUser(user));
                set((state) => ({
                    token: accessToken,
                    refreshToken,
                    user,
                    isAuthenticated: true,
                    isAuthorizationReady: isAuthoritativeAuthorizationPrincipal(user),
                    sessionEpoch: state.sessionEpoch + 1,
                }));
                publishCurrentPrincipal(user);
            },

            setTokens: (accessToken, refreshToken) => {
                set({ token: accessToken, refreshToken });
            },

            applyHydratedSession: (accessToken, refreshToken, user, expectedEpoch) => {
                const current = get();
                if (
                    current.sessionEpoch !== expectedEpoch
                    || !current.isAuthenticated
                    || !current.user
                ) {
                    return false;
                }

                if (!isAuthoritativeAuthorizationPrincipal(user)) {
                    resetAuthorizationScopedClientState();
                    set((state) => ({
                        isAuthorizationReady: false,
                        sessionEpoch: state.sessionEpoch + 1,
                    }));
                    return false;
                }

                const authorizationChanged =
                    authorizationPrincipalSignature(current.user)
                    !== authorizationPrincipalSignature(user);

                const samePrincipal = hasSamePrincipal(current.user, user);
                if (authorizationChanged) {
                    if (samePrincipal) {
                        resetAuthorizationScopedClientState({
                            preserveAuthorizationPrincipal: 'fetching',
                        });
                    }
                    else {
                        resetSessionScopedClientState();
                        hydratePrincipalScopedClientState(principalForUser(user));
                    }
                }
                set((state) => ({
                    token: accessToken,
                    refreshToken,
                    user,
                    isAuthenticated: true,
                    isAuthorizationReady: true,
                    sessionEpoch: authorizationChanged
                        ? state.sessionEpoch + 1
                        : state.sessionEpoch,
                }));
                if (authorizationChanged) {
                    if (samePrincipal) publishCurrentAuthorization(user);
                    else publishCurrentPrincipal(user);
                }
                return true;
            },

            applyValidatedPrincipal: (user, expectedEpoch) => {
                const current = get();
                if (
                    current.sessionEpoch !== expectedEpoch
                    || !current.isAuthenticated
                    || !current.user
                    || !isAuthoritativeAuthorizationPrincipal(user)
                ) {
                    return false;
                }

                const authorizationChanged =
                    authorizationPrincipalSignature(current.user)
                    !== authorizationPrincipalSignature(user);
                const samePrincipal = hasSamePrincipal(current.user, user);
                if (authorizationChanged) {
                    if (samePrincipal) {
                        resetAuthorizationScopedClientState({
                            preserveAuthorizationPrincipal: 'active',
                        });
                    }
                    else {
                        resetSessionScopedClientState();
                        hydratePrincipalScopedClientState(principalForUser(user));
                    }
                }
                set((state) => ({
                    user,
                    isAuthenticated: true,
                    isAuthorizationReady: true,
                    sessionEpoch: authorizationChanged
                        ? state.sessionEpoch + 1
                        : state.sessionEpoch,
                }));
                if (authorizationChanged) {
                    if (samePrincipal) publishCurrentAuthorization(user);
                    else publishCurrentPrincipal(user);
                }
                return true;
            },

            logout: () => {
                const current = get();
                const hadSession = Boolean(
                    current.token
                    || current.refreshToken
                    || current.user
                    || current.isAuthenticated,
                );
                set((state) => ({
                    token: null,
                    refreshToken: null,
                    user: null,
                    isAuthenticated: false,
                    isAuthorizationReady: false,
                    sessionEpoch: state.sessionEpoch + 1,
                }));
                resetSessionScopedClientState();
                clearPrincipalContext();
                if (hadSession) publishSessionCleared();
            },

            updateUser: (userData) => {
                const currentUser = get().user;
                if (!currentUser) return;

                const nextUser = { ...currentUser, ...userData };
                const authorizationChanged =
                    authorizationPrincipalSignature(currentUser)
                    !== authorizationPrincipalSignature(nextUser);

                const samePrincipal = hasSamePrincipal(currentUser, nextUser);
                if (authorizationChanged) {
                    if (samePrincipal) resetAuthorizationScopedClientState();
                    else {
                        resetSessionScopedClientState();
                        hydratePrincipalScopedClientState(principalForUser(nextUser));
                    }
                }
                set((state) => ({
                    user: nextUser,
                    isAuthorizationReady: authorizationChanged
                        ? false
                        : state.isAuthorizationReady,
                    sessionEpoch: authorizationChanged
                        ? state.sessionEpoch + 1
                        : state.sessionEpoch,
                }));
                if (authorizationChanged) {
                    if (samePrincipal) publishCurrentAuthorization(nextUser);
                    else publishCurrentPrincipal(nextUser);
                }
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
            // The remaining principal fields provide identity continuity only.
            // SessionBoundLayout never exposes them to the interactive shell
            // until /auth/me replaces them with a complete in-memory snapshot.
            partialize: (state) => ({
                user: state.user
                    ? {
                          id: state.user.id,
                          name: state.user.name,
                          role: state.user.role,
                          rankId: state.user.rankId,
                          rank: state.user.rank,
                          companyId: state.user.companyId,
                          facilityAssignments: persistedFacilityAssignments(
                              state.user.facilityAssignments,
                          ),
                          partAssignments: persistedPartAssignments(state.user.partAssignments),
                          // STRIPPED: email, companyName, terminology, emailVerified, username
                      }
                    : null,
                isAuthenticated: state.isAuthenticated,
            }),
            merge: (persistedState, currentState) => {
                const restored = persistedState as {
                    user?: unknown;
                    isAuthenticated?: unknown;
                };
                const user = sanitizePersistedPrincipal(restored.user);
                return {
                    ...currentState,
                    user,
                    isAuthenticated: restored.isAuthenticated === true && Boolean(user),
                    // SECURITY: persisted identity is navigation continuity only.
                    // Authorization must be proven again by /auth/me in this runtime.
                    isAuthorizationReady: false,
                };
            },
            onRehydrateStorage: () => (state) => {
                if (state?.isAuthenticated && state.user) {
                    hydratePrincipalScopedClientState(principalForUser(state.user));
                } else {
                    clearPrincipalContext();
                }
            },
        }
    )
);

subscribeToSessionEvents((event) => {
    const current = useAuthStore.getState();
    if (event.type === 'AUTHORIZATION_CHANGED') {
        if (!current.isAuthenticated || !current.user) return;
        if (
            current.user.id !== event.principalId
            || current.user.companyId !== event.companyId
            || authorizationPrincipalSignature(current.user) === event.authorizationSignature
        ) {
            return;
        }
        // A sibling tab has reported that this principal's authorization
        // snapshot changed. The event does not carry the new server payload,
        // so retaining the in-memory user would leave stale role/facility
        // capabilities visible until a later /auth/me call. Fail closed now:
        // purge all session-scoped state, clear the principal, and require a
        // fresh authenticated bootstrap before rendering privileged UI.
        resetSessionScopedClientState();
        clearPrincipalContext();
        useAuthStore.setState((state) => ({
            token: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,
            isAuthorizationReady: false,
            sessionEpoch: state.sessionEpoch + 1,
        }));
        try {
            localStorage.removeItem(AUTH_STORAGE_KEY);
        } catch {
            // Memory state is already fail-closed if storage is unavailable.
        }
        return;
    }

    if (event.type === 'SESSION_REPLACED') {
        if (!current.isAuthenticated || !current.user) return;
        if (
            current.user.id === event.principalId
            && current.user.companyId === event.companyId
        ) {
            if (authorizationPrincipalSignature(current.user) === event.authorizationSignature) {
                return;
            }
            // A legacy publisher can still label an authorization-only update
            // as a session replacement. Keep same-principal inventory retries.
            resetAuthorizationScopedClientState();
            useAuthStore.setState((state) => ({
                isAuthorizationReady: false,
                sessionEpoch: state.sessionEpoch + 1,
            }));
            return;
        }
    }

    resetSessionScopedClientState();
    clearPrincipalContext();
    useAuthStore.setState((state) => ({
        token: null,
        refreshToken: null,
        user: null,
        isAuthenticated: false,
        isAuthorizationReady: false,
        sessionEpoch: state.sessionEpoch + 1,
    }));

    try {
        if (event.type === 'SESSION_REPLACED' && event.persistedAuthState) {
            // Clearing this tab runs through Zustand persistence. Restore the
            // replacing tab's already-sanitized snapshot instead of overwriting
            // its shared localStorage state with this tab's signed-out state.
            localStorage.setItem(AUTH_STORAGE_KEY, event.persistedAuthState);
        } else {
            localStorage.removeItem(AUTH_STORAGE_KEY);
        }
    } catch {
        // Memory state is already fail-closed when storage is unavailable.
    }
});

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

/**
 * Tenant Access Management is deliberately narrower than platform/admin UI:
 * only the canonical tenant ADMIN role may manage tenant accounts. A
 * SUPER_ADMIN or operational rank manager must not inherit this surface.
 */
export const isTenantAdmin = (user: User | null): boolean => user?.role === 'ADMIN';

export const isManager = (user: User | null): boolean => {
    return user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN' || user?.role === 'MANAGER';
};

export const canApprove = (user: User | null): boolean => {
    if (!user) return false;
    if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
    if (!isRoleAtLeast(user, 'TECHNICIAN')) return false;
    return user.rank?.canApprove === true;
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
