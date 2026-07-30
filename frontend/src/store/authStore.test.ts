/**
 * authStore.test.ts — Tier 1 auth store suite
 *
 * Verifies:
 *  (1) login() sets user + accessToken + refreshToken
 *  (2) logout() clears all state
 *  (3) setTokens() exchanges tokens (refresh flow)
 *  (4) isAdmin/canManagePersonnel helpers respect role hierarchy
 *  (5) Persisted state restores on hydration (localStorage round-trip)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { QueryObserver } from '@tanstack/react-query';
import {
    useAuthStore,
    isAdmin,
    isManager,
    canApprove,
    canManagePersonnel,
    hasPermission,
    canManageRank,
    getRankDisplayName,
    isRoleAtLeast,
    canWriteWithPermission,
} from './authStore';
import { parseQuantityDecimalString } from '../lib/decimalString';
import { appQueryClient } from '../services/queryClient';
import { queryKeys } from '../services/queryKeys';
import {
    clearInventoryCommandRegistry,
    findInventoryCommand,
    getInventoryCommand,
} from '../services/inventoryCommandRegistry';
import {
    getCapabilitySnapshotBoundaryToken,
    recordCapabilitySnapshot,
    useCapabilitySnapshotStore,
} from './capabilitySnapshotStore';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const makeUser = (role: string, extra: Record<string, unknown> = {}) => ({
    id: 'u-1',
    email: 'test@example.com',
    name: 'Test User',
    role: role as any,
    companyId: 'c-1',
    companyName: 'Test Co',
    authzEpoch: 'authz-default',
    capabilities: {},
    facilityAssignments: [],
    partAssignments: [],
    ...extra,
});

// ─── Reset store between tests ────────────────────────────────────────────────

beforeEach(() => {
    appQueryClient.clear();
    clearInventoryCommandRegistry();
    useAuthStore.setState({
        token: null,
        refreshToken: null,
        user: null,
        isAuthenticated: false,
        sessionEpoch: 0,
        isAuthorizationReady: false,
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// login()
// ─────────────────────────────────────────────────────────────────────────────

describe('authStore.login()', () => {
    it('marks a complete fresh login principal authorization-ready in memory', () => {
        const user = makeUser('ADMIN', {
            authzEpoch: 'epoch-1',
            capabilities: { 'settings.manage': true },
            facilityAssignments: [],
            partAssignments: [],
        });
        useAuthStore.getState().login('access-abc', 'refresh-xyz', user);

        const state = useAuthStore.getState();
        expect(state.token).toBe('access-abc');
        expect(state.refreshToken).toBe('refresh-xyz');
        expect(state.user).toEqual(user);
        expect(state.isAuthenticated).toBe(true);
        expect(state).toMatchObject({ isAuthorizationReady: true });
    });

    it('does not trust an incomplete login principal as an authorization snapshot', () => {
        useAuthStore.getState().login('access-abc', 'refresh-xyz', {
            id: 'u-1',
            email: 'test@example.com',
            name: 'Test User',
            role: 'ADMIN',
            companyId: 'c-1',
            companyName: 'Test Co',
        });

        expect(useAuthStore.getState()).toMatchObject({ isAuthorizationReady: false });
    });

    it('replaces previously logged-in session', () => {
        const first = makeUser('VIEWER', { id: 'u-old' });
        const second = makeUser('ADMIN', { id: 'u-new' });

        useAuthStore.getState().login('tok-1', 'ref-1', first);
        useAuthStore.getState().login('tok-2', 'ref-2', second);

        const state = useAuthStore.getState();
        expect(state.user?.id).toBe('u-new');
        expect(state.token).toBe('tok-2');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// logout()
// ─────────────────────────────────────────────────────────────────────────────

describe('authStore.logout()', () => {
    it('clears token, refreshToken, user, and isAuthenticated', () => {
        useAuthStore.getState().login('tok', 'ref', makeUser('ADMIN', {
            authzEpoch: 'epoch-1',
            capabilities: {},
            facilityAssignments: [],
            partAssignments: [],
        }));
        useAuthStore.getState().logout();

        const state = useAuthStore.getState();
        expect(state.token).toBeNull();
        expect(state.refreshToken).toBeNull();
        expect(state.user).toBeNull();
        expect(state.isAuthenticated).toBe(false);
        expect(state).toMatchObject({ isAuthorizationReady: false });
    });

    it('is idempotent — second call does not throw', () => {
        expect(() => {
            useAuthStore.getState().logout();
            useAuthStore.getState().logout();
        }).not.toThrow();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// setTokens() — represents the refresh-token exchange
// ─────────────────────────────────────────────────────────────────────────────

describe('authStore.setTokens()', () => {
    it('updates token and refreshToken without touching user', () => {
        const user = makeUser('MANAGER');
        useAuthStore.getState().login('old-access', 'old-refresh', user);

        useAuthStore.getState().setTokens('new-access', 'new-refresh');

        const state = useAuthStore.getState();
        expect(state.token).toBe('new-access');
        expect(state.refreshToken).toBe('new-refresh');
        // user should be unchanged
        expect(state.user?.role).toBe('MANAGER');
        expect(state.isAuthenticated).toBe(true);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// updateUser()
// ─────────────────────────────────────────────────────────────────────────────

describe('authStore.updateUser()', () => {
    it('merges partial user data into existing user', () => {
        useAuthStore.getState().login('tok', 'ref', makeUser('TECHNICIAN'));
        useAuthStore.getState().updateUser({ name: 'New Name' });

        expect(useAuthStore.getState().user?.name).toBe('New Name');
        expect(useAuthStore.getState().user?.role).toBe('TECHNICIAN');
    });

    it('does nothing when user is null', () => {
        expect(() => {
            useAuthStore.getState().updateUser({ name: 'Ghost' });
        }).not.toThrow();
        expect(useAuthStore.getState().user).toBeNull();
    });

    it('clears session queries when authorization rank or scope changes', () => {
        useAuthStore.getState().login('tok', 'ref', makeUser('ADMIN', {
            facilityAssignments: [{ facilityId: 'facility-a' }],
        }));
        appQueryClient.setQueryData(queryKeys.personnel.all(), {
            data: [{ email: 'admin-only@example.com' }],
        });

        useAuthStore.getState().updateUser({
            role: 'MANAGER',
            facilityAssignments: [{ facilityId: 'facility-b' }],
        });

        expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toBeUndefined();
    });

    it('purges authorization-scoped state when only server capabilities change', () => {
        const currentUser = makeUser('MANAGER', {
            capabilities: { 'work-orders.read': true, 'inventory.read': true },
            authzEpoch: 'authz-1',
        });
        useAuthStore.getState().login('old-access', 'old-refresh', currentUser);
        appQueryClient.setQueryData(queryKeys.personnel.all(), {
            data: [{ email: 'manager-visible@example.com' }],
        });
        const expectedEpoch = useAuthStore.getState().sessionEpoch;

        useAuthStore.getState().updateUser({
            capabilities: { 'work-orders.read': true, 'inventory.read': false },
        });

        expect(useAuthStore.getState().sessionEpoch).toBe(expectedEpoch + 1);
        expect(useAuthStore.getState().user?.capabilities).toEqual({
            'work-orders.read': true,
            'inventory.read': false,
        });
        expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toBeUndefined();
    });

    it('purges authorization-scoped state when only the server authorization epoch changes', () => {
        const currentUser = makeUser('MANAGER', {
            capabilities: { 'work-orders.read': true },
            authzEpoch: 'authz-1',
        });
        useAuthStore.getState().login('old-access', 'old-refresh', currentUser);
        appQueryClient.setQueryData(queryKeys.personnel.all(), {
            data: [{ email: 'manager-visible@example.com' }],
        });
        const expectedEpoch = useAuthStore.getState().sessionEpoch;

        useAuthStore.getState().updateUser({ authzEpoch: 'authz-2' });

        expect(useAuthStore.getState().sessionEpoch).toBe(expectedEpoch + 1);
        expect(useAuthStore.getState().user?.authzEpoch).toBe('authz-2');
        expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toBeUndefined();
    });

    it('does not invalidate an equivalent capability map whose keys arrive in a different order', () => {
        const currentUser = makeUser('MANAGER', {
            capabilities: { 'work-orders.read': true, 'inventory.read': false },
            authzEpoch: 'authz-1',
        });
        useAuthStore.getState().login('old-access', 'old-refresh', currentUser);
        const cachedData = { data: [{ id: 'personnel-1' }] };
        appQueryClient.setQueryData(queryKeys.personnel.all(), cachedData);
        const expectedEpoch = useAuthStore.getState().sessionEpoch;

        useAuthStore.getState().updateUser({
            capabilities: { 'inventory.read': false, 'work-orders.read': true },
        });

        expect(useAuthStore.getState().sessionEpoch).toBe(expectedEpoch);
        expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toEqual(cachedData);
    });

    it('preserves unresolved inventory commands when hydration changes authorization for the same principal', () => {
        const currentUser = makeUser('ADMIN', {
            facilityAssignments: [{ facilityId: 'facility-a' }],
        });
        useAuthStore.getState().login('old-access', 'old-refresh', currentUser);
        const command = getInventoryCommand(
            `${currentUser.companyId}:${currentUser.id}`,
            'adjustment',
            'part-1',
            { type: 'REMOVE', quantity: parseQuantityDecimalString('2'), reason: 'Issued to WO-7', expectedVersion: 3 },
        );
        const expectedEpoch = useAuthStore.getState().sessionEpoch;

        const applied = useAuthStore.getState().applyHydratedSession(
            'new-access',
            'new-refresh',
            makeUser('MANAGER', {
                facilityAssignments: [{ facilityId: 'facility-b' }],
            }),
            expectedEpoch,
        );

        expect(applied).toBe(true);
        expect(findInventoryCommand('c-1:u-1', 'adjustment', 'part-1')).toEqual(command);
        expect(useAuthStore.getState().user?.role).toBe('MANAGER');
    });

    it('publishes an authorization event for a capability-only hydration refresh', () => {
        const currentUser = makeUser('MANAGER', {
            capabilities: { 'inventory.read': true },
            authzEpoch: 'authz-1',
        });
        useAuthStore.getState().login('old-access', 'old-refresh', currentUser);
        appQueryClient.setQueryData(queryKeys.personnel.all(), { data: [{ id: 'person-1' }] });
        const expectedEpoch = useAuthStore.getState().sessionEpoch;
        const storageWrite = vi.spyOn(localStorage, 'setItem');

        const applied = useAuthStore.getState().applyHydratedSession(
            'new-access',
            'new-refresh',
            makeUser('MANAGER', {
                capabilities: { 'inventory.read': false },
                authzEpoch: 'authz-2',
            }),
            expectedEpoch,
        );

        expect(applied).toBe(true);
        expect(useAuthStore.getState().sessionEpoch).toBe(expectedEpoch + 1);
        expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toBeUndefined();
        const authorizationEvents = storageWrite.mock.calls
            .map(([, value]) => {
                try {
                    return JSON.parse(value);
                } catch {
                    return null;
                }
            })
            .filter((value): value is { type: string; authorizationSignature?: string } => (
                value?.type === 'AUTHORIZATION_CHANGED'
            ));
        expect(authorizationEvents).toHaveLength(1);
        expect(authorizationEvents[0]?.authorizationSignature).toContain('authz-2');
        storageWrite.mockRestore();
    });

    it('drops an idle shared principal query when refresh hydration changes authorization', () => {
        const currentUser = makeUser('MANAGER', {
            capabilities: { 'inventory.read': true },
            authzEpoch: 'authz-1',
        });
        useAuthStore.getState().login('access', 'refresh', currentUser);
        const expectedEpoch = useAuthStore.getState().sessionEpoch;
        const principalKey = queryKeys.auth.principal(
            currentUser.id,
            currentUser.companyId,
            0,
        );
        const stalePrincipalResult = { principal: currentUser, expectedEpoch };
        appQueryClient.setQueryData(principalKey, stalePrincipalResult);
        const principalObserver = new QueryObserver(appQueryClient, {
            queryKey: principalKey,
            queryFn: async () => stalePrincipalResult,
            staleTime: Infinity,
        });
        const unsubscribePrincipal = principalObserver.subscribe(() => undefined);

        try {
            const applied = useAuthStore.getState().applyHydratedSession(
                'new-access',
                'new-refresh',
                makeUser('MANAGER', {
                    capabilities: { 'inventory.read': false },
                    authzEpoch: 'authz-2',
                }),
                expectedEpoch,
            );

            expect(applied).toBe(true);
            expect(appQueryClient.getQueryData(principalKey)).toBeUndefined();
        } finally {
            unsubscribePrincipal();
        }
    });

    it('preserves only the shared principal query while applying its validated auth change', () => {
        const currentUser = makeUser('MANAGER', {
            capabilities: { 'inventory.read': true },
            authzEpoch: 'authz-1',
        });
        useAuthStore.getState().login('access', 'refresh', currentUser);
        const expectedEpoch = useAuthStore.getState().sessionEpoch;
        const principalKey = queryKeys.auth.principal(
            currentUser.id,
            currentUser.companyId,
            0,
        );
        const principalResult = {
            principal: makeUser('MANAGER', {
                capabilities: { 'inventory.read': false },
                authzEpoch: 'authz-2',
            }),
            expectedEpoch,
        };
        appQueryClient.setQueryData(principalKey, principalResult);
        const principalObserver = new QueryObserver(appQueryClient, {
            queryKey: principalKey,
            queryFn: async () => principalResult,
            staleTime: Infinity,
        });
        const unsubscribePrincipal = principalObserver.subscribe(() => undefined);
        appQueryClient.setQueryData(queryKeys.personnel.all(), {
            data: [{ id: 'authorization-scoped-person' }],
        });
        const capabilityBoundary = getCapabilitySnapshotBoundaryToken();
        expect(recordCapabilitySnapshot({
            companyId: currentUser.companyId,
            actorId: currentUser.id,
            authzEpoch: currentUser.authzEpoch,
            sessionEpoch: expectedEpoch,
            facilityId: null,
            onlineGeneration: 0,
        }, currentUser.capabilities, capabilityBoundary)).toBe(true);

        try {
            const applied = useAuthStore.getState().applyValidatedPrincipal(
                principalResult.principal,
                expectedEpoch,
            );

            expect(applied).toBe(true);
            expect(appQueryClient.getQueryData(principalKey)).toEqual(principalResult);
            expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toBeUndefined();
            expect(Object.keys(useCapabilitySnapshotStore.getState().snapshots)).toHaveLength(0);
            expect(getCapabilitySnapshotBoundaryToken()).toBeGreaterThan(capabilityBoundary);
            expect(useAuthStore.getState().sessionEpoch).toBe(expectedEpoch + 1);
        } finally {
            unsubscribePrincipal();
        }
    });

    it('clears unresolved inventory commands when hydration replaces the principal or tenant', () => {
        const currentUser = makeUser('ADMIN');
        useAuthStore.getState().login('old-access', 'old-refresh', currentUser);
        getInventoryCommand(
            `${currentUser.companyId}:${currentUser.id}`,
            'adjustment',
            'part-1',
            { type: 'REMOVE', quantity: parseQuantityDecimalString('2'), reason: 'Issued to WO-7', expectedVersion: 3 },
        );
        const expectedEpoch = useAuthStore.getState().sessionEpoch;

        const applied = useAuthStore.getState().applyHydratedSession(
            'new-access',
            'new-refresh',
            makeUser('ADMIN', { id: 'u-2', companyId: 'c-2' }),
            expectedEpoch,
        );

        expect(applied).toBe(true);
        expect(findInventoryCommand('c-1:u-1', 'adjustment', 'part-1')).toBeNull();
        expect(useAuthStore.getState().user?.id).toBe('u-2');
    });

    it('preserves session queries for display-only profile changes', () => {
        useAuthStore.getState().login('tok', 'ref', makeUser('TECHNICIAN'));
        const cachedData = { data: [{ id: 'maintenance-1' }] };
        appQueryClient.setQueryData(queryKeys.maintenance.all(), cachedData);

        useAuthStore.getState().updateUser({ name: 'New Name' });

        expect(appQueryClient.getQueryData(queryKeys.maintenance.all())).toEqual(cachedData);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// isAdmin helper
// ─────────────────────────────────────────────────────────────────────────────

describe('isAdmin()', () => {
    it('returns true for SUPER_ADMIN', () => {
        expect(isAdmin(makeUser('SUPER_ADMIN'))).toBe(true);
    });

    it('returns true for ADMIN', () => {
        expect(isAdmin(makeUser('ADMIN'))).toBe(true);
    });

    it('returns false for MANAGER', () => {
        expect(isAdmin(makeUser('MANAGER'))).toBe(false);
    });

    it('returns false for TECHNICIAN', () => {
        expect(isAdmin(makeUser('TECHNICIAN'))).toBe(false);
    });

    it('returns false for VIEWER', () => {
        expect(isAdmin(makeUser('VIEWER'))).toBe(false);
    });

    it('returns false for REQUESTER', () => {
        expect(isAdmin(makeUser('REQUESTER'))).toBe(false);
    });

    it('returns false for null', () => {
        expect(isAdmin(null)).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// isManager helper
// ─────────────────────────────────────────────────────────────────────────────

describe('isManager()', () => {
    it('returns true for SUPER_ADMIN, ADMIN, MANAGER', () => {
        expect(isManager(makeUser('SUPER_ADMIN'))).toBe(true);
        expect(isManager(makeUser('ADMIN'))).toBe(true);
        expect(isManager(makeUser('MANAGER'))).toBe(true);
    });

    it('returns false for TECHNICIAN, VIEWER, REQUESTER', () => {
        expect(isManager(makeUser('TECHNICIAN'))).toBe(false);
        expect(isManager(makeUser('VIEWER'))).toBe(false);
        expect(isManager(makeUser('REQUESTER'))).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// canManagePersonnel helper
// ─────────────────────────────────────────────────────────────────────────────

describe('canManagePersonnel()', () => {
    it('returns true for ADMIN and SUPER_ADMIN', () => {
        expect(canManagePersonnel(makeUser('ADMIN'))).toBe(true);
        expect(canManagePersonnel(makeUser('SUPER_ADMIN'))).toBe(true);
    });

    it('returns true for a MANAGER rank with canManagePersonnel=true', () => {
        const user = makeUser('MANAGER', {
            rank: { id: 'r1', name: 'Senior', level: 3, canApprove: true, canManagePersonnel: true },
        });
        expect(canManagePersonnel(user)).toBe(true);
    });

    it('returns false for TECHNICIAN without rank permission', () => {
        expect(canManagePersonnel(makeUser('TECHNICIAN'))).toBe(false);
    });

    it('returns false for VIEWER', () => {
        expect(canManagePersonnel(makeUser('VIEWER'))).toBe(false);
    });

    it('returns false for REQUESTER', () => {
        expect(canManagePersonnel(makeUser('REQUESTER'))).toBe(false);
    });

    it('does not let a VIEWER or REQUESTER bypass the role floor through a misconfigured rank', () => {
        const rank = { id: 'r1', name: 'Invalid Lead', level: 1, canApprove: false, canManagePersonnel: true };
        expect(canManagePersonnel(makeUser('VIEWER', { rank }))).toBe(false);
        expect(canManagePersonnel(makeUser('REQUESTER', { rank }))).toBe(false);
    });

    it('returns false for null', () => {
        expect(canManagePersonnel(null)).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// canApprove helper
// ─────────────────────────────────────────────────────────────────────────────

describe('canApprove()', () => {
    it('returns true for ADMIN and SUPER_ADMIN unconditionally', () => {
        expect(canApprove(makeUser('ADMIN'))).toBe(true);
        expect(canApprove(makeUser('SUPER_ADMIN'))).toBe(true);
    });

    it('returns true for MANAGER with rank.canApprove=true', () => {
        const user = makeUser('MANAGER', {
            rank: { id: 'r1', name: 'Sr', level: 2, canApprove: true },
        });
        expect(canApprove(user)).toBe(true);
    });

    it('returns true for TECHNICIAN with rank.canApprove=true', () => {
        const user = makeUser('TECHNICIAN', {
            rank: { id: 'r1', name: 'Senior Technician', level: 2, canApprove: true },
        });
        expect(canApprove(user)).toBe(true);
    });

    it('returns false for MANAGER with rank.canApprove=false', () => {
        const user = makeUser('MANAGER', {
            rank: { id: 'r1', name: 'Jr', level: 1, canApprove: false },
        });
        expect(canApprove(user)).toBe(false);
    });

    it.each(['VIEWER', 'REQUESTER'] as const)(
        'does not let %s bypass the approval role floor through a forged rank',
        (role) => {
            const user = makeUser(role, {
                rank: { id: 'r1', name: 'Invalid Approver', level: 1, canApprove: true },
            });
            expect(canApprove(user)).toBe(false);
        },
    );

    it('returns false for null user', () => {
        expect(canApprove(null)).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// hasPermission helper
// ─────────────────────────────────────────────────────────────────────────────

describe('hasPermission()', () => {
    it('returns true for ADMIN regardless of permission string', () => {
        expect(hasPermission(makeUser('ADMIN'), 'WORK_ORDER_MANAGE')).toBe(true);
    });

    it('returns true when rank includes the permission', () => {
        const user = makeUser('TECHNICIAN', {
            rank: { id: 'r1', name: 'Sr Tech', level: 2, canApprove: false, permissions: ['WORK_ORDER_MANAGE'] },
        });
        expect(hasPermission(user, 'WORK_ORDER_MANAGE')).toBe(true);
    });

    it('returns false when rank does not include the permission', () => {
        const user = makeUser('TECHNICIAN', {
            rank: { id: 'r1', name: 'Jr Tech', level: 1, canApprove: false, permissions: [] },
        });
        expect(hasPermission(user, 'WORK_ORDER_MANAGE')).toBe(false);
    });

    it('returns false for null user', () => {
        expect(hasPermission(null, 'ANYTHING')).toBe(false);
    });
});

describe('isRoleAtLeast()', () => {
    it('mirrors the six-role backend hierarchy', () => {
        expect(isRoleAtLeast(makeUser('SUPER_ADMIN'), 'ADMIN')).toBe(true);
        expect(isRoleAtLeast(makeUser('MANAGER'), 'TECHNICIAN')).toBe(true);
        expect(isRoleAtLeast(makeUser('TECHNICIAN'), 'TECHNICIAN')).toBe(true);
        expect(isRoleAtLeast(makeUser('VIEWER'), 'TECHNICIAN')).toBe(false);
        expect(isRoleAtLeast(makeUser('REQUESTER'), 'VIEWER')).toBe(false);
    });

    it('denies when no authenticated user exists', () => {
        expect(isRoleAtLeast(null, 'REQUESTER')).toBe(false);
    });
});

describe('canWriteWithPermission()', () => {
    const rank = {
        id: 'r1',
        name: 'Writer',
        level: 1,
        canApprove: false,
        permissions: ['WORK_ORDER_CREATE'],
    };

    it('allows a technician with the requested permission', () => {
        expect(canWriteWithPermission(makeUser('TECHNICIAN', { rank }), 'WORK_ORDER_CREATE')).toBe(true);
    });

    it('denies missing permissions', () => {
        expect(canWriteWithPermission(makeUser('TECHNICIAN', { rank }), 'MAINTENANCE_CREATE')).toBe(false);
    });

    it('enforces the VIEWER and REQUESTER write floor even with a misconfigured rank', () => {
        expect(canWriteWithPermission(makeUser('VIEWER', { rank }), 'WORK_ORDER_CREATE')).toBe(false);
        expect(canWriteWithPermission(makeUser('REQUESTER', { rank }), 'WORK_ORDER_CREATE')).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// canManageRank helper
// ─────────────────────────────────────────────────────────────────────────────

describe('canManageRank()', () => {
    it('returns true for ADMIN', () => {
        expect(canManageRank(makeUser('ADMIN'), 5)).toBe(true);
    });

    it('returns true when target level is above user rank level and within maxManageableLevel', () => {
        const user = makeUser('MANAGER', {
            rank: { id: 'r1', name: 'Chief', level: 2, canApprove: true, maxManageableLevel: 5 },
        });
        expect(canManageRank(user, 3)).toBe(true);
        expect(canManageRank(user, 5)).toBe(true);
    });

    it('returns false when target level is below user rank level', () => {
        const user = makeUser('MANAGER', {
            rank: { id: 'r1', name: 'Chief', level: 3, canApprove: true, maxManageableLevel: 5 },
        });
        // level 2 is lower than user's level 3
        expect(canManageRank(user, 2)).toBe(false);
    });

    it('returns false when maxManageableLevel is null', () => {
        const user = makeUser('MANAGER', {
            rank: { id: 'r1', name: 'Chief', level: 2, canApprove: true, maxManageableLevel: null },
        });
        expect(canManageRank(user, 3)).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// getRankDisplayName helper
// ─────────────────────────────────────────────────────────────────────────────

describe('getRankDisplayName()', () => {
    it('returns name from rank object', () => {
        expect(getRankDisplayName({ id: 'r1', name: 'Captain', level: 1, canApprove: false })).toBe('Captain');
    });

    it('returns the string directly when given a string', () => {
        expect(getRankDisplayName('Chief Engineer')).toBe('Chief Engineer');
    });

    it('returns empty string for null', () => {
        expect(getRankDisplayName(null)).toBe('');
    });

    it('returns empty string for undefined', () => {
        expect(getRankDisplayName(undefined)).toBe('');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Persist / hydration smoke test
// ─────────────────────────────────────────────────────────────────────────────

describe('authStore persistence (partialize)', () => {
    it('partialize strips tokens and sensitive fields', () => {
        const user = makeUser('ADMIN', {
            authzEpoch: 'epoch-secret',
            capabilities: { 'settings.manage': true },
            facilityAssignments: [{ facilityId: 'facility-a' }],
            partAssignments: [{ partId: 'part-a' }],
        });
        useAuthStore.getState().login('secret-access', 'secret-refresh', user);

        // Simulate what zustand persist writes
        const raw = localStorage.getItem('auth-storage');
        // Tokens must NOT be in storage (security rule)
        if (raw) {
            expect(raw).not.toContain('secret-access');
            expect(raw).not.toContain('secret-refresh');
        }
        // isAuthenticated must be persisted (permission helpers need it)
        const stored = JSON.parse(raw || '{}');
        if (stored.state) {
            expect(stored.state.isAuthenticated).toBe(true);
            expect(stored.state.user?.id).toBe('u-1');
            expect(stored.state.user?.facilityAssignments).toEqual([{ facilityId: 'facility-a' }]);
            expect(stored.state.user?.partAssignments).toEqual([{ partId: 'part-a' }]);
            expect(stored.state.user).not.toHaveProperty('authzEpoch');
            expect(stored.state.user).not.toHaveProperty('capabilities');
            expect(stored.state).not.toHaveProperty('isAuthorizationReady');
        }
    });

    it('forces authorization readiness false whenever sanitized state is rehydrated', async () => {
        useAuthStore.setState({ isAuthorizationReady: true });
        localStorage.setItem('auth-storage', JSON.stringify({
            state: {
                isAuthenticated: true,
                isAuthorizationReady: true,
                user: {
                    id: 'u-1',
                    name: 'Persisted User',
                    role: 'ADMIN',
                    companyId: 'c-1',
                    authzEpoch: 'forged-epoch',
                    capabilities: { 'settings.manage': true },
                },
            },
            version: 0,
        }));

        await useAuthStore.persist.rehydrate();

        expect(useAuthStore.getState()).toMatchObject({
            isAuthenticated: true,
            isAuthorizationReady: false,
        });
        expect(useAuthStore.getState().user).not.toHaveProperty('authzEpoch');
        expect(useAuthStore.getState().user).not.toHaveProperty('capabilities');
    });
});
