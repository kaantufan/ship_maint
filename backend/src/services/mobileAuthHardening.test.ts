import crypto from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMobileAuthService, MobileApiError, type MobileAuthContext } from './mobileAuthService';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import { UserRole } from '@prisma/client';
import { MobilePushPlatform } from '@neryth/shared/mobile';
import type { MobileAccessClaims } from './mobileTokenService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const OTHER_DEVICE_ID = '00000000-0000-4000-8000-000000000004';
const SESSION_ID = '00000000-0000-4000-8000-000000000005';
const SUBSCRIPTION_ID = '00000000-0000-4000-8000-000000000006';
const NOW = new Date('2026-08-12T10:00:00.000Z');
const SECRET = 'mobile-auth-hardening-test-secret-that-is-long-enough-for-contracts';

function auth(): MobileAuthContext {
    const principal = eligibleUser();
    const authzFingerprint = buildUserAuthorizationVersion(principal);
    return {
        claims: {
            type: 'mobile_access', clientType: 'MOBILE', companyId: COMPANY_ID, userId: USER_ID, email: 'crew@example.com', role: UserRole.TECHNICIAN,
            deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion: authzFingerprint, authzWireVersion: 1,
            iat: Math.floor(NOW.getTime() / 1_000) - 60,
            exp: Math.floor(NOW.getTime() / 1_000) + 900,
        } satisfies MobileAccessClaims,
        accessToken: 'access',
        authzFingerprint,
        contractVersion: 1,
        accountAccessRevision: 'b'.repeat(64),
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        device: { id: DEVICE_ID, sessionId: SESSION_ID, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.com', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
    };
}

function eligibleUser() {
    return {
        id: USER_ID,
        companyId: COMPANY_ID,
        email: 'crew@example.com',
        passwordHash: 'hash',
        role: 'TECHNICIAN',
        invitedById: null,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-08-01T00:00:00.000Z'),
        updatedAt: new Date('2026-08-01T00:00:00.000Z'),
        rank: null,
        name: 'Crew',
        company: {
            id: COMPANY_ID,
            isActive: true,
            status: 'active',
            suspendedAt: null,
            subscriptionStartDate: null,
            subscriptionEndDate: null,
            trialEndsAt: null,
            supportEmail: 'support@neryth.com',
            supportUrl: 'https://app.neryth.com/support',
            features: {},
            updatedAt: new Date('2026-08-01T00:00:00.000Z'),
            subscription: {
                id: SUBSCRIPTION_ID,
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
                updatedAt: new Date('2026-08-01T00:00:00.000Z'),
            },
            selfServiceEnrollment: null,
        },
    };
}

function readOnlyUser() {
    const principal = eligibleUser();
    const periodEnd = new Date('2026-08-11T00:00:00.000Z');
    return {
        ...principal,
        company: {
            ...principal.company,
            status: 'past_due',
            subscriptionEndDate: periodEnd,
            subscription: {
                ...principal.company.subscription,
                status: 'PAST_DUE',
                currentPeriodEnd: periodEnd,
                readOnlyEndsAt: new Date('2026-08-20T00:00:00.000Z'),
            },
        },
    };
}

function accountAuthorityQuery(principal: unknown = eligibleUser(), databaseNow = NOW) {
    return vi.fn(async (query: unknown) => {
        const candidate = query as { strings?: string[]; values?: unknown[] };
        const sql = candidate.strings?.join(' ') ?? '';
        if (sql.includes('snapshot_clock AS MATERIALIZED')) return [{ databaseNow, principal }];
        if (sql.includes('FROM "mobile_devices"')) return [{ id: candidate.values?.[2] }];
        return [{ id: SUBSCRIPTION_ID }];
    });
}

describe('mobile device hardening', () => {
    afterEach(() => vi.restoreAllMocks());

    it('does not allow a caller to revoke a device outside its tenant-principal scope', async () => {
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                $queryRaw: accountAuthorityQuery(),
                mobileDevice: { updateMany }, mobilePushToken: { updateMany: vi.fn() }, activityLog: { create: vi.fn() },
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });

        await expect(service.revokeDevice(auth(), OTHER_DEVICE_ID, { ipAddress: 'x', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: OTHER_DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID }),
        }));
    });

    it('revokes the device when a concurrent valid refresh loses its compare-and-swap', async () => {
        const currentUser = eligibleUser();
        const authzVersion = buildUserAuthorizationVersion(currentUser);
        const device = {
            id: DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID, sessionId: SESSION_ID,
            refreshTokenHash: '',
            refreshGeneration: 1, authzFingerprint: authzVersion, isActive: true, revokedAt: null,
        };
        const updateMany = vi.fn()
            .mockResolvedValueOnce({ count: 0 })
            .mockResolvedValueOnce({ count: 1 });
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst: vi.fn().mockResolvedValue(device), updateMany },
                mobilePushToken: { updateMany: vi.fn() },
                activityLog: { create: vi.fn() },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                $queryRaw: accountAuthorityQuery(currentUser),
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion, refreshGeneration: 1,
        }, Math.floor(NOW.getTime() / 1_000));
        device.refreshTokenHash = crypto.createHash('sha256').update(token).digest('hex');

        await expect(service.refresh(token, { ipAddress: 'x', userAgent: 'test' }, 1))
            .rejects.toBeInstanceOf(MobileApiError);
        expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ isActive: false, revokeReason: 'REFRESH_CAS_LOSS' }),
        }));
    });

    it('rotates a valid refresh with a generation CAS and a distinct next token', async () => {
        const currentUser = eligibleUser();
        const authzVersion = buildUserAuthorizationVersion(currentUser);
        const device = {
            id: DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID, sessionId: SESSION_ID,
            refreshTokenHash: '', refreshGeneration: 1, authzFingerprint: authzVersion, isActive: true, revokedAt: null,
        };
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst: vi.fn().mockResolvedValue(device), updateMany },
                mobilePushToken: { updateMany: vi.fn() }, activityLog: { create: vi.fn().mockResolvedValue({}) },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                $queryRaw: accountAuthorityQuery(currentUser),
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion, refreshGeneration: 1,
        }, Math.floor(NOW.getTime() / 1_000));
        device.refreshTokenHash = crypto.createHash('sha256').update(token).digest('hex');

        const rotated = await service.refresh(token, { ipAddress: 'x', userAgent: 'test' }, 1);

        expect(rotated.refreshToken).not.toBe(token);
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ companyId: COMPANY_ID, userId: USER_ID, refreshGeneration: 1 }),
            data: expect.objectContaining({ refreshGeneration: 2, previousRefreshTokenHash: device.refreshTokenHash }),
        }));
    });

    it('rejects device refresh state already expired by the authoritative DB clock even while the JWT remains valid', async () => {
        const appNow = new Date('2026-08-12T10:00:00.000Z');
        const databaseNow = new Date('2026-08-12T10:00:02.000Z');
        const currentUser = eligibleUser();
        const authzVersion = buildUserAuthorizationVersion(currentUser);
        const device = {
            id: DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID, sessionId: SESSION_ID,
            refreshTokenHash: '', refreshGeneration: 1, authzFingerprint: authzVersion,
            refreshExpiresAt: new Date(databaseNow.getTime() - 1_000), isActive: true, revokedAt: null,
        };
        const findFirst = vi.fn(async (args: { where?: { refreshExpiresAt?: { gt?: Date } } }) => {
            const cutoff = args.where?.refreshExpiresAt?.gt;
            return cutoff && device.refreshExpiresAt > cutoff ? device : cutoff ? null : device;
        });
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const activityCreate = vi.fn().mockResolvedValue({});
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst, updateMany },
                mobilePushToken: { updateMany: vi.fn() }, activityLog: { create: activityCreate },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                $queryRaw: accountAuthorityQuery(currentUser, databaseNow),
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => appNow });
        const refreshTtlSeconds = 30 * 24 * 60 * 60;
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: SESSION_ID, authzVersion, refreshGeneration: 1,
        }, Math.floor(appNow.getTime() / 1_000) - refreshTtlSeconds + 1);
        device.refreshTokenHash = crypto.createHash('sha256').update(token).digest('hex');

        await expect(service.refresh(token, { ipAddress: 'x', userAgent: 'test' }, 1))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_REFRESH_INVALID' });
        expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ refreshExpiresAt: { gt: databaseNow } }),
        }));
        expect(updateMany).not.toHaveBeenCalled();
        expect(activityCreate).not.toHaveBeenCalled();
    });

    it('fails the rotation CAS when device refresh state expires after lookup and records only the revocation audit', async () => {
        const databaseNow = new Date('2026-08-12T10:00:00.000Z');
        const currentUser = eligibleUser();
        const authzVersion = buildUserAuthorizationVersion(currentUser);
        const device = {
            id: DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID, sessionId: SESSION_ID,
            refreshTokenHash: '', refreshGeneration: 1, authzFingerprint: authzVersion,
            refreshExpiresAt: new Date(databaseNow.getTime() + 1_000), isActive: true, revokedAt: null,
        };
        const updateMany = vi.fn(async (args: { where?: { refreshExpiresAt?: { gt?: Date } }; data?: { refreshGeneration?: number } }) => {
            if (args.data?.refreshGeneration === 2) {
                return args.where?.refreshExpiresAt?.gt ? { count: 0 } : { count: 1 };
            }
            return { count: 1 };
        });
        const activityCreate = vi.fn().mockResolvedValue({});
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst: vi.fn().mockResolvedValue(device), updateMany },
                mobilePushToken: { updateMany: vi.fn() }, activityLog: { create: activityCreate },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                $queryRaw: accountAuthorityQuery(currentUser, databaseNow),
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => databaseNow });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: SESSION_ID, authzVersion, refreshGeneration: 1,
        }, Math.floor(databaseNow.getTime() / 1_000));
        device.refreshTokenHash = crypto.createHash('sha256').update(token).digest('hex');

        await expect(service.refresh(token, { ipAddress: 'x', userAgent: 'test' }, 1))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_REFRESH_INVALID' });
        expect(updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: expect.objectContaining({ refreshExpiresAt: { gt: databaseNow } }),
            data: expect.objectContaining({ refreshGeneration: 2 }),
        }));
        expect(updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            data: expect.objectContaining({ isActive: false, revokeReason: 'REFRESH_CAS_LOSS' }),
        }));
        expect(activityCreate).toHaveBeenCalledTimes(1);
        expect(activityCreate).not.toHaveBeenCalledWith({
            data: expect.objectContaining({ eventCode: 'MOBILE_REFRESH_ROTATED' }),
        });
    });

    it.each([
        ['FULL', 'READ_ONLY', readOnlyUser],
        ['READ_ONLY', 'FULL', eligibleUser],
    ] as const)('rotates a v2 refresh across a live %s to %s lifecycle transition', async (claimedAccess, liveAccess, liveUserFactory) => {
        const currentUser = liveUserFactory();
        const authzVersion = buildUserAuthorizationVersion(currentUser);
        const device = {
            id: DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID, sessionId: SESSION_ID,
            refreshTokenHash: '', refreshGeneration: 1, authzFingerprint: authzVersion, isActive: true, revokedAt: null,
        };
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const findFirst = vi.fn().mockResolvedValue(device);
        const queryRaw = accountAuthorityQuery(currentUser);
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst, updateMany },
                mobilePushToken: { updateMany: vi.fn() }, activityLog: { create: vi.fn().mockResolvedValue({}) },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                $queryRaw: queryRaw,
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID, deviceSessionId: SESSION_ID,
            authzVersion, refreshGeneration: 1, contractVersion: 2,
            accountAccess: claimedAccess, accountAccessRevision: 'c'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));
        device.refreshTokenHash = crypto.createHash('sha256').update(token).digest('hex');

        const rotated = await service.refresh(token, { ipAddress: 'x', userAgent: 'test' }, 2);

        expect(rotated).toMatchObject({
            accountAccess: { mode: liveAccess },
            accountAccessRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        if (!('accountAccessRevision' in rotated)) throw new Error('expected a contract-v2 refresh response');
        const nextClaims = service.tokenService.verifyRefreshToken(rotated.refreshToken, Math.floor(NOW.getTime() / 1_000));
        expect(nextClaims).toMatchObject({
            contractVersion: 2,
            accountAccess: liveAccess,
            accountAccessRevision: rotated.accountAccessRevision,
        });
        expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(findFirst.mock.invocationCallOrder[0]);
    });

    it('revokes a legacy refresh instead of upgrading it into a read-only session', async () => {
        const currentUser = readOnlyUser();
        const authzVersion = buildUserAuthorizationVersion(currentUser);
        const device = {
            id: DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID, sessionId: SESSION_ID,
            refreshTokenHash: '', refreshGeneration: 1, authzFingerprint: authzVersion, isActive: true, revokedAt: null,
        };
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst: vi.fn().mockResolvedValue(device), updateMany },
                mobilePushToken: { updateMany: vi.fn() }, activityLog: { create: vi.fn().mockResolvedValue({}) },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                $queryRaw: accountAuthorityQuery(currentUser),
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: SESSION_ID, authzVersion, refreshGeneration: 1,
        }, Math.floor(NOW.getTime() / 1_000));
        device.refreshTokenHash = crypto.createHash('sha256').update(token).digest('hex');

        await expect(service.refresh(token, { ipAddress: 'x', userAgent: 'test' }, 1))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_REFRESH_INVALID' });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ isActive: false, revokeReason: 'ACCOUNT_NOT_ELIGIBLE' }),
        }));
    });

    it.each(['BLOCKED', 'MALFORMED'] as const)('revokes a v2 refresh when live account authority is %s', async (scenario) => {
        const baseUser = eligibleUser();
        const livePrincipal = scenario === 'BLOCKED'
            ? {
                ...baseUser,
                company: {
                    ...baseUser.company,
                    subscription: { ...baseUser.company.subscription, status: 'SUSPENDED' },
                },
            }
            : {
                ...baseUser,
                company: {
                    ...baseUser.company,
                    subscription: { ...baseUser.company.subscription, companyId: 'foreign-company' },
                },
            };
        const authzVersion = buildUserAuthorizationVersion(baseUser);
        const device = {
            id: DEVICE_ID, companyId: COMPANY_ID, userId: USER_ID, sessionId: SESSION_ID,
            refreshTokenHash: '', refreshGeneration: 1, authzFingerprint: authzVersion, isActive: true, revokedAt: null,
        };
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst: vi.fn().mockResolvedValue(device), updateMany },
                mobilePushToken: { updateMany: vi.fn() }, activityLog: { create: vi.fn().mockResolvedValue({}) },
                user: { findFirst: vi.fn().mockResolvedValue(livePrincipal) },
                $queryRaw: accountAuthorityQuery(livePrincipal),
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID, deviceSessionId: SESSION_ID,
            authzVersion, refreshGeneration: 1, contractVersion: 2,
            accountAccess: 'FULL', accountAccessRevision: 'c'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));
        device.refreshTokenHash = crypto.createHash('sha256').update(token).digest('hex');

        await expect(service.refresh(token, { ipAddress: 'x', userAgent: 'test' }, 2))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_REFRESH_INVALID' });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ isActive: false, revokeReason: 'ACCOUNT_NOT_ELIGIBLE' }),
        }));
    });

    it('does not disclose a competing tenant when a push-token hash uniqueness race loses', async () => {
        const create = vi.fn().mockRejectedValue({ code: 'P2002' });
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                user: { findFirst: vi.fn().mockResolvedValue(eligibleUser()) },
                $queryRaw: accountAuthorityQuery(),
                mobileDevice: {
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                    findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, platform: 'IOS' }),
                },
                mobilePushToken: { findFirst: vi.fn().mockResolvedValue(null), create },
                activityLog: { create: vi.fn() },
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });

        await expect(service.registerPushToken(auth(), {
            protocolVersion: 2, schemaVersion: 1,
            deviceId: DEVICE_ID, platform: MobilePushPlatform.APNS, token: 'a'.repeat(64), registeredAt: NOW.toISOString(),
        }, { ipAddress: 'x', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 404,
            code: 'MOBILE_DEVICE_NOT_FOUND',
        });
        expect(create).toHaveBeenCalledOnce();
    });

    it('rejects a bearer attempt to replace its enrolled signing key', async () => {
        const updateMany = vi.fn();
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                $queryRaw: accountAuthorityQuery(),
                mobileDevice: {
                    findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, publicKey: 'enrolled-device-key' }),
                    updateMany,
                },
                activityLog: { create: vi.fn() },
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });

        await expect(service.registerCurrentDevice(auth(), {
            deviceId: DEVICE_ID,
            deviceName: 'Attacker metadata',
            publicKey: 'attacker-device-key',
        }, { ipAddress: 'x', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT',
        });
        expect(updateMany).not.toHaveBeenCalled();
    });

    it('binds self-revocation to the authenticated device session', async () => {
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const db = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                $queryRaw: accountAuthorityQuery(),
                mobileDevice: { updateMany },
                mobilePushToken: { updateMany: vi.fn() },
                activityLog: { create: vi.fn() },
            }),
        };
        const service = createMobileAuthService({ workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => db as never, tokenSecret: SECRET, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(), now: () => NOW });

        await expect(service.revokeDevice(auth(), DEVICE_ID, { ipAddress: 'x', userAgent: 'old-session' }, 'LOGOUT'))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: DEVICE_ID, sessionId: SESSION_ID }),
        }));
    });
});
