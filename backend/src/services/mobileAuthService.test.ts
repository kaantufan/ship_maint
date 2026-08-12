import bcrypt from 'bcryptjs';
import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMobileAuthService, MobileApiError, type MobileChallengeStore } from './mobileAuthService';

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
    it('uses the narrow pre-auth company lookup, then binds a challenge to one tenant user and consumes it only once', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const tenantDb = {
            user: { findFirst: vi.fn().mockResolvedValue(user(passwordHash)) },
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                user: { findFirst: vi.fn().mockResolvedValue(user(passwordHash)) },
                mobileDevice: {
                    upsert: vi.fn().mockResolvedValue({ id: DEVICE_ID }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
                activityLog: { create: vi.fn().mockResolvedValue({}) },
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

        expect(login.deviceId).toBe(DEVICE_ID);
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
});
