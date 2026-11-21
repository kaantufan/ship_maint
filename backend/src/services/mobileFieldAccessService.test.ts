import { Sector, UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import type { TenantPrismaClient } from '../config/tenantPrisma';
import type { MobileAuthContext } from './mobileAuthService';
import { MobileApiError } from './mobileAuthService';
import {
    assertMobileAssetReadRole,
    assertMobileMutationRole,
    assertMobileWorkReviewRole,
    assertMobileWorkReadRole,
    mobileRequestScope,
    mobileWorkOrderScope,
    requireMobileCapability,
    resolveMobileFieldFacility,
} from './mobileFieldAccessService';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const FACILITY_ID = '33333333-3333-4333-8333-333333333333';
const FOREIGN_FACILITY_ID = '44444444-4444-4444-8444-444444444444';

function mobileAuth(role: UserRole): MobileAuthContext {
    return {
        claims: {} as MobileAuthContext['claims'],
        accessToken: 'test-access-token',
        authzFingerprint: 'test-authz-version',
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        device: { id: 'device-id', sessionId: 'session-id', userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.test', name: 'Crew', role, rank: null },
    };
}

function dbFixture(assignments: string[], facilityPresent = true): TenantPrismaClient {
    return {
        company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue(assignments.map((facilityId) => ({ facilityId }))) },
        facility: {
            findFirst: vi.fn().mockResolvedValue(facilityPresent ? {
                id: FACILITY_ID,
                name: 'Engine room',
                sector: Sector.MARITIME,
                slaEnabled: false,
            } : null),
        },
    } as unknown as TenantPrismaClient;
}

describe('resolveMobileFieldFacility', () => {
    it('rejects disabled company and field-operation kill switches', async () => {
        for (const features of [{ mobileAccessDisabled: true }, { mobileFieldOperationsDisabled: true }]) {
            const db = dbFixture([FACILITY_ID]);
            (db.company.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: COMPANY_ID, features });
            await expect(resolveMobileFieldFacility(db, mobileAuth(UserRole.TECHNICIAN), FACILITY_ID))
                .rejects.toMatchObject({ statusCode: features.mobileAccessDisabled ? 403 : 503 });
        }
        const missing = dbFixture([FACILITY_ID]);
        (missing.company.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
        await expect(resolveMobileFieldFacility(missing, mobileAuth(UserRole.TECHNICIAN), FACILITY_ID))
            .rejects.toMatchObject({ code: 'MOBILE_ACCESS_DISABLED' });
    });

    it('returns a live facility with role-derived capabilities', async () => {
        const result = await resolveMobileFieldFacility(dbFixture([FACILITY_ID]), mobileAuth(UserRole.TECHNICIAN), FACILITY_ID);
        expect(result).toMatchObject({ id: FACILITY_ID, name: 'Engine room', sector: Sector.MARITIME });
        expect(result.capabilities).toBeTypeOf('object');
    });
    it('denies a non-admin foreign facility before it queries that facility', async () => {
        const db = dbFixture([FACILITY_ID]);

        await expect(resolveMobileFieldFacility(db, mobileAuth(UserRole.TECHNICIAN), FOREIGN_FACILITY_ID))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' } satisfies Partial<MobileApiError>);

        expect(db.facility.findFirst).not.toHaveBeenCalled();
    });

    it('keeps tenant administrators confined to active facilities in their tenant', async () => {
        const db = dbFixture([], false);

        await expect(resolveMobileFieldFacility(db, mobileAuth(UserRole.ADMIN), FACILITY_ID))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' } satisfies Partial<MobileApiError>);
        expect(db.facility.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: FACILITY_ID, isActive: true, deletedAt: null },
        }));
    });

    it('enforces capability and role helpers and builds least-privilege scopes', () => {
        const admin = mobileAuth(UserRole.ADMIN);
        const viewer = mobileAuth(UserRole.VIEWER);
        const requester = mobileAuth(UserRole.REQUESTER);
        const technician = mobileAuth(UserRole.TECHNICIAN);
        const facility = {
            id: FACILITY_ID,
            name: 'Engine room',
            sector: Sector.MARITIME,
            slaEnabled: false,
            capabilities: { 'work-orders.read': false },
        } as never;
        expect(() => requireMobileCapability(facility, 'work-orders.read')).toThrow('not enabled');
        expect(() => assertMobileMutationRole(viewer)).toThrow('read-only');
        expect(() => assertMobileMutationRole(admin)).not.toThrow();
        expect(() => assertMobileWorkReadRole(requester)).toThrow('limited to owned requests');
        expect(() => assertMobileAssetReadRole(requester)).toThrow('limited to owned requests');
        expect(mobileWorkOrderScope(technician, FACILITY_ID, 'work-order')).toEqual({
            id: 'work-order', facilityId: FACILITY_ID, deletedAt: null, assignedToId: USER_ID,
        });
        expect(mobileWorkOrderScope(admin, FACILITY_ID)).toEqual({ facilityId: FACILITY_ID, deletedAt: null });
        expect(mobileRequestScope(requester, FACILITY_ID, 'request')).toEqual({
            id: 'request', facilityId: FACILITY_ID, createdById: USER_ID, deletedAt: null,
        });
    });

    it.each([
        [UserRole.MANAGER, true],
        [UserRole.ADMIN, true],
        [UserRole.SUPER_ADMIN, true],
        [UserRole.TECHNICIAN, false],
        [UserRole.VIEWER, false],
        [UserRole.REQUESTER, false],
    ])('enforces the exact live mobile work-review role for %s', (role, allowed) => {
        const action = () => assertMobileWorkReviewRole(mobileAuth(role));
        if (allowed) expect(action).not.toThrow();
        else expect(action).toThrow(expect.objectContaining({ code: 'MOBILE_APPROVAL_FORBIDDEN' }));
    });
});
