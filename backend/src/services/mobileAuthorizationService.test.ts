import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sector, UserRole } from '@prisma/client';
import {
    MobileBootstrapResponseSchema,
    MobileBootstrapV2ResponseSchema,
    MobileLeaseResponseSchema,
    MobileLeaseV2ResponseSchema,
    MobileMeResponseSchema,
    MobileMeV2ResponseSchema,
} from '@neryth/shared/mobile';
import { createMobileAuthorizationService } from './mobileAuthorizationService';
import { MobileApiError, mobileAuthService, type MobileAuthContext } from './mobileAuthService';
import type { MobileAccessClaims } from './mobileTokenService';
import {
    assertMobileDomainMutationAllowed,
    type MobileAccountAuthorityPrincipal,
} from './mobileAccountAuthorityService';
import { buildUserAuthorizationVersion, type UserAuthorizationState } from '../utils/userAuthorizationVersion';

vi.mock('./mobileAccountAuthorityService', async (importOriginal) => ({
    ...await importOriginal<typeof import('./mobileAccountAuthorityService')>(),
    assertMobileDomainMutationAllowed: vi.fn(),
}));

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const SESSION_ID = '00000000-0000-4000-8000-000000000004';
const FACILITY_ID = '00000000-0000-4000-8000-000000000005';
const ASSIGNMENT_ID = '00000000-0000-4000-8000-000000000006';
const NOW = new Date('2026-08-12T10:00:00.000Z');
const DATABASE_NOW = new Date('2026-08-12T11:00:00.000Z');
const ACCOUNT_ACCESS_REVISION = 'b'.repeat(64);

beforeEach(() => {
    vi.mocked(assertMobileDomainMutationAllowed).mockReset().mockImplementation(async () => (
        fullAuthority(livePrincipal(UserRole.TECHNICIAN))
    ));
});

function livePrincipal(
    role: UserRole,
    features: Record<string, unknown> = {},
    overrides: Partial<MobileAccountAuthorityPrincipal> = {},
): MobileAccountAuthorityPrincipal {
    return {
        id: USER_ID,
        companyId: COMPANY_ID,
        email: 'current-crew@example.com',
        passwordHash: 'hashed-password',
        name: 'Current Crew',
        role,
        invitedById: null,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-08-12T10:59:00.000Z'),
        rank: null,
        company: {
            id: COMPANY_ID,
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
            suspendedAt: null,
            subscriptionStartDate: new Date('2026-01-01T00:00:00.000Z'),
            supportEmail: null,
            supportUrl: null,
            features: features as MobileAccountAuthorityPrincipal['company']['features'],
            updatedAt: new Date('2026-08-12T10:59:00.000Z'),
            subscription: {
                id: '00000000-0000-4000-8000-000000000020',
                companyId: COMPANY_ID,
                status: 'ACTIVE',
                source: 'ADMIN',
                trialStartedAt: null,
                trialEndsAt: null,
                readOnlyEndsAt: null,
                currentPeriodEnd: null,
                canceledAt: null,
                endedAt: null,
                version: 1,
                updatedAt: new Date('2026-08-12T10:59:00.000Z'),
            },
            selfServiceEnrollment: null,
        },
        ...overrides,
    };
}

function fullAuthority(
    principal: MobileAccountAuthorityPrincipal,
    databaseNow = DATABASE_NOW,
) {
    return {
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        databaseNow,
        graphStatus: 'SCOPED',
        principal,
    } as const;
}

function lifecyclePrincipal(
    state: 'TRIAL' | 'ACTIVE',
    boundary: Date,
): MobileAccountAuthorityPrincipal {
    const principal = livePrincipal(UserRole.TECHNICIAN);
    principal.company = {
        ...principal.company,
        status: state === 'TRIAL' ? 'trial' : 'active',
        subscriptionEndDate: boundary,
        trialEndsAt: state === 'TRIAL' ? boundary : null,
        subscription: {
            id: '00000000-0000-4000-8000-000000000020',
            companyId: COMPANY_ID,
            status: state === 'TRIAL' ? 'TRIALING' : 'ACTIVE',
            source: 'ADMIN',
            trialStartedAt: state === 'TRIAL' ? new Date('2026-08-01T00:00:00.000Z') : null,
            trialEndsAt: state === 'TRIAL' ? boundary : null,
            readOnlyEndsAt: null,
            currentPeriodEnd: boundary,
            canceledAt: null,
            endedAt: null,
            version: 1,
            updatedAt: new Date('2026-08-12T10:59:00.000Z'),
        },
    };
    return principal;
}

function boundedAuthority(
    state: 'TRIAL' | 'ACTIVE',
    boundary: Date,
    databaseNow = DATABASE_NOW,
) {
    const principal = lifecyclePrincipal(state, boundary);
    return {
        ...fullAuthority(principal, databaseNow),
        accountAccess: {
            state,
            mode: 'FULL',
            dates: {
                trialStartedAt: state === 'TRIAL' ? '2026-08-01T00:00:00.000Z' : null,
                trialEndsAt: state === 'TRIAL' ? boundary.toISOString() : null,
                readOnlyEndsAt: null,
            },
            support: { email: null, url: null },
            checkoutEnabled: false,
        },
    } as const;
}

function auth(
    role: UserRole,
    principal = livePrincipal(role),
    contractVersion: 1 | 2 = 2,
): MobileAuthContext {
    const authzFingerprint = buildUserAuthorizationVersion(principal as unknown as UserAuthorizationState);
    return {
        claims: {
            type: 'mobile_access', clientType: 'MOBILE', companyId: COMPANY_ID, userId: USER_ID, email: 'crew@example.com', role,
            deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion: authzFingerprint, authzWireVersion: 1, iat: 0, exp: 1,
        } satisfies MobileAccessClaims,
        accessToken: 'access',
        authzFingerprint,
        contractVersion,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: ACCOUNT_ACCESS_REVISION,
        device: { id: DEVICE_ID, sessionId: SESSION_ID, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.com', name: 'Crew', role, rank: null },
    };
}

function database(options: { assignment?: boolean; device?: boolean; facility?: boolean } = {}) {
    const transactionDb = {
        company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: FACILITY_ID }]) },
        facility: {
            findMany: vi.fn().mockResolvedValue([{ id: FACILITY_ID, name: 'Vessel One', sector: Sector.MARITIME, slaEnabled: true }]),
            findFirst: vi.fn().mockResolvedValue(options.facility === false
                ? null
                : { id: FACILITY_ID, name: 'Vessel One', sector: Sector.MARITIME, slaEnabled: true }),
        },
        mobileDevice: {
            findFirst: vi.fn().mockResolvedValue(options.device === false ? null : { id: DEVICE_ID }),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
        $queryRaw: vi.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query.strings?.join(' ') ?? '';
            if (sql.includes('mobile_devices')) return options.device === false ? [] : [{ id: DEVICE_ID }];
            if (sql.includes('facility_assignments')) return options.assignment === false ? [] : [{ id: ASSIGNMENT_ID }];
            if (sql.includes('facilities')) return options.facility === false ? [] : [{ id: FACILITY_ID }];
            return [];
        }),
    };
    return {
        ...transactionDb,
        $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(transactionDb)),
        transactionDb,
    };
}

describe('mobile authorization service hostile scope boundaries', () => {
    it('checks live account authority before any offline lease state and rejects read-only accounts', async () => {
        const db = database();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'),
        );

        const service = createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW });

        await expect(service.issueLease(
            auth(UserRole.TECHNICIAN),
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCOUNT_READ_ONLY' });
        expect(assertMobileDomainMutationAllowed).toHaveBeenCalledWith(db.transactionDb, {
            companyId: COMPANY_ID,
            principalId: USER_ID,
        });
        expect(vi.mocked(assertMobileDomainMutationAllowed).mock.invocationCallOrder[0])
            .toBeLessThan(db.mobileDevice.findFirst.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER);
        expect(db.company.findFirst).not.toHaveBeenCalled();
        expect(db.facilityAssignment.findMany).not.toHaveBeenCalled();
        expect(db.facility.findMany).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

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

    it('projects exact legacy snapshots and strict v2 account context without additive legacy fields', async () => {
        const service = createMobileAuthorizationService({ tenantDb: () => database() as never, now: () => NOW });
        const legacyAuth = auth(UserRole.TECHNICIAN, undefined, 1);
        const currentAuth = auth(UserRole.TECHNICIAN);

        const legacy = await service.getSnapshot(legacyAuth, 1, 1);
        const current = await service.getSnapshot(currentAuth, 2, 2);

        expect(MobileMeResponseSchema.safeParse(legacy).success).toBe(true);
        expect(MobileMeV2ResponseSchema.safeParse(current).success).toBe(true);
        expect(legacy).not.toHaveProperty('accountAccess');
        expect(legacy).not.toHaveProperty('accountAccessRevision');
        expect(current).toMatchObject({
            accountAccess: currentAuth.accountAccess,
            accountAccessRevision: ACCOUNT_ACCESS_REVISION,
        });
    });

    it('rejects a requested response contract that differs from the authenticated session contract', async () => {
        const db = database();
        const service = createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW });

        await expect(service.getSnapshot(auth(UserRole.TECHNICIAN), 2, 1)).rejects.toMatchObject({
            statusCode: 426,
            code: 'MOBILE_CONTRACT_UNSUPPORTED',
        });
        await expect(service.getSnapshot(auth(UserRole.TECHNICIAN, undefined, 1), 2, 2)).rejects.toMatchObject({
            statusCode: 426,
            code: 'MOBILE_CONTRACT_UNSUPPORTED',
        });
        expect(db.company.findFirst).not.toHaveBeenCalled();
    });

    it('rejects an inaccessible facility, denied viewer offline writes, and policy-exceeding durations', async () => {
        const db = database();
        const service = createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW });
        await expect(service.issueLease(auth(UserRole.TECHNICIAN), '00000000-0000-4000-8000-000000000099', undefined, { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
        const viewer = livePrincipal(UserRole.VIEWER);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(viewer));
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
        const disabledPrincipal = livePrincipal(UserRole.TECHNICIAN, { mobileOfflineWritesDisabled: true });
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(disabledPrincipal));
        await expect(createMobileAuthorizationService({ tenantDb: () => disabled as never }).issueLease(
            auth(UserRole.TECHNICIAN, disabledPrincipal), FACILITY_ID, 1, { ipAddress: '127.0.0.1' },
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
        const principal = livePrincipal(UserRole.TECHNICIAN, { mobile: { offlineLeaseDays: 3 } });
        vi.mocked(assertMobileDomainMutationAllowed).mockImplementation(async () => fullAuthority(principal));
        const service = createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW });
        const lease = await service.issueLease(auth(UserRole.TECHNICIAN, principal), FACILITY_ID, 2, {
            ipAddress: '127.0.0.1', requestId: 'request-1',
        });
        const authzFingerprint = buildUserAuthorizationVersion(principal as unknown as UserAuthorizationState);
        expect(lease.lease).toMatchObject({
            facilityId: FACILITY_ID,
            issuedAt: DATABASE_NOW.toISOString(),
            expiresAt: new Date(DATABASE_NOW.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString(),
            allowedOperationTypes: expect.any(Array),
        });
        expect(lease.leaseToken).toEqual(expect.any(String));
        expect(lease.authorizationRevision).toBe(authzFingerprint);
        expect(lease.authorizationRevision).toMatch(/^v2:[a-f0-9]{64}$/);
        expect(MobileLeaseV2ResponseSchema.safeParse(lease).success).toBe(true);
        expect(lease).toMatchObject({
            accountAccess: fullAuthority(principal).accountAccess,
            accountAccessRevision: ACCOUNT_ACCESS_REVISION,
        });
        expect(db.mobileDevice.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: DEVICE_ID,
                companyId: COMPANY_ID,
                userId: USER_ID,
                sessionId: SESSION_ID,
                isActive: true,
                revokedAt: null,
                refreshExpiresAt: { gt: DATABASE_NOW },
                authzFingerprint,
            }),
        }));
        expect(db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                userId: USER_ID,
                userNameSnapshot: 'Current Crew',
                facilityId: FACILITY_ID,
                requestId: 'request-1',
                metadata: { days: 2, protocolVersion: 2 },
            }),
        }));

        const bootstrap = await service.bootstrap(auth(UserRole.TECHNICIAN, principal), { ipAddress: '127.0.0.1' });
        expect(bootstrap.leases).toHaveLength(1);
        expect(bootstrap.authorizationRevision).toMatch(/^v2:[a-f0-9]{64}$/);
        expect(bootstrap.leases[0]?.authorizationRevision).toMatch(/^v2:[a-f0-9]{64}$/);
        expect(bootstrap.offlineLeasePolicy.defaultDays).toBe(3);
        expect(MobileBootstrapV2ResponseSchema.safeParse(bootstrap).success).toBe(true);
    });

    it('projects an exact legacy lease without additive v2 account context', async () => {
        const principal = livePrincipal(UserRole.TECHNICIAN);
        const lease = await createMobileAuthorizationService({ tenantDb: () => database() as never })
            .issueLease(
                auth(UserRole.TECHNICIAN, principal, 1),
                FACILITY_ID,
                1,
                { ipAddress: '127.0.0.1' },
                2,
                1,
            );

        expect(MobileLeaseResponseSchema.safeParse(lease).success).toBe(true);
        expect(lease).not.toHaveProperty('accountAccess');
        expect(lease).not.toHaveProperty('accountAccessRevision');
    });

    it('rejects a lease when account authority changes after authentication instead of mixing revisions', async () => {
        const db = database();
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce({
            ...fullAuthority(livePrincipal(UserRole.TECHNICIAN)),
            accountAccessRevision: 'c'.repeat(64),
        });

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            auth(UserRole.TECHNICIAN),
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
            2,
            2,
        )).rejects.toMatchObject({
            statusCode: 401,
            code: 'MOBILE_AUTHORIZATION_CHANGED',
        });
        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it.each(['TRIAL', 'ACTIVE'] as const)(
        'caps a %s lease exactly at the locked FULL lifecycle boundary',
        async (state) => {
            const boundary = new Date(DATABASE_NOW.getTime() + 90 * 60 * 1000);
            const principal = lifecyclePrincipal(state, boundary);
            const authority = boundedAuthority(state, boundary);
            vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(authority);
            const currentAuth = auth(UserRole.TECHNICIAN, principal);
            currentAuth.accountAccess = authority.accountAccess;
            const lease = await createMobileAuthorizationService({ tenantDb: () => database() as never })
                .issueLease(
                    currentAuth,
                    FACILITY_ID,
                    1,
                    { ipAddress: '127.0.0.1' },
                );

            expect(lease.lease.expiresAt).toBe(boundary.toISOString());
            expect(mobileAuthService.tokenService.verifyLeaseToken(
                lease.leaseToken,
                Math.floor(DATABASE_NOW.getTime() / 1_000),
            )).toMatchObject({
                exp: Math.floor(boundary.getTime() / 1_000),
                accountAccessRevision: 'b'.repeat(64),
            });
        },
    );

    it('rejects lease issuance when the locked FULL boundary has no positive interval', async () => {
        const principal = lifecyclePrincipal('TRIAL', DATABASE_NOW);
        const db = database();
        const authority = boundedAuthority('TRIAL', DATABASE_NOW);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(authority);
        const currentAuth = auth(UserRole.TECHNICIAN, principal);
        currentAuth.accountAccess = authority.accountAccess;

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            currentAuth,
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_OFFLINE_LEASE_UNAVAILABLE',
        });
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('returns the canonical unavailable error when a positive millisecond window floors to zero JWT seconds', async () => {
        const boundary = new Date(DATABASE_NOW.getTime() + 500);
        const principal = lifecyclePrincipal('TRIAL', boundary);
        const db = database();
        const authority = boundedAuthority('TRIAL', boundary);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(authority);
        const currentAuth = auth(UserRole.TECHNICIAN, principal);
        currentAuth.accountAccess = authority.accountAccess;

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            currentAuth,
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_OFFLINE_LEASE_UNAVAILABLE',
        });
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('uses the locked principal role instead of stale request role and never issues a viewer lease', async () => {
        const db = database();
        const liveViewer = livePrincipal(UserRole.VIEWER);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(liveViewer));
        const staleAdminAuth = auth(UserRole.ADMIN, liveViewer);

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            staleAdminAuth,
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_OFFLINE_WRITE_FORBIDDEN' });
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('rejects a stale authorization fingerprint before device, facility, or audit state is touched', async () => {
        const db = database();
        const requestPrincipal = livePrincipal(UserRole.TECHNICIAN);
        const changedPrincipal = livePrincipal(UserRole.TECHNICIAN, {}, {
            updatedAt: new Date('2026-08-12T10:59:30.000Z'),
        });
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(changedPrincipal));

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            auth(UserRole.TECHNICIAN, requestPrincipal),
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_AUTHORIZATION_CHANGED' });
        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(db.facility.findFirst).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('fails closed on a revoked or expired device before facility resolution', async () => {
        const db = database({ device: false });

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            auth(UserRole.TECHNICIAN),
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });
        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(db.facility.findFirst).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('locks a current facility assignment for non-admins and does not substitute another facility', async () => {
        const db = database({ assignment: false });

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            auth(UserRole.TECHNICIAN),
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_FACILITY_NOT_FOUND' });
        expect(db.facility.findFirst).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
        expect(db.$queryRaw.mock.calls.some(([query]) => (
            (query as { strings?: readonly string[] }).strings?.join(' ').includes('facility_assignments')
        ))).toBe(true);
    });

    it('allows tenant admins to lock an active tenant facility without an assignment row', async () => {
        const db = database({ assignment: false });
        const principal = livePrincipal(UserRole.ADMIN);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(principal));

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            auth(UserRole.ADMIN, principal),
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).resolves.toMatchObject({ lease: { facilityId: FACILITY_ID } });
        expect(db.$queryRaw.mock.calls.some(([query]) => (
            (query as { strings?: readonly string[] }).strings?.join(' ').includes('facility_assignments')
        ))).toBe(false);
    });

    it.each([
        ['mobileAccessDisabled', 'MOBILE_ACCESS_DISABLED', 403],
        ['mobileOfflineWritesDisabled', 'MOBILE_OFFLINE_DISABLED', 403],
        ['mobileFieldOperationsDisabled', 'MOBILE_FIELD_OPERATIONS_DISABLED', 503],
    ] as const)('enforces live %s before device and lease writes', async (feature, code, statusCode) => {
        const db = database();
        const principal = livePrincipal(UserRole.TECHNICIAN, { [feature]: true });
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(principal));

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never }).issueLease(
            auth(UserRole.TECHNICIAN, principal),
            FACILITY_ID,
            1,
            { ipAddress: '127.0.0.1' },
        )).rejects.toMatchObject({ statusCode, code });
        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('keeps bootstrap reads available but returns no lease when live authority becomes read only', async () => {
        const db = database();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'),
        );

        const readOnlyAuth = {
            ...auth(UserRole.TECHNICIAN),
            accountAccess: {
                state: 'READ_ONLY_GRACE' as const,
                mode: 'READ_ONLY' as const,
                dates: {
                    trialStartedAt: null,
                    trialEndsAt: null,
                    readOnlyEndsAt: '2026-09-01T00:00:00.000Z',
                },
                support: { email: null, url: null },
                checkoutEnabled: false as const,
            },
        };
        const bootstrap = await createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW })
            .bootstrap(readOnlyAuth, { ipAddress: '127.0.0.1' }, 2, 2);

        expect(bootstrap.principal.assignedFacilityIds).toEqual([FACILITY_ID]);
        expect(bootstrap.leases).toEqual([]);
        expect(MobileBootstrapV2ResponseSchema.safeParse(bootstrap).success).toBe(true);
        expect(bootstrap).toMatchObject({
            accountAccess: readOnlyAuth.accountAccess,
            accountAccessRevision: ACCOUNT_ACCESS_REVISION,
        });
        expect(assertMobileDomainMutationAllowed).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('fails a bootstrap race closed instead of returning stale full access after a live downgrade', async () => {
        const db = database();
        vi.mocked(assertMobileDomainMutationAllowed).mockRejectedValueOnce(
            new MobileApiError(403, 'MOBILE_ACCOUNT_READ_ONLY', 'Mobile account is read only'),
        );

        await expect(createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW })
            .bootstrap(auth(UserRole.TECHNICIAN), { ipAddress: '127.0.0.1' }, 2, 2))
            .rejects.toMatchObject({
                statusCode: 401,
                code: 'MOBILE_AUTHORIZATION_CHANGED',
            });
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('keeps protocol-v1 bootstrap readable without issuing a new lease and rejects direct v1 lease creation', async () => {
        const db = database();
        const service = createMobileAuthorizationService({ tenantDb: () => db as never, now: () => NOW });

        const legacyAuth = auth(UserRole.TECHNICIAN, undefined, 1);
        const bootstrap = await service.bootstrap(legacyAuth, { ipAddress: '127.0.0.1' }, 1, 1);
        expect(bootstrap).toMatchObject({ principal: { protocolVersion: 1 }, leases: [] });
        expect(MobileBootstrapResponseSchema.safeParse(bootstrap).success).toBe(true);
        expect(bootstrap).not.toHaveProperty('accountAccess');
        expect(bootstrap).not.toHaveProperty('accountAccessRevision');
        expect(db.activityLog.create).not.toHaveBeenCalled();

        await expect(service.issueLease(
            legacyAuth, FACILITY_ID, 1, { ipAddress: '127.0.0.1' }, 1, 1,
        )).rejects.toMatchObject({ statusCode: 426, code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' });
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('returns no leases for viewers and tolerates requester facilities that cannot write offline', async () => {
        const service = createMobileAuthorizationService({ tenantDb: () => database() as never, now: () => NOW });
        await expect(service.bootstrap(auth(UserRole.VIEWER), { ipAddress: 'x' })).resolves.toMatchObject({ leases: [] });
        const requester = livePrincipal(UserRole.REQUESTER);
        vi.mocked(assertMobileDomainMutationAllowed).mockResolvedValueOnce(fullAuthority(requester));
        await expect(service.bootstrap(auth(UserRole.REQUESTER, requester), { ipAddress: 'x' })).resolves.toMatchObject({ leases: [] });
    });
});
