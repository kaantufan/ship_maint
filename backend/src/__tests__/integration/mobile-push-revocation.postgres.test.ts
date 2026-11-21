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
const SESSION_EXPIRES_AT = new Date('2099-01-01T00:00:00.000Z');
const SESSION_EXP_SECONDS = Math.floor(SESSION_EXPIRES_AT.getTime() / 1_000);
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

function failAuditWrites(db: PrismaClient): PrismaClient {
    return new Proxy(db, {
        get(target, property) {
            if (property === '$transaction') {
                return (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) => target.$transaction(async (tx) => callback(new Proxy(tx, {
                    get(txTarget, txProperty) {
                        if (txProperty === 'activityLog') {
                            return new Proxy(txTarget.activityLog, {
                                get(delegate, operation) {
                                    if (operation === 'create') {
                                        return async () => { throw new Error('forced audit failure'); };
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
                refreshExpiresAt: SESSION_EXPIRES_AT,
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
                exp: SESSION_EXP_SECONDS,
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

    it('lists only safe current-principal devices and hides foreign principal or tenant targets as not found', async () => {
        const recentDeviceId = crypto.randomUUID();
        const olderDeviceId = crypto.randomUUID();
        const foreignUserId = crypto.randomUUID();
        const foreignDeviceId = crypto.randomUUID();
        const foreignCompanyId = crypto.randomUUID();
        const foreignTenantUserId = crypto.randomUUID();
        const foreignTenantDeviceId = crypto.randomUUID();
        await setupDb.mobileDevice.createMany({
            data: [{
                id: recentDeviceId,
                companyId,
                userId,
                installationId: crypto.randomUUID(),
                deviceName: 'Recent Android',
                platform: 'ANDROID',
                osVersion: '15',
                appVersion: '2.0.0',
                isActive: true,
                lastSeenAt: new Date('2026-08-09T11:00:00.000Z'),
            }, {
                id: olderDeviceId,
                companyId,
                userId,
                installationId: crypto.randomUUID(),
                deviceName: 'Older iPad',
                platform: 'IOS',
                isActive: true,
                lastSeenAt: new Date('2026-08-08T11:00:00.000Z'),
            }],
        });
        await setupDb.user.create({
            data: {
                id: foreignUserId,
                companyId,
                email: `${suffix}-foreign@example.test`,
                passwordHash: 'integration-only',
                name: 'Foreign principal',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
            },
        });
        await setupDb.mobileDevice.create({
            data: {
                id: foreignDeviceId,
                companyId,
                userId: foreignUserId,
                installationId: crypto.randomUUID(),
                deviceName: 'Foreign principal device',
                platform: 'IOS',
                isActive: true,
            },
        });
        await setupDb.company.create({
            data: { id: foreignCompanyId, name: 'Foreign mobile tenant', subdomain: `${suffix}-foreign-tenant` },
        });
        await setupDb.user.create({
            data: {
                id: foreignTenantUserId,
                companyId: foreignCompanyId,
                email: `${suffix}-foreign-tenant@example.test`,
                passwordHash: 'integration-only',
                name: 'Foreign tenant principal',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
            },
        });
        await setupDb.mobileDevice.create({
            data: {
                id: foreignTenantDeviceId,
                companyId: foreignCompanyId,
                userId: foreignTenantUserId,
                installationId: crypto.randomUUID(),
                deviceName: 'Foreign tenant device',
                platform: 'ANDROID',
                isActive: true,
            },
        });
        await setupDb.mobilePushToken.create({
            data: {
                companyId,
                userId,
                deviceId: recentDeviceId,
                platform: 'FCM',
                tokenCiphertext: 'integration-ciphertext',
                tokenHash: crypto.createHash('sha256').update(recentDeviceId).digest('hex'),
                registeredAt: NOW,
            },
        });

        const listed = await service(registrationDb).listDevices(auth);
        expect(listed.devices.map((device) => device.deviceId)).toStrictEqual([
            deviceId,
            recentDeviceId,
            olderDeviceId,
        ]);
        expect(listed.devices.map((device) => device.isCurrent)).toStrictEqual([true, false, false]);
        for (const device of listed.devices) {
            expect(Object.keys(device).sort()).toStrictEqual([
                'appVersion',
                'deviceId',
                'deviceName',
                'isCurrent',
                'lastSeenAt',
                'osVersion',
                'platform',
                'registeredAt',
                'status',
            ]);
        }
        expect(JSON.stringify(listed)).not.toMatch(/installation|publicKey|token|hash|risk/i);

        const principalFailure = service(revocationDb).revokeDevice(
            auth,
            foreignDeviceId,
            { ipAddress: '127.0.0.1', userAgent: 'integration' },
        );
        const tenantFailure = service(revocationDb).revokeDevice(
            auth,
            foreignTenantDeviceId,
            { ipAddress: '127.0.0.1', userAgent: 'integration' },
        );
        await Promise.all([
            expect(principalFailure).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' }),
            expect(tenantFailure).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' }),
        ]);

        await expect(service(revocationDb).revokeDevice(
            auth,
            recentDeviceId,
            { ipAddress: '127.0.0.1', userAgent: 'integration' },
        )).resolves.toEqual({ revoked: true });
        await expect(setupDb.mobilePushToken.findMany({ where: { deviceId: recentDeviceId, revokedAt: null } }))
            .resolves.toEqual([]);
        await expect(setupDb.mobileDevice.findUnique({ where: { id: foreignDeviceId } }))
            .resolves.toMatchObject({ isActive: true, revokedAt: null });
        await expect(setupDb.mobileDevice.findUnique({ where: { id: foreignTenantDeviceId } }))
            .resolves.toMatchObject({ isActive: true, revokedAt: null });
        await setupDb.company.delete({ where: { id: foreignCompanyId } });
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
                authzFingerprint: auth.authzFingerprint,
                refreshExpiresAt: SESSION_EXPIRES_AT,
                isActive: true,
            },
        });
        const revokedFirstAuth: MobileAuthContext = {
            ...auth,
            claims: {
                ...auth.claims,
                deviceId: revokedFirstDeviceId,
                deviceSessionId: revokedFirstSessionId,
            },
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

    it('serializes live authority revocation before device effects and leaves the target untouched', async () => {
        const raceUserId = crypto.randomUUID();
        const raceCurrentDeviceId = crypto.randomUUID();
        const raceTargetDeviceId = crypto.randomUUID();
        const raceSessionId = crypto.randomUUID();
        await setupDb.user.create({
            data: {
                id: raceUserId,
                companyId,
                email: `${suffix}-authority-race@example.test`,
                passwordHash: 'integration-only',
                name: 'Authority race principal',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
            },
        });
        const raceAuthority = await readMobileAccountAuthority(setupDb, {
            companyId,
            principalId: raceUserId,
        });
        if (raceAuthority.graphStatus !== 'SCOPED'
            || raceAuthority.accountAccess.mode !== 'FULL'
            || !raceAuthority.principal) throw new Error('Race principal authority was not scoped');
        const raceFingerprint = buildUserAuthorizationVersion(raceAuthority.principal);
        await setupDb.mobileDevice.createMany({
            data: [{
                id: raceCurrentDeviceId,
                companyId,
                userId: raceUserId,
                installationId: crypto.randomUUID(),
                deviceName: 'Authority race current',
                platform: 'IOS',
                sessionId: raceSessionId,
                authzFingerprint: raceFingerprint,
                refreshExpiresAt: SESSION_EXPIRES_AT,
                isActive: true,
            }, {
                id: raceTargetDeviceId,
                companyId,
                userId: raceUserId,
                installationId: crypto.randomUUID(),
                deviceName: 'Authority race target',
                platform: 'ANDROID',
                isActive: true,
            }],
        });
        await setupDb.mobilePushToken.create({
            data: {
                companyId,
                userId: raceUserId,
                deviceId: raceTargetDeviceId,
                platform: 'FCM',
                tokenCiphertext: 'authority-race-ciphertext',
                tokenHash: crypto.createHash('sha256').update(raceTargetDeviceId).digest('hex'),
                registeredAt: NOW,
            },
        });
        const raceAuth: MobileAuthContext = {
            ...auth,
            authzFingerprint: raceFingerprint,
            claims: {
                ...auth.claims,
                userId: raceUserId,
                email: raceAuthority.principal.email,
                deviceId: raceCurrentDeviceId,
                deviceSessionId: raceSessionId,
                authzVersion: raceFingerprint,
            },
            device: {
                id: raceCurrentDeviceId,
                sessionId: raceSessionId,
                userId: raceUserId,
                companyId,
                platform: 'IOS',
            },
            user: {
                id: raceUserId,
                companyId,
                email: raceAuthority.principal.email,
                name: raceAuthority.principal.name,
                role: raceAuthority.principal.role,
                rank: raceAuthority.principal.rank,
            },
        };
        const authorityUpdated = deferred();
        const releaseAuthority = deferred();
        const authorityRevocation = setupDb.$transaction(async (tx) => {
            await tx.user.update({ where: { id: raceUserId }, data: { isActive: false } });
            authorityUpdated.resolve();
            await releaseAuthority.promise;
        });
        await authorityUpdated.promise;

        const revocation = service(revocationDb).revokeDevice(
            raceAuth,
            raceTargetDeviceId,
            { ipAddress: '127.0.0.1', userAgent: 'integration' },
        );
        await expectStillPending(revocation);
        releaseAuthority.resolve();
        await authorityRevocation;
        await expect(revocation).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });
        await expect(setupDb.mobileDevice.findUnique({ where: { id: raceTargetDeviceId } }))
            .resolves.toMatchObject({ isActive: true, revokedAt: null });
        await expect(setupDb.mobilePushToken.findMany({
            where: { deviceId: raceTargetDeviceId, revokedAt: null },
        })).resolves.toHaveLength(1);
        await expect(setupDb.activityLog.count({
            where: { companyId, entityId: raceTargetDeviceId, eventCode: 'MOBILE_DEVICE_REVOKED' },
        })).resolves.toBe(0);
    });

    it('serializes opposite-device revocations without deadlock and emits one audit', async () => {
        const crossUserId = crypto.randomUUID();
        const deviceAId = crypto.randomUUID();
        const deviceBId = crypto.randomUUID();
        const sessionAId = crypto.randomUUID();
        const sessionBId = crypto.randomUUID();
        await setupDb.user.create({
            data: {
                id: crossUserId,
                companyId,
                email: `${suffix}-cross-revoke@example.test`,
                passwordHash: 'integration-only',
                name: 'Cross revoke principal',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
            },
        });
        const authority = await readMobileAccountAuthority(setupDb, {
            companyId,
            principalId: crossUserId,
        });
        if (authority.graphStatus !== 'SCOPED'
            || authority.accountAccess.mode !== 'FULL'
            || !authority.principal) throw new Error('Cross revoke authority was not scoped');
        const fingerprint = buildUserAuthorizationVersion(authority.principal);
        await setupDb.mobileDevice.createMany({
            data: [deviceAId, deviceBId].map((id, index) => ({
                id,
                companyId,
                userId: crossUserId,
                installationId: crypto.randomUUID(),
                deviceName: `Cross revoke ${index === 0 ? 'A' : 'B'}`,
                platform: index === 0 ? 'IOS' : 'ANDROID',
                sessionId: index === 0 ? sessionAId : sessionBId,
                authzFingerprint: fingerprint,
                refreshExpiresAt: SESSION_EXPIRES_AT,
                isActive: true,
            })),
        });
        await setupDb.mobilePushToken.createMany({
            data: [deviceAId, deviceBId].map((id, index) => ({
                companyId,
                userId: crossUserId,
                deviceId: id,
                platform: index === 0 ? 'APNS' : 'FCM',
                tokenCiphertext: `cross-revoke-${index}`,
                tokenHash: crypto.createHash('sha256').update(`cross-revoke-${id}`).digest('hex'),
                registeredAt: NOW,
            })),
        });
        const authFor = (id: string, deviceSessionId: string, platform: 'IOS' | 'ANDROID'): MobileAuthContext => ({
            ...auth,
            authzFingerprint: fingerprint,
            claims: {
                ...auth.claims,
                userId: crossUserId,
                email: authority.principal!.email,
                role: authority.principal!.role,
                deviceId: id,
                deviceSessionId,
                authzVersion: fingerprint,
                exp: SESSION_EXP_SECONDS,
            },
            device: { id, sessionId: deviceSessionId, userId: crossUserId, companyId, platform },
            user: {
                id: crossUserId,
                companyId,
                email: authority.principal!.email,
                name: authority.principal!.name,
                role: authority.principal!.role,
                rank: authority.principal!.rank,
            },
        });
        const operations = Promise.allSettled([
            service(registrationDb).revokeDevice(
                authFor(deviceAId, sessionAId, 'IOS'),
                deviceBId,
                { ipAddress: '127.0.0.1', userAgent: 'integration' },
            ),
            service(revocationDb).revokeDevice(
                authFor(deviceBId, sessionBId, 'ANDROID'),
                deviceAId,
                { ipAddress: '127.0.0.1', userAgent: 'integration' },
            ),
        ]);
        let deadlockTimer: ReturnType<typeof setTimeout> | undefined;
        const deadlock = new Promise<never>((_resolve, reject) => {
            deadlockTimer = setTimeout(() => reject(new Error('cross revoke deadlock')), 5_000);
        });
        let outcomes: Awaited<typeof operations>;
        try {
            outcomes = await Promise.race([operations, deadlock]);
        } finally {
            if (deadlockTimer) clearTimeout(deadlockTimer);
        }

        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
        expect(rejected).toMatchObject({
            status: 'rejected',
            reason: { statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' },
        });
        const persisted = await setupDb.mobileDevice.findMany({
            where: { id: { in: [deviceAId, deviceBId] } },
            select: { id: true, isActive: true, revokedAt: true },
        });
        expect(persisted.filter((device) => device.isActive && device.revokedAt === null)).toHaveLength(1);
        expect(persisted.filter((device) => !device.isActive && device.revokedAt !== null)).toHaveLength(1);
        await expect(setupDb.activityLog.count({
            where: {
                companyId,
                userId: crossUserId,
                eventCode: 'MOBILE_DEVICE_REVOKED',
                entityId: { in: [deviceAId, deviceBId] },
            },
        })).resolves.toBe(1);
    });

    it('rolls back device and push revocation when the audit sink fails', async () => {
        const rollbackUserId = crypto.randomUUID();
        const rollbackCurrentId = crypto.randomUUID();
        const rollbackTargetId = crypto.randomUUID();
        const rollbackSessionId = crypto.randomUUID();
        await setupDb.user.create({
            data: {
                id: rollbackUserId,
                companyId,
                email: `${suffix}-audit-rollback@example.test`,
                passwordHash: 'integration-only',
                name: 'Audit rollback principal',
                role: UserRole.TECHNICIAN,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
            },
        });
        const authority = await readMobileAccountAuthority(setupDb, {
            companyId,
            principalId: rollbackUserId,
        });
        if (authority.graphStatus !== 'SCOPED'
            || authority.accountAccess.mode !== 'FULL'
            || !authority.principal) throw new Error('Audit rollback authority was not scoped');
        const fingerprint = buildUserAuthorizationVersion(authority.principal);
        await setupDb.mobileDevice.createMany({ data: [{
            id: rollbackCurrentId,
            companyId,
            userId: rollbackUserId,
            installationId: crypto.randomUUID(),
            deviceName: 'Audit rollback current',
            platform: 'IOS',
            sessionId: rollbackSessionId,
            authzFingerprint: fingerprint,
            refreshExpiresAt: SESSION_EXPIRES_AT,
            isActive: true,
        }, {
            id: rollbackTargetId,
            companyId,
            userId: rollbackUserId,
            installationId: crypto.randomUUID(),
            deviceName: 'Audit rollback target',
            platform: 'ANDROID',
            isActive: true,
        }] });
        await setupDb.mobilePushToken.create({
            data: {
                companyId,
                userId: rollbackUserId,
                deviceId: rollbackTargetId,
                platform: 'FCM',
                tokenCiphertext: 'audit-rollback-ciphertext',
                tokenHash: crypto.createHash('sha256').update(rollbackTargetId).digest('hex'),
                registeredAt: NOW,
            },
        });
        const rollbackAuth: MobileAuthContext = {
            ...auth,
            authzFingerprint: fingerprint,
            claims: {
                ...auth.claims,
                userId: rollbackUserId,
                email: authority.principal.email,
                role: authority.principal.role,
                deviceId: rollbackCurrentId,
                deviceSessionId: rollbackSessionId,
                authzVersion: fingerprint,
                exp: SESSION_EXP_SECONDS,
            },
            device: {
                id: rollbackCurrentId,
                sessionId: rollbackSessionId,
                userId: rollbackUserId,
                companyId,
                platform: 'IOS',
            },
            user: {
                id: rollbackUserId,
                companyId,
                email: authority.principal.email,
                name: authority.principal.name,
                role: authority.principal.role,
                rank: authority.principal.rank,
            },
        };

        await expect(service(failAuditWrites(revocationDb)).revokeDevice(
            rollbackAuth,
            rollbackTargetId,
            { ipAddress: '127.0.0.1', userAgent: 'integration' },
        )).rejects.toThrow('forced audit failure');
        await expect(setupDb.mobileDevice.findUnique({ where: { id: rollbackTargetId } }))
            .resolves.toMatchObject({ isActive: true, revokedAt: null });
        await expect(setupDb.mobilePushToken.count({
            where: { deviceId: rollbackTargetId, revokedAt: null },
        })).resolves.toBe(1);
        await expect(setupDb.activityLog.count({
            where: { companyId, userId: rollbackUserId, entityId: rollbackTargetId },
        })).resolves.toBe(0);
    });
});
