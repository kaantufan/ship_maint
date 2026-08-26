import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    Prisma,
    PrismaClient,
    SubscriptionSource,
    SubscriptionStatus,
    UserRole,
    UserStatus,
} from '@prisma/client';
import { MobilePushPlatform } from '@neryth/shared/mobile';

import {
    createMobileAuthService,
    type MobileAuthContext,
} from '../../services/mobileAuthService';
import { readMobileAccountAuthority } from '../../services/mobileAccountAuthorityService';
import { buildUserAuthorizationVersion } from '../../utils/userAuthorizationVersion';

// Opt in only with a migrated, disposable loopback PostgreSQL database.
// This suite never falls back to DATABASE_URL.
const integrationUrl = process.env.NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;
const NOW = new Date('2026-08-09T12:00:00.000Z');
type MobileAuthDataClient = ReturnType<Parameters<typeof createMobileAuthService>[0]['tenantDb']>;

function assertDisposableDatabase(urlValue: string): void {
    const parsed = new URL(urlValue);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
        throw new Error('Mobile push race integration URL must use PostgreSQL');
    }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Mobile push race integration database must be loopback-only');
    }
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!databaseName.startsWith('neryth_mobile_push_race')) {
        throw new Error('Mobile push race integration database must use the disposable name prefix');
    }
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}

async function expectStillPending(promise: Promise<unknown>): Promise<void> {
    const state = await Promise.race([
        promise.then(() => 'settled', () => 'settled'),
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
    ]);
    expect(state).toBe('pending');
}

function pauseAfterRegistrationDeviceLock(db: PrismaClient) {
    const observed = deferred();
    const release = deferred();
    let paused = false;
    const client = new Proxy(db, {
        get(target, property) {
            if (property === '$transaction') {
                return (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) => target.$transaction(async (tx) => callback(new Proxy(tx, {
                    get(txTarget, txProperty) {
                        if (txProperty === 'mobileDevice') {
                            return new Proxy(txTarget.mobileDevice, {
                                get(delegate, operation) {
                                    if (!paused && operation === 'updateMany') {
                                        return async (args: Parameters<typeof delegate.updateMany>[0]) => {
                                            const result = await delegate.updateMany(args);
                                            paused = true;
                                            observed.resolve();
                                            await release.promise;
                                            return result;
                                        };
                                    }
                                    const value = Reflect.get(delegate, operation);
                                    return typeof value === 'function' ? value.bind(delegate) : value;
                                },
                            });
                        }
                        const value = Reflect.get(txTarget, txProperty);
                        return typeof value === 'function' ? value.bind(txTarget) : value;
                    },
                })));
            }
            const value = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    return { client, observed: observed.promise, release: release.resolve };
}

function service(db: PrismaClient) {
    return createMobileAuthService({
        workspaceDiscoveryDb: { company: db.company },
        tenantDb: () => db as MobileAuthDataClient,
        tokenSecret: 'mobile-push-race-integration-secret-at-least-32-bytes',
        now: () => NOW,
        minimumPublicLatencyMs: 0,
        checkAccountLock: async () => ({ locked: false }),
        recordLoginAttempt: async () => undefined,
    });
}

integrationDescribe('mobile push registration and revocation serialization on PostgreSQL', () => {
    let setupDb: PrismaClient;
    let registrationDb: PrismaClient;
    let revocationDb: PrismaClient;
    const companyId = crypto.randomUUID();
    const subscriptionId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const deviceId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const suffix = `mobile-push-race-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let auth: MobileAuthContext;

    beforeAll(async () => {
        assertDisposableDatabase(integrationUrl!);
        setupDb = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        registrationDb = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        revocationDb = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        await setupDb.company.create({ data: { id: companyId, name: 'Mobile push race', subdomain: suffix } });
        await setupDb.subscription.create({
            data: {
                id: subscriptionId,
                companyId,
                planCode: 'integration',
                status: SubscriptionStatus.ACTIVE,
                source: SubscriptionSource.ADMIN,
            },
        });
        await setupDb.user.create({
            data: {
                id: userId,
                companyId,
                email: `${suffix}@example.test`,
                passwordHash: 'integration-only',
                name: 'Push race technician',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
            },
        });
        await setupDb.mobileDevice.create({
            data: {
                id: deviceId,
                companyId,
                userId,
                installationId: crypto.randomUUID(),
                deviceName: 'Integration iPhone',
                platform: 'IOS',
                sessionId,
                isActive: true,
            },
        });
        const authority = await readMobileAccountAuthority(setupDb, {
            companyId,
            principalId: userId,
        });
        if (authority.graphStatus !== 'SCOPED'
            || authority.accountAccess.mode !== 'FULL'
            || !authority.principal) {
            throw new Error('Disposable push fixture did not produce scoped full account authority');
        }
        const authzFingerprint = buildUserAuthorizationVersion(authority.principal);
        await setupDb.mobileDevice.update({
            where: { id: deviceId },
            data: { authzFingerprint },
        });
        auth = {
            claims: {
                type: 'mobile_access',
                clientType: 'MOBILE',
                companyId,
                userId,
                email: authority.principal.email,
                role: authority.principal.role,
                deviceId,
                deviceSessionId: sessionId,
                authzVersion: authzFingerprint,
                authzWireVersion: 1,
                iat: 0,
                exp: 1,
            },
            accessToken: 'integration-access-token',
            authzFingerprint,
            contractVersion: 2,
            accountAccess: authority.accountAccess,
            accountAccessRevision: authority.accountAccessRevision,
            device: { id: deviceId, sessionId, userId, companyId, platform: 'IOS' },
            user: {
                id: userId,
                companyId,
                email: authority.principal.email,
                name: authority.principal.name,
                role: authority.principal.role,
                rank: authority.principal.rank,
            },
        };
    });

    afterAll(async () => {
        try {
            await setupDb.company.delete({ where: { id: companyId } });
        } finally {
            await Promise.all([setupDb.$disconnect(), registrationDb.$disconnect(), revocationDb.$disconnect()]);
        }
    });

    it('leaves no active token when revocation races after registration acquires the device row lock', async () => {
        const paused = pauseAfterRegistrationDeviceLock(registrationDb);
        const registration = service(paused.client).registerPushToken(auth, {
            protocolVersion: 2,
            schemaVersion: 1,
            deviceId,
            platform: MobilePushPlatform.APNS,
            token: 'ab'.repeat(32),
            registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'integration' });
        await paused.observed;

        const revocation = service(revocationDb).revokeDevice(
            auth,
            deviceId,
            { ipAddress: '127.0.0.1', userAgent: 'integration' },
        );
        await expectStillPending(revocation);
        paused.release();

        await expect(registration).resolves.toMatchObject({ status: 'REGISTERED' });
        await expect(revocation).resolves.toEqual({ revoked: true });
        await expect(setupDb.mobileDevice.findUnique({ where: { id: deviceId } }))
            .resolves.toMatchObject({ isActive: false, revokedAt: expect.any(Date) });
        await expect(setupDb.mobilePushToken.findMany({ where: { deviceId, revokedAt: null } }))
            .resolves.toEqual([]);
    });

    it('rejects registration after revocation commits first and never recreates an active token', async () => {
        const revokedFirstDeviceId = crypto.randomUUID();
        const revokedFirstSessionId = crypto.randomUUID();
        await setupDb.mobileDevice.create({
            data: {
                id: revokedFirstDeviceId,
                companyId,
                userId,
                installationId: crypto.randomUUID(),
                deviceName: 'Revoked-first integration iPhone',
                platform: 'IOS',
                sessionId: revokedFirstSessionId,
                isActive: true,
            },
        });
        const revokedFirstAuth: MobileAuthContext = {
            ...auth,
            device: {
                ...auth.device,
                id: revokedFirstDeviceId,
                sessionId: revokedFirstSessionId,
            },
        };
        await expect(service(revocationDb).revokeDevice(
            revokedFirstAuth,
            revokedFirstDeviceId,
            { ipAddress: '127.0.0.1', userAgent: 'integration' },
        )).resolves.toEqual({ revoked: true });
        await expect(service(registrationDb).registerPushToken(revokedFirstAuth, {
            protocolVersion: 2,
            schemaVersion: 1,
            deviceId: revokedFirstDeviceId,
            platform: MobilePushPlatform.APNS,
            token: 'cd'.repeat(32),
            registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'integration' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });
        await expect(setupDb.mobilePushToken.findMany({ where: { deviceId: revokedFirstDeviceId, revokedAt: null } }))
            .resolves.toEqual([]);
    });
});
