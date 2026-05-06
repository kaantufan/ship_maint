/**
 * INTEGRATION TEST — RBAC Matrix
 *
 * V6 6-role hierarchy:
 *   SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER
 *
 * Coverage:
 *   - getRoleLevel / isRoleAtLeast (pure)
 *   - canAssignRole (delegate downward only)
 *   - isSelfRoleElevation (block self promote)
 *   - getRoleCapabilities (deny-by-default matrix)
 *   - requireRole middleware (response shape, status codes)
 *
 * V6 CLAUDE.md blocking rules tested:
 *   1. REQUESTER cannot see costs / assignments
 *   2. VIEWER no write access
 *   3. TECHNICIAN cannot modify PM / approve WO
 *   4. MANAGER cannot change company settings / billing
 *   5. ADMIN cannot manage sectors / feature flags
 *   6. Only SUPER_ADMIN manages sectors / feature flags
 *   7-8. Self-elevation blocked
 *   9. Non-admin sees only assigned facilities (covered in facility-isolation)
 *  10. Facility creation is ADMIN-only
 */

import { describe, it, expect, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';
import {
    getRoleLevel,
    isRoleAtLeast,
    canAssignRole,
    isAdminRole,
    getRoleCapabilities,
    isSelfRoleElevation,
    ROLE_HIERARCHY,
    ROLE_CAPABILITIES,
} from '../../config/rbac';
import { requireRole } from '../../middleware/requireRole';

// ─── Helpers ──────────────────────────────────────────────────────────
function makeReq(user?: any): Request {
    return { user } as Request;
}
function makeRes(): Response {
    const res: any = {};
    res.status = vi.fn(() => res);
    res.json = vi.fn(() => res);
    return res;
}

describe('RBAC — Role Hierarchy Pure Functions', () => {
    describe('RBAC-PURE-01: getRoleLevel returns correct ordinals', () => {
        it.each([
            [UserRole.REQUESTER, 0],
            [UserRole.VIEWER, 1],
            [UserRole.TECHNICIAN, 2],
            [UserRole.MANAGER, 3],
            [UserRole.ADMIN, 4],
            [UserRole.SUPER_ADMIN, 5],
        ])('%s → level %i', (role, expected) => {
            expect(getRoleLevel(role)).toBe(expected);
        });

        it('returns -1 for unknown role', () => {
            expect(getRoleLevel('UNKNOWN' as any)).toBe(-1);
        });
    });

    describe('RBAC-PURE-02: isRoleAtLeast monotonic ordering', () => {
        it('SUPER_ADMIN ≥ everyone', () => {
            for (const role of ROLE_HIERARCHY) {
                expect(isRoleAtLeast(UserRole.SUPER_ADMIN, role)).toBe(true);
            }
        });

        it('REQUESTER ≥ only REQUESTER', () => {
            expect(isRoleAtLeast(UserRole.REQUESTER, UserRole.REQUESTER)).toBe(true);
            expect(isRoleAtLeast(UserRole.REQUESTER, UserRole.VIEWER)).toBe(false);
            expect(isRoleAtLeast(UserRole.REQUESTER, UserRole.SUPER_ADMIN)).toBe(false);
        });

        it('TECHNICIAN ≥ VIEWER and REQUESTER, < MANAGER', () => {
            expect(isRoleAtLeast(UserRole.TECHNICIAN, UserRole.VIEWER)).toBe(true);
            expect(isRoleAtLeast(UserRole.TECHNICIAN, UserRole.REQUESTER)).toBe(true);
            expect(isRoleAtLeast(UserRole.TECHNICIAN, UserRole.MANAGER)).toBe(false);
        });
    });

    describe('RBAC-PURE-03: canAssignRole — only equal-or-lower assignment', () => {
        it('ADMIN can assign MANAGER, TECHNICIAN, VIEWER, REQUESTER', () => {
            expect(canAssignRole(UserRole.ADMIN, UserRole.MANAGER)).toBe(true);
            expect(canAssignRole(UserRole.ADMIN, UserRole.TECHNICIAN)).toBe(true);
            expect(canAssignRole(UserRole.ADMIN, UserRole.VIEWER)).toBe(true);
            expect(canAssignRole(UserRole.ADMIN, UserRole.REQUESTER)).toBe(true);
        });

        it('ADMIN can also assign ADMIN (same level)', () => {
            expect(canAssignRole(UserRole.ADMIN, UserRole.ADMIN)).toBe(true);
        });

        it('ADMIN CANNOT assign SUPER_ADMIN', () => {
            expect(canAssignRole(UserRole.ADMIN, UserRole.SUPER_ADMIN)).toBe(false);
        });

        it('MANAGER CANNOT assign ADMIN or above', () => {
            expect(canAssignRole(UserRole.MANAGER, UserRole.ADMIN)).toBe(false);
            expect(canAssignRole(UserRole.MANAGER, UserRole.SUPER_ADMIN)).toBe(false);
        });

        it('TECHNICIAN CANNOT assign anyone above their level', () => {
            expect(canAssignRole(UserRole.TECHNICIAN, UserRole.MANAGER)).toBe(false);
            expect(canAssignRole(UserRole.TECHNICIAN, UserRole.ADMIN)).toBe(false);
        });
    });

    describe('RBAC-PURE-04: isSelfRoleElevation blocks promote-self', () => {
        it('self promotion → true (blocked)', () => {
            expect(
                isSelfRoleElevation('user-1', 'user-1', UserRole.MANAGER, UserRole.ADMIN)
            ).toBe(true);
        });

        it('self demotion → false (allowed; not an elevation)', () => {
            expect(
                isSelfRoleElevation('user-1', 'user-1', UserRole.ADMIN, UserRole.MANAGER)
            ).toBe(false);
        });

        it('different user → false (not self)', () => {
            expect(
                isSelfRoleElevation('user-1', 'user-2', UserRole.MANAGER, UserRole.ADMIN)
            ).toBe(false);
        });

        it('same level reassignment to self → false (no elevation)', () => {
            expect(
                isSelfRoleElevation('user-1', 'user-1', UserRole.ADMIN, UserRole.ADMIN)
            ).toBe(false);
        });
    });

    describe('RBAC-PURE-05: isAdminRole boundary', () => {
        it('ADMIN and SUPER_ADMIN return true', () => {
            expect(isAdminRole(UserRole.ADMIN)).toBe(true);
            expect(isAdminRole(UserRole.SUPER_ADMIN)).toBe(true);
        });

        it('MANAGER returns false', () => {
            expect(isAdminRole(UserRole.MANAGER)).toBe(false);
        });

        it.each([UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
            '%s returns false',
            (role) => {
                expect(isAdminRole(role)).toBe(false);
            }
        );
    });
});

describe('RBAC — Capability Matrix (V6 Blocking Rules)', () => {
    describe('Rule 1: REQUESTER cannot see costs or assignments', () => {
        it('REQUESTER.canSeeCosts === false', () => {
            const caps = getRoleCapabilities(UserRole.REQUESTER);
            expect(caps.canSeeCosts).toBe(false);
            expect(caps.canSeeAssignments).toBe(false);
        });
    });

    describe('Rule 2: VIEWER has no write access', () => {
        it('VIEWER.canWrite === false', () => {
            expect(getRoleCapabilities(UserRole.VIEWER).canWrite).toBe(false);
        });

        it('VIEWER cannot modify PM, approve WO, or anything else', () => {
            const caps = getRoleCapabilities(UserRole.VIEWER);
            expect(caps.canModifyPMSchedules).toBe(false);
            expect(caps.canApproveWorkOrders).toBe(false);
            expect(caps.canChangeCompanySettings).toBe(false);
            expect(caps.canCreateFacilities).toBe(false);
        });
    });

    describe('Rule 3: TECHNICIAN cannot modify PM or approve WO', () => {
        it('TECHNICIAN.canModifyPMSchedules === false', () => {
            const caps = getRoleCapabilities(UserRole.TECHNICIAN);
            expect(caps.canModifyPMSchedules).toBe(false);
            expect(caps.canApproveWorkOrders).toBe(false);
        });

        it('TECHNICIAN.canWrite === true (can write to WO/checklist)', () => {
            expect(getRoleCapabilities(UserRole.TECHNICIAN).canWrite).toBe(true);
        });
    });

    describe('Rule 4: MANAGER cannot change company settings or billing', () => {
        it('MANAGER.canChangeCompanySettings === false', () => {
            const caps = getRoleCapabilities(UserRole.MANAGER);
            expect(caps.canChangeCompanySettings).toBe(false);
            expect(caps.canManageBilling).toBe(false);
        });

        it('MANAGER.canApproveWorkOrders === true (allowed)', () => {
            expect(getRoleCapabilities(UserRole.MANAGER).canApproveWorkOrders).toBe(true);
        });
    });

    describe('Rule 5: ADMIN cannot manage sectors or feature flags', () => {
        it('ADMIN.canManageSectors === false', () => {
            const caps = getRoleCapabilities(UserRole.ADMIN);
            expect(caps.canManageSectors).toBe(false);
            expect(caps.canManageFeatureFlags).toBe(false);
        });

        it('ADMIN.canCreateFacilities === true (Rule 10)', () => {
            expect(getRoleCapabilities(UserRole.ADMIN).canCreateFacilities).toBe(true);
        });
    });

    describe('Rule 6: Only SUPER_ADMIN manages sectors/feature flags', () => {
        it('SUPER_ADMIN.canManageSectors === true', () => {
            const caps = getRoleCapabilities(UserRole.SUPER_ADMIN);
            expect(caps.canManageSectors).toBe(true);
            expect(caps.canManageFeatureFlags).toBe(true);
        });

        it('All other roles canManageSectors === false', () => {
            for (const role of ROLE_HIERARCHY) {
                if (role === UserRole.SUPER_ADMIN) continue;
                expect(getRoleCapabilities(role).canManageSectors).toBe(false);
            }
        });
    });

    describe('Rule 10: Facility creation is ADMIN-only', () => {
        it('Only ADMIN and SUPER_ADMIN have canCreateFacilities=true', () => {
            for (const role of ROLE_HIERARCHY) {
                const expected = role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
                expect(ROLE_CAPABILITIES[role].canCreateFacilities).toBe(expected);
            }
        });
    });

    describe('Rule 9: Non-admin only sees assigned facilities', () => {
        it('canAccessAllFacilities only true for ADMIN/SUPER_ADMIN', () => {
            for (const role of ROLE_HIERARCHY) {
                const expected = role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
                expect(ROLE_CAPABILITIES[role].canAccessAllFacilities).toBe(expected);
            }
        });
    });
});

describe('RBAC — requireRole middleware', () => {
    describe('Returns 401 when not authenticated', () => {
        it('no req.user → 401 NOT_AUTHENTICATED', () => {
            const mw = requireRole('TECHNICIAN');
            const req = makeReq();
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(res.status).toHaveBeenCalledWith(401);
            expect((res.json as any).mock.calls[0][0].error.code).toBe('NOT_AUTHENTICATED');
            expect(next).not.toHaveBeenCalled();
        });
    });

    describe('Returns 403 when role insufficient', () => {
        it('REQUESTER calling TECHNICIAN-required → 403', () => {
            const mw = requireRole('TECHNICIAN');
            const req = makeReq({ id: 'u1', role: UserRole.REQUESTER });
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(res.status).toHaveBeenCalledWith(403);
            expect((res.json as any).mock.calls[0][0].error.code).toBe('INSUFFICIENT_ROLE');
            expect(next).not.toHaveBeenCalled();
        });

        it('TECHNICIAN calling MANAGER-required → 403', () => {
            const mw = requireRole('MANAGER');
            const req = makeReq({ id: 'u1', role: UserRole.TECHNICIAN });
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(res.status).toHaveBeenCalledWith(403);
        });

        it('MANAGER calling ADMIN-required → 403', () => {
            const mw = requireRole('ADMIN');
            const req = makeReq({ id: 'u1', role: UserRole.MANAGER });
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(res.status).toHaveBeenCalledWith(403);
        });

        it('ADMIN calling SUPER_ADMIN-required → 403', () => {
            const mw = requireRole('SUPER_ADMIN');
            const req = makeReq({ id: 'u1', role: UserRole.ADMIN });
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(res.status).toHaveBeenCalledWith(403);
        });
    });

    describe('Calls next() when role sufficient', () => {
        it.each([
            [UserRole.SUPER_ADMIN, 'TECHNICIAN'],
            [UserRole.ADMIN, 'TECHNICIAN'],
            [UserRole.MANAGER, 'TECHNICIAN'],
            [UserRole.TECHNICIAN, 'TECHNICIAN'],
            [UserRole.SUPER_ADMIN, 'SUPER_ADMIN'],
            [UserRole.ADMIN, 'MANAGER'],
        ])('user=%s passing requireRole(%s)', (userRole, minRole) => {
            const mw = requireRole(minRole as any);
            const req = makeReq({ id: 'u1', role: userRole });
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(next).toHaveBeenCalledOnce();
            expect(res.status).not.toHaveBeenCalled();
        });
    });

    describe('Edge cases', () => {
        it('Same-level role calling same-level requireRole → allowed', () => {
            const mw = requireRole('MANAGER');
            const req = makeReq({ id: 'u1', role: UserRole.MANAGER });
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(next).toHaveBeenCalledOnce();
        });

        it('REQUESTER (lowest) calling REQUESTER → allowed', () => {
            const mw = requireRole('REQUESTER');
            const req = makeReq({ id: 'u1', role: UserRole.REQUESTER });
            const res = makeRes();
            const next = vi.fn();
            mw(req, res, next);
            expect(next).toHaveBeenCalledOnce();
        });
    });
});
