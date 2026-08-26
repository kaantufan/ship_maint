import bcrypt from 'bcryptjs';
import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { MobilePushPlatform } from '@neryth/shared/mobile';
import { createMobileAuthService, MobileApiError, type MobileAuthContext, type MobileChallengeStore } from './mobileAuthService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const SECRET = 'mobile-auth-test-secret-that-is-long-enough-for-safe-contracts';
const NOW = new Date('2026-08-12T10:00:00.000Z');

function user(passwordHash: string) {
    return {
        id: USER_ID,
        companyId: COMPANY_ID,
        email: 'crew@example.com',
        username: 'crew',
        passwordHash,
        role: UserRole.TECHNICIAN,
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
        name: 'Crew Member',
        company: { isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, features: {} },
    };
}

function challengeStore(): MobileChallengeStore {
    const records = new Map<string, { deviceId: string; challengeDigest: string }>();
    return {
        store: async (deviceId, record) => { records.set(deviceId, record); },
        consume: async (deviceId) => {
            const record = records.get(deviceId) ?? null;
            records.delete(deviceId);
            return record;
        },
    };
}

describe('mobile auth service hostile boundaries', () => {
    function authenticatedContext(): MobileAuthContext {
        return {
            claims: {} as MobileAuthContext['claims'],
            accessToken: 'access',
            authzFingerprint: 'a'.repeat(64),
            device: { id: DEVICE_ID, sessionId: '00000000-0000-4000-8000-000000000005', userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
            user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.com', name: 'Crew Member', role: UserRole.TECHNICIAN, rank: null },
        };
    }

    function managementService(overrides: Record<string, unknown> = {}) {
        const passwordHash = bcrypt.hashSync('password', 4);
        const tx = {
            user: { findFirst: vi.fn().mockResolvedValue(user(passwordHash)) },
            mobileDevice: {
                findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, publicKey: null, platform: 'IOS' }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            mobilePushToken: {
                findFirst: vi.fn().mockResolvedValue(null),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                create: vi.fn().mockResolvedValue({}),
                update: vi.fn().mockResolvedValue({}),
            },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            $queryRaw: vi.fn().mockResolvedValue([{ id: USER_ID }]),
            ...overrides,
        };
        const db = { ...tx, $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) };
        return {
            tx,
            service: createMobileAuthService({
                workspaceDiscoveryDb: { company: { findFirst: vi.fn() } },
                tenantDb: () => db as never,
                tokenSecret: SECRET,
                challengeStore: challengeStore(),
                now: () => NOW,
                minimumPublicLatencyMs: 0,
                checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
                recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
            }),
        };
    }
    it('uses the narrow pre-auth company lookup, then binds a challenge to one tenant user and consumes it only once', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const tenantDb = {
            user: { findFirst: vi.fn().mockResolvedValue(user(passwordHash)) },
            mobileDevice: { findFirst: vi.fn() },
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                user: { findFirst: vi.fn().mockResolvedValue(user(passwordHash)) },
                mobileDevice: {
                    upsert: vi.fn().mockResolvedValue({ id: DEVICE_ID }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
                activityLog: { create: vi.fn().mockResolvedValue({}) },
                $queryRaw: vi.fn().mockResolvedValue([{ id: USER_ID }]),
            }),
        };
        const workspaceDiscoveryDb = {
            company: {
                findFirst: vi.fn().mockResolvedValue({
                    id: COMPANY_ID, isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null,
                }),
            },
        };
        const tenantDbFor = vi.fn(() => tenantDb as never);
        const service = createMobileAuthService({
            workspaceDiscoveryDb,
            tenantDb: tenantDbFor,
            tokenSecret: SECRET,
            challengeStore: challengeStore(),
            now: () => NOW,
            minimumPublicLatencyMs: 0,
            checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
            recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
        });

        const workspace = await service.discoverWorkspace('acme.example');
        const challenge = await service.issueChallenge({
            workspaceToken: workspace.workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000004',
            deviceName: 'Bridge iPad',
            platform: 'IOS',
        });
        const login = await service.login({
            challengeToken: challenge.challengeToken,
            identifier: 'crew@example.com',
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'not-configured', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' });

        if (!('accessToken' in login)) throw new Error('expected a full mobile session');
        expect(login.deviceId).toBe(DEVICE_ID);
        const accessClaims = service.tokenService.verifyAccessToken(login.accessToken, Math.floor(NOW.getTime() / 1_000));
        tenantDb.mobileDevice.findFirst.mockResolvedValue({
            id: DEVICE_ID,
            sessionId: login.deviceSessionId,
            userId: USER_ID,
            companyId: COMPANY_ID,
            platform: 'IOS',
            authzFingerprint: accessClaims.authzVersion,
        });
        await expect(service.authenticate(login.accessToken)).resolves.toMatchObject({
            device: { id: DEVICE_ID, sessionId: login.deviceSessionId },
            user: { id: USER_ID, companyId: COMPANY_ID },
        });
        expect(workspaceDiscoveryDb.company.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({ id: true }),
        }));
        expect(tenantDbFor).toHaveBeenCalledWith(COMPANY_ID);
        await expect(service.login({
            challengeToken: challenge.challengeToken,
            identifier: 'crew@example.com',
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'not-configured', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 401,
            code: 'MOBILE_AUTH_FAILED',
        });
    });

    it('never resurrects a deletion-pending principal and issues only a restricted privacy-status credential', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const deletionPending = { ...user(passwordHash), mobileDeletionRequestedAt: NOW };
        const upsert = vi.fn();
        const transaction = {
            user: { findFirst: vi.fn().mockResolvedValue(deletionPending) },
            mobileDeletionRequest: {
                findFirst: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000090' }),
            },
            mobileDevice: { upsert, updateMany: vi.fn() },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            $queryRaw: vi.fn().mockResolvedValue([{ id: USER_ID }]),
        };
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(deletionPending) },
            $transaction: async (work: (value: typeof transaction) => Promise<unknown>) => work(transaction),
        };
        const service = createMobileAuthService({
            workspaceDiscoveryDb: { company: { findFirst: vi.fn() } },
            tenantDb: () => db as never,
            tokenSecret: SECRET,
            challengeStore: challengeStore(),
            now: () => NOW,
            minimumPublicLatencyMs: 0,
            checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
            recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
        });
        const issued = await service.issueChallenge({
            workspaceToken: service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000)),
            identifier: deletionPending.email,
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Deleted Account iPhone',
            platform: 'IOS',
        });

        const result = await service.login({
            challengeToken: issued.challengeToken,
            identifier: deletionPending.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' });

        expect(result).toMatchObject({
            access: 'PRIVACY_STATUS_ONLY',
            privacyStatusToken: expect.any(String),
            expiresInSeconds: 900,
        });
        expect(result).not.toHaveProperty('accessToken');
        expect(result).not.toHaveProperty('refreshToken');
        expect(upsert).not.toHaveBeenCalled();
        if (typeof result.privacyStatusToken !== 'string') throw new Error('expected a privacy-status credential');
        expect(() => service.tokenService.verifyAccessToken(result.privacyStatusToken!, Math.floor(NOW.getTime() / 1_000))).toThrow();
        expect(() => service.tokenService.verifyRefreshToken(result.privacyStatusToken!, Math.floor(NOW.getTime() / 1_000))).toThrow();
    });

    it('revokes the active device when a replayed refresh token fails its stored hash or CAS generation', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const activeDevice = {
            id: DEVICE_ID,
            userId: USER_ID,
            sessionId: '00000000-0000-4000-8000-000000000005',
            refreshTokenHash: 'not-the-presented-token',
            refreshGeneration: 1,
            isActive: true,
            revokedAt: null,
        };
        const revoked = vi.fn().mockResolvedValue({ count: 1 });
        const tenantDb = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                mobileDevice: { findFirst: vi.fn().mockResolvedValue(activeDevice), updateMany: revoked },
                mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
                activityLog: { create: vi.fn().mockResolvedValue({}) },
                user: { findFirst: vi.fn().mockResolvedValue(user(passwordHash)) },
            }),
        };
        const service = createMobileAuthService({
            workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => tenantDb as never, tokenSecret: SECRET, challengeStore: challengeStore(), now: () => NOW,
            minimumPublicLatencyMs: 0, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(),
        });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: activeDevice.sessionId, authzVersion: 'a'.repeat(64), refreshGeneration: 1,
        }, Math.floor(NOW.getTime() / 1_000));

        await expect(service.refresh(token, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toBeInstanceOf(MobileApiError);
        expect(revoked).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: DEVICE_ID, userId: USER_ID, revokedAt: null }),
            data: expect.objectContaining({ isActive: false, revokeReason: 'REFRESH_REPLAY' }),
        }));
    });

    it('rejects malformed public auth inputs and challenge infrastructure failures without an oracle', async () => {
        const unavailableStore: MobileChallengeStore = {
            store: vi.fn().mockRejectedValue(new Error('redis unavailable')),
            consume: vi.fn().mockResolvedValue(null),
        };
        const service = createMobileAuthService({
            workspaceDiscoveryDb: { company: { findFirst: vi.fn().mockRejectedValue(new Error('db down')) } },
            tenantDb: vi.fn(), tokenSecret: SECRET, challengeStore: unavailableStore, now: () => NOW,
            minimumPublicLatencyMs: 0, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(),
        });
        await expect(service.discoverWorkspace('x')).rejects.toMatchObject({ code: 'MOBILE_AUTH_REQUEST_INVALID' });
        await expect(service.discoverWorkspace('valid.example')).resolves.toMatchObject({ next: 'CHALLENGE' });
        await expect(service.issueChallenge({
            workspaceToken: 'invalid', identifier: 'crew@example.com', installationId: 'invalid', deviceName: 'iPad', platform: 'IOS',
        })).rejects.toMatchObject({ code: 'MOBILE_AUTH_REQUEST_INVALID' });
        const validChallengeInput = {
            workspaceToken: 'invalid',
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000004',
            deviceName: 'iPad',
            platform: 'IOS' as const,
        };
        await expect(service.issueChallenge({ ...validChallengeInput, osVersion: 'x'.repeat(81) }))
            .rejects.toMatchObject({ code: 'MOBILE_AUTH_REQUEST_INVALID' });
        await expect(service.issueChallenge({ ...validChallengeInput, publicKey: 'not base64!' }))
            .rejects.toMatchObject({ code: 'MOBILE_AUTH_REQUEST_INVALID' });
        await expect(service.issueChallenge(validChallengeInput))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_AUTH_FAILED' });

        const decoy = await service.discoverWorkspace('decoy.example');
        await expect(service.issueChallenge({
            workspaceToken: decoy.workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000004',
            deviceName: 'iPad',
            platform: 'IOS',
        })).rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_AUTH_UNAVAILABLE' });
    });

    it('authenticates a current access token and rejects stale authorization or device state', async () => {
        const passwordHash = await bcrypt.hash('password', 4);
        const seed = user(passwordHash);
        const { service } = managementService();
        const authzVersion = service.tokenService.issueAccessToken({
            companyId: COMPANY_ID,
            userId: USER_ID,
            email: seed.email,
            role: seed.role,
            deviceId: DEVICE_ID,
            deviceSessionId: '00000000-0000-4000-8000-000000000005',
            authzVersion: 'b'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));
        await expect(service.authenticate(authzVersion)).rejects.toMatchObject({ code: 'MOBILE_AUTHORIZATION_CHANGED' });
        await expect(service.authenticate('invalid')).rejects.toMatchObject({ code: 'MOBILE_TOKEN_INVALID' });

        const ineligible = managementService({ user: { findFirst: vi.fn().mockResolvedValue(null) } }).service;
        const validButIneligible = ineligible.tokenService.issueAccessToken({
            companyId: COMPANY_ID,
            userId: USER_ID,
            email: seed.email,
            role: seed.role,
            deviceId: DEVICE_ID,
            deviceSessionId: '00000000-0000-4000-8000-000000000005',
            authzVersion: 'a'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));
        await expect(ineligible.authenticate(validButIneligible)).rejects.toMatchObject({ code: 'MOBILE_AUTH_FAILED' });
    });

    it('revokes, updates and pushes only the authenticated current device', async () => {
        const { service, tx } = managementService();
        const auth = authenticatedContext();
        await expect(service.revokeDevice(auth, DEVICE_ID, { ipAddress: '127.0.0.1', userAgent: 'test' }, 'LOGOUT')).resolves.toEqual({ revoked: true });
        expect(tx.mobilePushToken.updateMany).toHaveBeenCalled();

        await expect(service.registerCurrentDevice(auth, {
            deviceId: DEVICE_ID, deviceName: 'Bridge iPad', osVersion: '18.0', appVersion: '1.0.0',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).resolves.toEqual({ deviceId: DEVICE_ID, status: 'ACTIVE' });
        expect(tx.mobileDevice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ deviceName: 'Bridge iPad', osVersion: '18.0' }),
        }));

        const registered = await service.registerPushToken(auth, {
            protocolVersion: 2, schemaVersion: 1,
            deviceId: DEVICE_ID, platform: MobilePushPlatform.APNS, token: 'a'.repeat(64), registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' });
        expect(registered).toEqual({ deviceId: DEVICE_ID, platform: 'APNS', status: 'REGISTERED' });
        expect(tx.mobilePushToken.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID, tokenHash: expect.any(String) }),
        }));
    });

    it('fails closed on foreign device management, key rotation, invalid push time and token hash races', async () => {
        const auth = authenticatedContext();
        const { service, tx } = managementService();
        await expect(service.revokeDevice(auth, 'invalid', { ipAddress: 'x', userAgent: 'test' })).rejects.toMatchObject({ code: 'MOBILE_AUTH_REQUEST_INVALID' });
        await expect(service.registerCurrentDevice(auth, { deviceId: 'foreign', deviceName: 'x' }, { ipAddress: 'x', userAgent: 'test' }))
            .rejects.toMatchObject({ code: 'MOBILE_DEVICE_NOT_FOUND' });
        tx.mobileDevice.findFirst.mockResolvedValueOnce({ id: DEVICE_ID, publicKey: 'old-key' });
        await expect(service.registerCurrentDevice(auth, { deviceId: DEVICE_ID, deviceName: 'x', publicKey: 'new-key' }, { ipAddress: 'x', userAgent: 'test' }))
            .rejects.toMatchObject({ code: 'MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT' });
        await expect(service.registerPushToken(auth, { protocolVersion: 2, schemaVersion: 1, deviceId: DEVICE_ID, platform: MobilePushPlatform.FCM, token: 'x', registeredAt: 'invalid' }, { ipAddress: 'x', userAgent: 'test' }))
            .rejects.toMatchObject({ code: 'MOBILE_PUSH_REGISTRATION_INVALID' });

        tx.mobilePushToken.findFirst.mockRejectedValueOnce({ code: 'P2002' });
        await expect(service.registerPushToken(auth, {
            protocolVersion: 2, schemaVersion: 1,
            deviceId: DEVICE_ID, platform: MobilePushPlatform.APNS, token: 'b'.repeat(64), registeredAt: NOW.toISOString(),
        }, { ipAddress: 'x', userAgent: 'test' })).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });
    });

    it('rejects drain-only push registration before any tenant transaction', async () => {
        const auth = authenticatedContext();
        const { service, tx } = managementService();

        await expect(service.registerPushToken(auth, {
            protocolVersion: 1,
            schemaVersion: 1,
            deviceId: DEVICE_ID,
            platform: MobilePushPlatform.APNS,
            token: 'a'.repeat(64),
            registeredAt: NOW.toISOString(),
        }, { ipAddress: 'x', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 426, code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' });
        expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
    });
});
