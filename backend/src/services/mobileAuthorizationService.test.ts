import { describe, expect, it, vi } from 'vitest';
import { Sector, UserRole } from '@prisma/client';
import { FacilityCapabilityManifestSchema } from '@neryth/shared/mobile';
import { createMobileAuthorizationService } from './mobileAuthorizationService';
import { type MobileAuthContext } from './mobileAuthService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const SESSION_ID = '00000000-0000-4000-8000-000000000004';
const FACILITY_ID = '00000000-0000-4000-8000-000000000005';
const NOW = new Date('2026-08-04T20:00:00.000Z');

function auth(role: UserRole): MobileAuthContext {
    return {
        claims: {} as any,
        accessToken: 'access',
        authzFingerprint: 'a'.repeat(64),
        device: { id: DEVICE_ID, sessionId: SESSION_ID, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.com', name: 'Crew', role, rank: null },
    };
}

function database(features: Record<string, unknown> = {}, sector: Sector = Sector.MARITIME) {
    return {
        company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: FACILITY_ID }]) },
        facility: {
            findMany: vi.fn().mockResolvedValue([{ id: FACILITY_ID, name: 'Vessel One', sector, slaEnabled: true }]),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
    };
}

describe('mobile authorization snapshots', () => {
    it.each(Object.values(UserRole))('derives current facility capability manifests for tenant role %s', async (role) => {
        const db = database();
        const service = createMobileAuthorizationService({ tenantDb: () => db, now: () => NOW });
        const snapshot = await service.getSnapshot(auth(role));

        expect(snapshot.principal.role).toBe(role);
        expect(snapshot.principal.assignedFacilityIds).toEqual([FACILITY_ID]);
        expect(snapshot.protocolSupport).toEqual({ current: 2, minimum: 1, supported: [1, 2] });
        expect(FacilityCapabilityManifestSchema.parse(snapshot.facilities[0].manifest)).toEqual(snapshot.facilities[0].manifest);
        expect(snapshot.facilities[0].manifest.sector).toBe(Sector.MARITIME);
        expect(snapshot.facilities[0].manifest.capabilities['settings.manage']).toBe(false);
        expect(snapshot.facilities[0].manifest.capabilities['tenant.access.manage']).toBe(false);
        if (role !== UserRole.ADMIN && role !== UserRole.SUPER_ADMIN) {
            expect(db.facilityAssignment.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ userId: USER_ID }),
            }));
        }
    });

    it('derives sector capabilities independently per current facility instead of hardcoding maritime', async () => {
        const db = database({}, Sector.MANUFACTURING);
        const service = createMobileAuthorizationService({ tenantDb: () => db, now: () => NOW });
        const snapshot = await service.getSnapshot(auth(UserRole.TECHNICIAN));

        expect(snapshot.facilities[0].manifest.sector).toBe(Sector.MANUFACTURING);
        expect(snapshot.facilities[0].manifest.terminology).toMatchObject({ facility: expect.any(String), part: expect.any(String) });
        expect(snapshot.facilities[0].manifest.capabilities['work-orders.write']).toBe(true);
    });

    it.each(Object.values(Sector))('keeps capability/terminology manifests facility-authoritative for sector %s', async (sector) => {
        const db = database({}, sector);
        const service = createMobileAuthorizationService({ tenantDb: () => db, now: () => NOW });
        const snapshot = await service.getSnapshot(auth(UserRole.TECHNICIAN));

        expect(snapshot.facilities[0].manifest.sector).toBe(sector);
        expect(snapshot.facilities[0].manifest.terminology).toMatchObject({
            facility: expect.any(String),
            part: expect.any(String),
            workOrder: expect.any(String),
        });
        expect(FacilityCapabilityManifestSchema.safeParse(snapshot.facilities[0].manifest).success).toBe(true);
    });

    it('binds a seven-day default lease to current tenant, principal, device, facility, protocol and full fingerprint', async () => {
        const db = database();
        const service = createMobileAuthorizationService({ tenantDb: () => db, now: () => NOW });
        const result = await service.issueLease(auth(UserRole.TECHNICIAN), FACILITY_ID, undefined, { ipAddress: '127.0.0.1' });

        expect(result.lease).toMatchObject({
            companyId: COMPANY_ID,
            principalId: USER_ID,
            deviceId: DEVICE_ID,
            facilityId: FACILITY_ID,
            protocolVersion: 2,
        });
        expect(Date.parse(result.lease.expiresAt) - Date.parse(result.lease.issuedAt)).toBe(7 * 24 * 60 * 60 * 1000);
        expect(result.authorizationRevision).toBe('a'.repeat(64));
        expect(result.leaseToken).toEqual(expect.any(String));
        expect(db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_OFFLINE_LEASE_ISSUED', facilityId: FACILITY_ID }),
        }));
    });

    it('negotiates protocol N-1 consistently across snapshot, bootstrap, manifest and lease boundaries', async () => {
        const db = database();
        const service = createMobileAuthorizationService({ tenantDb: () => db, now: () => NOW });

        const snapshot = await service.getSnapshot(auth(UserRole.TECHNICIAN), 1);
        expect(snapshot.principal.protocolVersion).toBe(1);
        expect(snapshot.facilities[0].manifest.protocolVersion).toBe(1);

        const lease = await service.issueLease(
            auth(UserRole.TECHNICIAN),
            FACILITY_ID,
            undefined,
            { ipAddress: '127.0.0.1' },
            1,
        );
        expect(lease.lease.protocolVersion).toBe(1);

        const bootstrap = await service.bootstrap(auth(UserRole.TECHNICIAN), { ipAddress: '127.0.0.1' }, 1);
        expect(bootstrap.principal.protocolVersion).toBe(1);
        expect(bootstrap.facilities[0].manifest.protocolVersion).toBe(1);
        expect(bootstrap.leases[0].lease.protocolVersion).toBe(1);
    });

    it('rejects foreign facilities, offline-ineligible roles, and durations beyond the tenant policy', async () => {
        const service = createMobileAuthorizationService({ tenantDb: () => database(), now: () => NOW });
        await expect(service.issueLease(auth(UserRole.TECHNICIAN), '00000000-0000-4000-8000-000000000099', undefined, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
        await expect(service.issueLease(auth(UserRole.VIEWER), FACILITY_ID, undefined, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_OFFLINE_WRITE_FORBIDDEN' });
        await expect(service.issueLease(auth(UserRole.REQUESTER), FACILITY_ID, undefined, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_OFFLINE_WRITE_FORBIDDEN' });
        await expect(service.issueLease(auth(UserRole.TECHNICIAN), FACILITY_ID, 8, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 400, code: 'MOBILE_LEASE_DURATION_INVALID' });
    });
});
