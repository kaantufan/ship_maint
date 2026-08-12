import { Sector, UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import type { TenantPrismaClient } from '../config/tenantPrisma';
import type { MobileAuthContext } from './mobileAuthService';
import { MobileApiError } from './mobileAuthService';
import { resolveMobileFieldFacility } from './mobileFieldAccessService';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const FACILITY_ID = '33333333-3333-4333-8333-333333333333';
const FOREIGN_FACILITY_ID = '44444444-4444-4444-8444-444444444444';

function mobileAuth(role: UserRole): MobileAuthContext {
    return {
        claims: {} as MobileAuthContext['claims'],
        accessToken: 'test-access-token',
        authzFingerprint: 'test-authz-version',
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
});
