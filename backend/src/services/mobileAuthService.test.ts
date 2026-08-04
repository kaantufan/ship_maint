import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import { createMobileAuthService, MobileApiError, type MobileAuthContext } from './mobileAuthService';

const SECRET = 'mobile-auth-service-test-secret-with-adequate-length';
const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const SESSION_ID = '00000000-0000-4000-8000-000000000004';
const NOW = new Date('2026-08-04T20:00:00.000Z');

function user(role: UserRole = UserRole.TECHNICIAN) {
    return {
        id: USER_ID,
        companyId: COMPANY_ID,
        email: 'crew@example.com',
        passwordHash: bcrypt.hashSync('correct-horse-battery-staple', 4),
        name: 'Crew Member',
        role,
        invitedById: null,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-08-04T19:00:00.000Z'),
        rank: null,
        company: {
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
            features: {},
        },
    };
}

function buildService(db: any, globalDb: any = { company: { findFirst: vi.fn() } }) {
    return createMobileAuthService({
        globalDb,
        tenantDb: () => db,
        tokenSecret: SECRET,
        minimumPublicLatencyMs: 0,
        now: () => NOW,
        checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
        recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
    });
}

function deviceFor(currentUser = user()) {
    return {
        id: DEVICE_ID,
        companyId: COMPANY_ID,
        userId: USER_ID,
        sessionId: SESSION_ID,
        platform: 'IOS',
        authzFingerprint: buildUserAuthorizationVersion(currentUser),
        isActive: true,
        revokedAt: null,
        refreshGeneration: 1,
        refreshExpiresAt: new Date('2026-09-01T00:00:00.000Z'),
    };
}

describe('mobile auth service boundaries', () => {
    beforeEach(() => vi.clearAllMocks());

    it('returns the same public workspace response shape for known and unknown workspaces without exposing tenant IDs', async () => {
        const companyFind = vi.fn()
            .mockResolvedValueOnce({ id: COMPANY_ID, isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null })
            .mockResolvedValueOnce(null);
        const service = buildService({}, { company: { findFirst: companyFind } });
        const known = await service.discoverWorkspace('fleet-one');
        const unknown = await service.discoverWorkspace('missing-fleet');

        expect(Object.keys(known)).toEqual(Object.keys(unknown));
        expect(known.workspaceToken).not.toContain(COMPANY_ID);
        expect(unknown.workspaceToken).not.toContain(COMPANY_ID);
        expect(service.tokenService.verifyWorkspaceToken(known.workspaceToken, Math.floor(NOW.getTime() / 1_000)).eligible).toBe(true);
        expect(service.tokenService.verifyWorkspaceToken(unknown.workspaceToken, Math.floor(NOW.getTime() / 1_000)).eligible).toBe(false);
    });

    it('keeps challenge responses stable and never exposes a stable device identifier before login', async () => {
        const current = user();
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: {
                findFirst: vi.fn().mockResolvedValue(null),
                create: vi.fn().mockResolvedValue({ id: DEVICE_ID }),
            },
        };
        const service = buildService(db);
        const nowSeconds = Math.floor(NOW.getTime() / 1_000);
        const realWorkspace = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, nowSeconds);
        const decoyWorkspace = service.tokenService.issueWorkspaceToken('00000000-0000-4000-8000-000000000099', false, nowSeconds);
        const input = {
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS' as const,
        };
        const real = await service.issueChallenge({ ...input, workspaceToken: realWorkspace });
        const decoy = await service.issueChallenge({ ...input, workspaceToken: decoyWorkspace });

        expect(Object.keys(real)).toEqual(Object.keys(decoy));
        expect(real).not.toHaveProperty('deviceId');
        expect(decoy).not.toHaveProperty('deviceId');
        expect(real.challengeToken).toHaveLength(decoy.challengeToken.length);
    });

    it('rejects browser, impersonation, and platform-admin token types before any tenant lookup', async () => {
        const tenantDb = vi.fn();
        const service = createMobileAuthService({
            globalDb: {}, tenantDb, tokenSecret: SECRET, minimumPublicLatencyMs: 0,
            now: () => NOW, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(),
        });
        for (const type of ['user', 'impersonation', 'admin']) {
            const forged = jwt.sign({
                type,
                clientType: type === 'admin' ? 'PLATFORM' : undefined,
                companyId: COMPANY_ID,
                userId: USER_ID,
                deviceId: DEVICE_ID,
                deviceSessionId: SESSION_ID,
                authzVersion: 'a'.repeat(64),
            }, SECRET, { expiresIn: 60 });
            await expect(service.authenticate(forged)).rejects.toMatchObject({ code: 'MOBILE_TOKEN_INVALID' });
        }
        expect(tenantDb).not.toHaveBeenCalled();
    });

    it('fails closed for stale authorization and wrong or revoked device ownership', async () => {
        const current = user();
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: { findFirst: vi.fn().mockResolvedValue(deviceFor(current)) },
        };
        const service = buildService(db);
        const stale = service.tokenService.issueAccessToken({
            companyId: COMPANY_ID, userId: USER_ID, email: current.email, role: current.role,
            deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion: 'f'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));
        await expect(service.authenticate(stale)).rejects.toMatchObject({ code: 'MOBILE_AUTHORIZATION_CHANGED' });

        const currentToken = service.tokenService.issueAccessToken({
            companyId: COMPANY_ID, userId: USER_ID, email: current.email, role: current.role,
            deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion: buildUserAuthorizationVersion(current),
        }, Math.floor(NOW.getTime() / 1_000));
        db.mobileDevice.findFirst.mockResolvedValue(null);
        await expect(service.authenticate(currentToken)).rejects.toMatchObject({ code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });
    });

    it('rejects expired or replayed one-time challenges with the same canonical outward error', async () => {
        const service = buildService({
            user: { findFirst: vi.fn().mockResolvedValue(user()) },
            mobileDevice: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        });
        const challenge = service.tokenService.issueChallengeToken({
            companyId: COMPANY_ID,
            userId: USER_ID,
            deviceId: DEVICE_ID,
            identifierHash: crypto.createHash('sha256').update('crew@example.com').digest('hex'),
            challengeDigest: 'b'.repeat(64),
            eligible: true,
        }, Math.floor(NOW.getTime() / 1_000));
        const request = {
            challengeToken: challenge,
            identifier: 'crew@example.com',
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        };
        const context = { ipAddress: '127.0.0.1', userAgent: 'test' };
        await expect(service.login(request, context)).rejects.toMatchObject({
            statusCode: 401,
            code: 'MOBILE_AUTH_FAILED',
            message: 'Unable to complete mobile authentication',
        });
    });

    it('rotates refresh tokens transactionally and revokes the active device on replay', async () => {
        const current = user();
        const mutable = {
            ...deviceFor(current),
            refreshTokenHash: '',
        };
        const audit = vi.fn().mockResolvedValue({});
        const updateMany = vi.fn(async ({ data }: any) => {
            if (data.refreshTokenHash) Object.assign(mutable, data);
            if (data.revokedAt) Object.assign(mutable, data);
            return { count: 1 };
        });
        const tx = {
            mobileDevice: { findFirst: vi.fn(async () => ({ ...mutable })), updateMany },
            mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            activityLog: { create: audit },
        };
        const db = { $transaction: (callback: (value: any) => unknown) => callback(tx) };
        const service = buildService(db);
        const refresh = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: SESSION_ID, authzVersion: buildUserAuthorizationVersion(current), refreshGeneration: 1,
        }, Math.floor(NOW.getTime() / 1_000));
        mutable.refreshTokenHash = crypto.createHash('sha256').update(refresh).digest('hex');

        const rotated = await service.refresh(refresh, { ipAddress: '127.0.0.1', userAgent: 'test' });
        expect(rotated.refreshToken).not.toBe(refresh);
        expect(mutable.refreshGeneration).toBe(2);
        expect(audit).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_REFRESH_ROTATED' }),
        }));

        await expect(service.refresh(refresh, { ipAddress: '127.0.0.1', userAgent: 'test' }))
            .rejects.toMatchObject({ code: 'MOBILE_REFRESH_INVALID' });
        expect(mutable.isActive).toBe(false);
    });

    it('never transfers a push token owned by another device or principal', async () => {
        const current = user();
        const tx = {
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID }) },
            mobilePushToken: {
                findFirst: vi.fn().mockResolvedValue({ id: 'foreign-token', deviceId: '00000000-0000-4000-8000-000000000099', userId: '00000000-0000-4000-8000-000000000098' }),
                update: vi.fn(), create: vi.fn(),
            },
            activityLog: { create: vi.fn() },
        };
        const service = buildService({ $transaction: (callback: (value: any) => unknown) => callback(tx) });
        const auth = {
            authzFingerprint: buildUserAuthorizationVersion(current),
            device: { id: DEVICE_ID, sessionId: SESSION_ID, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
            user: { id: USER_ID, companyId: COMPANY_ID, email: current.email, name: current.name, role: current.role, rank: null },
        } as MobileAuthContext;
        await expect(service.registerPushToken(auth, {
            deviceId: DEVICE_ID, platform: 'APNS', token: 'foreign-sensitive-token', registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 404,
            code: 'MOBILE_DEVICE_NOT_FOUND',
        });
        expect(tx.mobilePushToken.update).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
    });

    it('rotates an owned push token transactionally without persisting the bearer in plaintext', async () => {
        const current = user();
        const update = vi.fn().mockResolvedValue({});
        const tx = {
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID }) },
            mobilePushToken: {
                findFirst: vi.fn()
                    .mockResolvedValueOnce(null)
                    .mockResolvedValueOnce({ id: 'owned-push-token' }),
                update,
                create: vi.fn(),
            },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
        };
        const service = buildService({ $transaction: (callback: (value: any) => unknown) => callback(tx) });
        const auth = {
            authzFingerprint: buildUserAuthorizationVersion(current),
            device: { id: DEVICE_ID, sessionId: SESSION_ID, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
            user: { id: USER_ID, companyId: COMPANY_ID, email: current.email, name: current.name, role: current.role, rank: null },
        } as MobileAuthContext;
        const token = 'owned-sensitive-push-token';
        await service.registerPushToken(auth, {
            deviceId: DEVICE_ID, platform: 'APNS', token, registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' });

        expect(update).toHaveBeenCalledWith({
            where: { id: 'owned-push-token' },
            data: expect.objectContaining({
                tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
                tokenCiphertext: expect.stringMatching(/^v1\./),
            }),
        });
        expect(JSON.stringify(update.mock.calls)).not.toContain(token);
    });
});
