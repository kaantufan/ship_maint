import { describe, expect, it, vi } from 'vitest';
import { Sector, UserRole } from '@prisma/client';
import { createMobileAuthorizationService } from './mobileAuthorizationService';
import type { MobileAuthContext } from './mobileAuthService';
import type { MobileAccessClaims } from './mobileTokenService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const SESSION_ID = '00000000-0000-4000-8000-000000000004';
const FACILITY_ID = '00000000-0000-4000-8000-000000000005';
const NOW = new Date('2026-08-12T10:00:00.000Z');

function auth(role: UserRole): MobileAuthContext {
    return {
        claims: {
            type: 'mobile_access', clientType: 'MOBILE', companyId: COMPANY_ID, userId: USER_ID, email: 'crew@example.com', role,
            deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion: 'a'.repeat(64), authzWireVersion: 1, iat: 0, exp: 1,
        } satisfies MobileAccessClaims,
        accessToken: 'access',
        authzFingerprint: 'a'.repeat(64),
        device: { id: DEVICE_ID, sessionId: SESSION_ID, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.com', name: 'Crew', role, rank: null },
    };
}

function database() {
    return {
        company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: FACILITY_ID }]) },
        facility: { findMany: vi.fn().mockResolvedValue([{ id: FACILITY_ID, name: 'Vessel One', sector: Sector.MARITIME, slaEnabled: true }]) },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
}

describe('mobile authorization service hostile scope boundaries', () => {
    it('uses the tenant database and active assigned facilities only, never a client-supplied facility list', async () => {
        const db = database();
        const tenantDb = vi.fn(() => db as never);
        const service = createMobileAuthorizationService({ tenantDb, now: () => NOW });

        const snapshot = await service.getSnapshot(auth(UserRole.TECHNICIAN));

        expect(tenantDb).toHaveBeenCalledWith(COMPANY_ID);
        expect(snapshot.principal.assignedFacilityIds).toEqual([FACILITY_ID]);
        expect(db.facility.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: { in: [FACILITY_ID] }, isActive: true, deletedAt: null }),
        }));
        expect(snapshot.facilities[0].manifest.capabilities['settings.manage']).toBe(false);
    });

    it('rejects an inaccessible facility, denied viewer offline writes, and policy-exceeding durations', async () => {
        const service = createMobileAuthorizationService({ tenantDb: () => database() as never, now: () => NOW });
        await expect(service.issueLease(auth(UserRole.TECHNICIAN), '00000000-0000-4000-8000-000000000099', undefined, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
        await expect(service.issueLease(auth(UserRole.VIEWER), FACILITY_ID, undefined, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_OFFLINE_WRITE_FORBIDDEN' });
        await expect(service.issueLease(auth(UserRole.TECHNICIAN), FACILITY_ID, 8, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 400, code: 'MOBILE_LEASE_DURATION_INVALID' });
    });
});
