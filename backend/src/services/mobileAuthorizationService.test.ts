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
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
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

    it('fails closed for missing tenant state, no facilities and tenant kill switches', async () => {
        const missing = database();
        missing.company.findFirst.mockResolvedValue(null);
        await expect(createMobileAuthorizationService({ tenantDb: () => missing as never }).getSnapshot(auth(UserRole.ADMIN)))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_AUTH_FAILED' });

        const empty = database();
        empty.facility.findMany.mockResolvedValue([]);
        await expect(createMobileAuthorizationService({ tenantDb: () => empty as never }).getSnapshot(auth(UserRole.ADMIN)))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_NO_FACILITY_ACCESS' });

        const disabled = database();
        disabled.company.findFirst.mockResolvedValue({ id: COMPANY_ID, features: { mobileOfflineWritesDisabled: true } });
        await expect(createMobileAuthorizationService({ tenantDb: () => disabled as never }).issueLease(
            auth(UserRole.TECHNICIAN), FACILITY_ID, 1, { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_OFFLINE_DISABLED' });
    });

    it('returns the exact six mobile client kill switches from their tenant feature flags', async () => {
        const db = database();
        db.company.findFirst.mockResolvedValue({
            id: COMPANY_ID,
            features: {
                mobileAccessDisabled: true,
                mobileOfflineWritesDisabled: true,
                mobilePushRegistrationDisabled: true,
                mobilePushDeliveryDisabled: true,
                mobileFieldOperationsDisabled: true,
                mobileRealtimeDisabled: true,
            },
        });

        const snapshot = await createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW })
            .getSnapshot(auth(UserRole.TECHNICIAN));

        expect(snapshot.killSwitches).toEqual({
            mobileAccessDisabled: true,
            offlineWritesDisabled: true,
            pushRegistrationDisabled: true,
            pushDeliveryDisabled: true,
            fieldOperationsDisabled: true,
            realtimeDisabled: true,
        });
    });

    it.each([
        ['mobileAccessDisabled', { mobileAccessDisabled: true, offlineWritesDisabled: false, pushRegistrationDisabled: false, pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: false }],
        ['mobileOfflineWritesDisabled', { mobileAccessDisabled: false, offlineWritesDisabled: true, pushRegistrationDisabled: false, pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: false }],
        ['mobilePushRegistrationDisabled', { mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: true, pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: false }],
        ['mobilePushDeliveryDisabled', { mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false, pushDeliveryDisabled: true, fieldOperationsDisabled: false, realtimeDisabled: false }],
        ['mobileFieldOperationsDisabled', { mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false, pushDeliveryDisabled: false, fieldOperationsDisabled: true, realtimeDisabled: false }],
        ['mobileRealtimeDisabled', { mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false, pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: true }],
    ])('maps only %s to its matching mobile client kill switch', async (featureFlag, expectedKillSwitches) => {
        const db = database();
        db.company.findFirst.mockResolvedValue({ id: COMPANY_ID, features: { [featureFlag]: true } });

        const snapshot = await createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW })
            .getSnapshot(auth(UserRole.TECHNICIAN));

        expect(snapshot.killSwitches).toEqual(expectedKillSwitches);
    });

    it('issues a bounded offline lease, records its audit and bootstraps every eligible facility', async () => {
        const db = database();
        db.company.findFirst.mockResolvedValue({ id: COMPANY_ID, features: { mobile: { offlineLeaseDays: 3 } } });
        const service = createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW });
        const lease = await service.issueLease(auth(UserRole.TECHNICIAN), FACILITY_ID, 2, {
            ipAddress: '127.0.0.1', requestId: 'request-1',
        });
        expect(lease.lease).toMatchObject({ facilityId: FACILITY_ID, allowedOperationTypes: expect.any(Array) });
        expect(lease.leaseToken).toEqual(expect.any(String));
        expect(db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ facilityId: FACILITY_ID, requestId: 'request-1', metadata: { days: 2, protocolVersion: 2 } }),
        }));

        const bootstrap = await service.bootstrap(auth(UserRole.TECHNICIAN), { ipAddress: '127.0.0.1' });
        expect(bootstrap.leases).toHaveLength(1);
        expect(bootstrap.offlineLeasePolicy.defaultDays).toBe(3);
    });

    it('keeps protocol-v1 bootstrap readable without issuing a new lease and rejects direct v1 lease creation', async () => {
        const db = database();
        const service = createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW });

        await expect(service.bootstrap(auth(UserRole.TECHNICIAN), { ipAddress: '127.0.0.1' }, 1))
            .resolves.toMatchObject({ principal: { protocolVersion: 1 }, leases: [] });
        expect(db.activityLog.create).not.toHaveBeenCalled();

        await expect(service.issueLease(
            auth(UserRole.TECHNICIAN), FACILITY_ID, 1, { ipAddress: '127.0.0.1' }, 1,
        )).rejects.toMatchObject({ statusCode: 426, code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' });
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('returns no leases for viewers and tolerates requester facilities that cannot write offline', async () => {
        const service = createMobileAuthorizationService({ tenantDb: () => database() as never, now: () => NOW });
        await expect(service.bootstrap(auth(UserRole.VIEWER), { ipAddress: 'x' })).resolves.toMatchObject({ leases: [] });
        await expect(service.bootstrap(auth(UserRole.REQUESTER), { ipAddress: 'x' })).resolves.toMatchObject({ leases: [] });
    });
});
