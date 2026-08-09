import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import {
    createMobileAuthService,
    MobileApiError,
    type MobileAuthContext,
    type MobileChallengeRecord,
    type MobileChallengeStore,
} from './mobileAuthService';
import {
    MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH,
    MOBILE_CHALLENGE_TOKEN_MAX_LENGTH,
} from './mobileTokenService';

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
        mobileDeletionRequestedAt: null,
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

function atomicChallengeStore(): MobileChallengeStore {
    const entries = new Map<string, MobileChallengeRecord>();
    return {
        store: vi.fn(async (id, value) => {
            if (entries.has(id)) throw new Error('challenge collision');
            entries.set(id, structuredClone(value));
        }),
        consume: vi.fn(async (id) => {
            const value = entries.get(id) ?? null;
            entries.delete(id);
            return value ? structuredClone(value) : null;
        }),
    };
}

function buildService(
    db: any,
    globalDb: any = { company: { findFirst: vi.fn() } },
    challengeStore: MobileChallengeStore = atomicChallengeStore(),
) {
    return createMobileAuthService({
        globalDb,
        tenantDb: () => db,
        challengeStore,
        tokenSecret: SECRET,
        minimumPublicLatencyMs: 0,
        now: () => NOW,
        checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
        recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
    });
}

function authContext(current = user()): MobileAuthContext {
    return {
        claims: {} as any,
        accessToken: 'mobile-access-token',
        authzFingerprint: buildUserAuthorizationVersion(current),
        device: { id: DEVICE_ID, sessionId: SESSION_ID, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: current.email, name: current.name, role: current.role, rank: null },
    };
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

type RefreshRevocationScenario = 'digest-mismatch' | 'account-ineligible' | 'authorization-changed' | 'cas-loss';

function refreshRevocationHarness(scenario: RefreshRevocationScenario, auditFails = false) {
    const tokenUser = user();
    const currentUser = scenario === 'account-ineligible'
        ? { ...tokenUser, isActive: false }
        : scenario === 'authorization-changed'
            ? user(UserRole.MANAGER)
            : tokenUser;
    const committed = {
        device: { ...deviceFor(tokenUser), refreshTokenHash: '', previousRefreshTokenHash: null as string | null },
        push: { revokedAt: null as Date | null },
        audits: [] as Array<Record<string, unknown>>,
    };
    const db = {
        $transaction: async (callback: (tx: any) => Promise<unknown>) => {
            const draft = structuredClone(committed);
            const tx = {
                mobileDevice: {
                    findFirst: vi.fn(async () => draft.device.isActive ? { ...draft.device } : null),
                    updateMany: vi.fn(async ({ where, data }: any) => {
                        if (where.refreshTokenHash !== undefined && scenario === 'cas-loss') return { count: 0 };
                        Object.assign(draft.device, data);
                        return { count: 1 };
                    }),
                },
                mobilePushToken: {
                    updateMany: vi.fn(async ({ data }: any) => {
                        Object.assign(draft.push, data);
                        return { count: 1 };
                    }),
                },
                user: { findFirst: vi.fn().mockResolvedValue(currentUser) },
                activityLog: {
                    create: vi.fn(async ({ data }: any) => {
                        if (auditFails) throw new Error('audit unavailable');
                        draft.audits.push(structuredClone(data));
                        return {};
                    }),
                },
            };
            const result = await callback(tx);
            Object.assign(committed.device, draft.device);
            Object.assign(committed.push, draft.push);
            committed.audits.splice(0, committed.audits.length, ...draft.audits);
            return result;
        },
    };
    const service = buildService(db);
    const refreshToken = service.tokenService.issueRefreshToken({
        companyId: COMPANY_ID,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        deviceSessionId: SESSION_ID,
        authzVersion: buildUserAuthorizationVersion(tokenUser),
        refreshGeneration: 1,
    }, Math.floor(NOW.getTime() / 1_000));
    committed.device.refreshTokenHash = scenario === 'digest-mismatch'
        ? crypto.createHash('sha256').update('different-refresh-token').digest('hex')
        : crypto.createHash('sha256').update(refreshToken).digest('hex');
    return { committed, refreshToken, service };
}

describe('mobile auth service boundaries', () => {
    beforeEach(() => vi.clearAllMocks());

    it('never resurrects a deletion-pending principal and issues only a restricted privacy-status credential', async () => {
        const deletionPending = { ...user(), mobileDeletionRequestedAt: NOW };
        const upsert = vi.fn();
        const tx = {
            user: { findFirst: vi.fn().mockResolvedValue(deletionPending) },
            mobileDeletionRequest: {
                findFirst: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000090', status: 'PSEUDONYMIZATION_PENDING' }),
            },
            mobileDevice: { upsert, updateMany: vi.fn() },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            $queryRaw: vi.fn().mockResolvedValue([{ id: USER_ID }]),
        };
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(deletionPending) },
            $transaction: (callback: (value: any) => unknown) => callback(tx),
        };
        const service = buildService(db);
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
        expect(() => service.tokenService.verifyAccessToken(result.privacyStatusToken, Math.floor(NOW.getTime() / 1_000)))
            .toThrow();
        expect(() => service.tokenService.verifyRefreshToken(result.privacyStatusToken, Math.floor(NOW.getTime() / 1_000)))
            .toThrow();

        const unknownService = buildService({
            user: { findFirst: vi.fn().mockResolvedValue(null) },
        });
        const unknown = await unknownService.issueChallenge({
            workspaceToken: unknownService.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000)),
            identifier: 'unknown@example.com',
            installationId: '00000000-0000-4000-8000-000000000011',
            deviceName: 'Deleted Account iPhone',
            platform: 'IOS',
        });
        expect(Object.keys(issued)).toEqual(Object.keys(unknown));
        expect(issued.challenge).toHaveLength(unknown.challenge.length);
        expect(issued.challengeToken).toHaveLength(unknown.challengeToken.length);
    });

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

    it('keeps known and unknown challenges shape-compatible without persistent device writes', async () => {
        const current = user();
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: {
                findFirst: vi.fn().mockResolvedValue(null),
                create: vi.fn().mockResolvedValue({ id: DEVICE_ID }),
                update: vi.fn(),
            },
        };
        const store = atomicChallengeStore();
        const service = buildService(db, undefined, store);
        const nowSeconds = Math.floor(NOW.getTime() / 1_000);
        const realWorkspace = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, nowSeconds);
        const decoyWorkspace = service.tokenService.issueWorkspaceToken('00000000-0000-4000-8000-000000000099', false, nowSeconds);
        const input = {
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS' as const,
            publicKey: 'sensitive-preauth-public-key',
        };
        const real = await service.issueChallenge({ ...input, workspaceToken: realWorkspace });
        const decoy = await service.issueChallenge({ ...input, workspaceToken: decoyWorkspace });

        expect(Object.keys(real)).toEqual(Object.keys(decoy));
        expect(real).not.toHaveProperty('deviceId');
        expect(decoy).not.toHaveProperty('deviceId');
        expect(real.challengeToken).toHaveLength(decoy.challengeToken.length);
        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(db.mobileDevice.create).not.toHaveBeenCalled();
        expect(db.mobileDevice.update).not.toHaveBeenCalled();
        expect(JSON.stringify((store.store as any).mock.calls)).not.toContain('sensitive-preauth-public-key');
    });

    it('fails closed when the atomic cross-process challenge store is unavailable', async () => {
        const store: MobileChallengeStore = {
            store: vi.fn().mockRejectedValue(new Error('redis unavailable')),
            consume: vi.fn(),
        };
        const service = buildService(
            { user: { findFirst: vi.fn().mockResolvedValue(user()) }, mobileDevice: { create: vi.fn() } },
            undefined,
            store,
        );
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));

        await expect(service.issueChallenge({
            workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS',
        })).rejects.toMatchObject({ statusCode: 503, code: 'MOBILE_AUTH_UNAVAILABLE' });
    });

    it('issues concurrent same-installation challenges without device uniqueness writes or a 500 oracle', async () => {
        const current = user();
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), upsert: vi.fn() },
        };
        const service = buildService(db);
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));
        const request = {
            workspaceToken,
            identifier: current.email,
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Concurrent iPhone',
            platform: 'IOS' as const,
        };

        const responses = await Promise.all([
            service.issueChallenge(request),
            service.issueChallenge(request),
        ]);
        expect(responses).toHaveLength(2);
        expect(Object.keys(responses[0])).toEqual(Object.keys(responses[1]));
        expect(db.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(db.mobileDevice.create).not.toHaveBeenCalled();
        expect(db.mobileDevice.update).not.toHaveBeenCalled();
        expect(db.mobileDevice.upsert).not.toHaveBeenCalled();
    });

    it('turns a pre-auth tenant lookup failure into the same decoy challenge shape', async () => {
        const failing = buildService({ user: { findFirst: vi.fn().mockRejectedValue(new Error('database unavailable')) } });
        const decoy = buildService({ user: { findFirst: vi.fn() } });
        const nowSeconds = Math.floor(NOW.getTime() / 1_000);
        const request = {
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS' as const,
        };
        const failedLookupResponse = await failing.issueChallenge({
            ...request,
            workspaceToken: failing.tokenService.issueWorkspaceToken(COMPANY_ID, true, nowSeconds),
        });
        const unknownResponse = await decoy.issueChallenge({
            ...request,
            workspaceToken: decoy.tokenService.issueWorkspaceToken('00000000-0000-4000-8000-000000000099', false, nowSeconds),
        });

        expect(Object.keys(failedLookupResponse)).toEqual(Object.keys(unknownResponse));
        expect(failedLookupResponse.challengeToken).toHaveLength(unknownResponse.challengeToken.length);
    });

    it('rejects oversized public keys before user or challenge-store work', async () => {
        const store = atomicChallengeStore();
        const db = { user: { findFirst: vi.fn() } };
        const service = buildService(db, undefined, store);
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));

        await expect(service.issueChallenge({
            workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS',
            publicKey: 'k'.repeat(4_097),
        })).rejects.toMatchObject({ statusCode: 400, code: 'MOBILE_AUTH_REQUEST_INVALID' });
        expect(db.user.findFirst).not.toHaveBeenCalled();
        expect(store.store).not.toHaveBeenCalled();
    });

    it('rejects non-printable public-key expansion before user or challenge-store work', async () => {
        const store = atomicChallengeStore();
        const db = { user: { findFirst: vi.fn() } };
        const service = buildService(db, undefined, store);
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));

        await expect(service.issueChallenge({
            workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS',
            publicKey: '\u0000'.repeat(MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH),
        })).rejects.toMatchObject({ statusCode: 400, code: 'MOBILE_AUTH_REQUEST_INVALID' });
        expect(db.user.findFirst).not.toHaveBeenCalled();
        expect(store.store).not.toHaveBeenCalled();
    });

    it('accepts the maximum printable public key and issues a verifier-compatible bounded token', async () => {
        const store = atomicChallengeStore();
        const service = buildService({ user: { findFirst: vi.fn().mockResolvedValue(user()) } }, undefined, store);
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));
        const publicKey = 'A'.repeat(MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH);

        const issued = await service.issueChallenge({
            workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS',
            publicKey,
        });

        expect(issued.challengeToken.length).toBeLessThanOrEqual(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH);
        expect(service.tokenService.verifyChallengeToken(
            issued.challengeToken,
            Math.floor(NOW.getTime() / 1_000),
        ).publicKey).toBe(publicKey);
        expect(store.store).toHaveBeenCalledOnce();
    });

    it('rejects post-seal challenge expansion canonically without storing an unusable challenge', async () => {
        const store = atomicChallengeStore();
        const db = { user: { findFirst: vi.fn().mockResolvedValue(user()) } };
        const service = buildService(db, undefined, store);
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));

        await expect(service.issueChallenge({
            workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: '\u0000'.repeat(160),
            platform: 'IOS',
            osVersion: '\u0000'.repeat(80),
            appVersion: '\u0000'.repeat(80),
            publicKey: 'A'.repeat(MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH),
        })).rejects.toMatchObject({
            statusCode: 400,
            code: 'MOBILE_AUTH_REQUEST_INVALID',
            message: 'Mobile challenge request is invalid',
        });
        expect(store.store).not.toHaveBeenCalled();
    });

    it('rejects browser, impersonation, and platform-admin token types before any tenant lookup', async () => {
        const tenantDb = vi.fn();
        const service = createMobileAuthService({
            globalDb: {}, tenantDb, challengeStore: atomicChallengeStore(), tokenSecret: SECRET, minimumPublicLatencyMs: 0,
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

    it('atomically consumes a challenge once and creates no device before successful credentials', async () => {
        const current = user();
        const upsert = vi.fn(async ({ create }: any) => ({ id: create.id }));
        const tx = {
            $queryRaw: vi.fn().mockResolvedValue([{ id: USER_ID }]),
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: { upsert, updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
        };
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: { create: vi.fn(), update: vi.fn(), upsert },
            $transaction: (callback: (value: any) => unknown) => callback(tx),
        };
        const service = buildService(db);
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));
        const issued = await service.issueChallenge({
            workspaceToken,
            identifier: 'crew@example.com',
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS',
            publicKey: 'bounded-key',
        });
        expect(db.mobileDevice.create).not.toHaveBeenCalled();
        expect(db.mobileDevice.update).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
        const request = {
            challengeToken: issued.challengeToken,
            identifier: 'crew@example.com',
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        };
        const context = { ipAddress: '127.0.0.1', userAgent: 'test' };
        const results = await Promise.allSettled([
            service.login(request, context),
            service.login(request, context),
        ]);

        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
        expect((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason)
            .toMatchObject({ statusCode: 401, code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication' });
        expect(upsert).toHaveBeenCalledOnce();
    });

    it('does not expose a post-consume tenant read failure or device uniqueness race as a 500 oracle', async () => {
        const current = user();
        const userFind = vi.fn()
            .mockResolvedValueOnce(current)
            .mockRejectedValueOnce(new Error('tenant read unavailable'));
        const readFailureDb = { user: { findFirst: userFind }, mobileDevice: { upsert: vi.fn() } };
        const readFailureService = buildService(readFailureDb);
        const nowSeconds = Math.floor(NOW.getTime() / 1_000);
        const request = {
            identifier: current.email,
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Test iPhone',
            platform: 'IOS' as const,
        };
        const issued = await readFailureService.issueChallenge({
            ...request,
            workspaceToken: readFailureService.tokenService.issueWorkspaceToken(COMPANY_ID, true, nowSeconds),
        });
        const login = {
            challengeToken: issued.challengeToken,
            identifier: current.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        };
        await expect(readFailureService.login(login, { ipAddress: '127.0.0.1', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_AUTH_FAILED' });

        const p2002 = Object.assign(new Error('unique race'), { code: 'P2002' });
        const raceDb = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: { upsert: vi.fn() },
            $transaction: vi.fn().mockRejectedValue(p2002),
        };
        const raceService = buildService(raceDb);
        const raceChallenge = await raceService.issueChallenge({
            ...request,
            workspaceToken: raceService.tokenService.issueWorkspaceToken(COMPANY_ID, true, nowSeconds),
        });
        await expect(raceService.login({ ...login, challengeToken: raceChallenge.challengeToken }, { ipAddress: '127.0.0.1', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_AUTH_FAILED' });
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

    it.each([
        ['digest-mismatch', 'REFRESH_REPLAY', 'MOBILE_REFRESH_REVOKED_REPLAY', 'MOBILE_REFRESH_INVALID'],
        ['account-ineligible', 'ACCOUNT_NOT_ELIGIBLE', 'MOBILE_REFRESH_REVOKED_ACCOUNT_INELIGIBLE', 'MOBILE_REFRESH_INVALID'],
        ['authorization-changed', 'AUTHORIZATION_CHANGED', 'MOBILE_REFRESH_REVOKED_AUTHORIZATION_CHANGED', 'MOBILE_AUTHORIZATION_CHANGED'],
        ['cas-loss', 'REFRESH_CAS_LOSS', 'MOBILE_REFRESH_REVOKED_CAS_LOSS', 'MOBILE_REFRESH_INVALID'],
    ] as const)(
        'atomically revokes device and push state with an exact non-PII audit for %s',
        async (scenario, reason, eventCode, errorCode) => {
            const { committed, refreshToken, service } = refreshRevocationHarness(scenario);

            await expect(service.refresh(refreshToken, {
                ipAddress: '127.0.0.1',
                userAgent: 'sensitive-user-agent',
                requestId: 'refresh-request-id',
            })).rejects.toMatchObject({ code: errorCode });

            expect(committed.device).toMatchObject({
                isActive: false,
                revokedAt: NOW,
                revokeReason: reason,
                refreshTokenHash: null,
                previousRefreshTokenHash: null,
                refreshExpiresAt: null,
            });
            expect(committed.push.revokedAt).toEqual(NOW);
            expect(committed.audits).toEqual([{
                action: 'UPDATE',
                entityType: 'MobileDevice',
                entityId: DEVICE_ID,
                description: eventCode,
                eventCode,
                category: 'USER_SESSION',
                metadata: { reason },
                companyId: COMPANY_ID,
                requestId: 'refresh-request-id',
                outcome: 'REVOKED',
            }]);
            expect(JSON.stringify(committed.audits)).not.toContain(refreshToken);
            expect(JSON.stringify(committed.audits)).not.toContain('sensitive-user-agent');
            expect(JSON.stringify(committed.audits)).not.toContain('crew@example.com');
        },
    );

    it.each([
        'digest-mismatch',
        'account-ineligible',
        'authorization-changed',
        'cas-loss',
    ] as const)('rolls back every refresh security revocation when its required audit fails for %s', async (scenario) => {
        const { committed, refreshToken, service } = refreshRevocationHarness(scenario, true);

        await expect(service.refresh(refreshToken, {
            ipAddress: '127.0.0.1',
            userAgent: 'test',
            requestId: 'refresh-request-id',
        })).rejects.toThrow('audit unavailable');

        expect(committed.device).toMatchObject({
            isActive: true,
            revokedAt: null,
        });
        expect(committed.device).not.toHaveProperty('revokeReason');
        expect(committed.device.refreshTokenHash).not.toBeNull();
        expect(committed.push.revokedAt).toBeNull();
        expect(committed.audits).toEqual([]);
    });

    it('revokes device and push state when concurrent refresh CAS loses after a valid read', async () => {
        const current = user();
        const mutable = { ...deviceFor(current), refreshTokenHash: '', isActive: true };
        let readers = 0;
        let releaseReads!: () => void;
        const bothRead = new Promise<void>((resolve) => { releaseReads = resolve; });
        const findFirst = vi.fn(async () => {
            if (readers < 2) {
                readers += 1;
                const snapshot = { ...mutable };
                if (readers === 2) releaseReads();
                await bothRead;
                return snapshot;
            }
            return mutable.isActive ? { ...mutable } : null;
        });
        let casCalls = 0;
        const updateMany = vi.fn(async ({ data }: any) => {
            if (data.refreshTokenHash) {
                casCalls += 1;
                if (casCalls === 1) {
                    Object.assign(mutable, data);
                    return { count: 1 };
                }
                return { count: 0 };
            }
            if (data.revokeReason) Object.assign(mutable, data);
            return { count: 1 };
        });
        const tx = {
            mobileDevice: { findFirst, updateMany },
            mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
        };
        const db = { mobileDevice: { findFirst }, user: tx.user, $transaction: (callback: (value: any) => unknown) => callback(tx) };
        const service = buildService(db);
        const refresh = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: SESSION_ID, authzVersion: buildUserAuthorizationVersion(current), refreshGeneration: 1,
        }, Math.floor(NOW.getTime() / 1_000));
        mutable.refreshTokenHash = crypto.createHash('sha256').update(refresh).digest('hex');

        const results = await Promise.allSettled([
            service.refresh(refresh, { ipAddress: '127.0.0.1', userAgent: 'first' }),
            service.refresh(refresh, { ipAddress: '127.0.0.1', userAgent: 'second' }),
        ]);
        const winner = results.find((result): result is PromiseFulfilledResult<any> => result.status === 'fulfilled');
        expect(winner).toBeDefined();
        expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
        expect(mutable).toMatchObject({ isActive: false, revokeReason: 'REFRESH_CAS_LOSS' });
        expect(tx.mobilePushToken.updateMany).toHaveBeenCalled();
        await expect(service.authenticate(winner!.value.accessToken))
            .rejects.toMatchObject({ code: 'MOBILE_DEVICE_NOT_AUTHORIZED' });
    });

    it('enforces the mobile access kill switch for login, refresh, and protected access', async () => {
        const disabled = user();
        disabled.company.features = { mobileAccessDisabled: true };
        const upsert = vi.fn();
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(disabled) },
            mobileDevice: { findFirst: vi.fn().mockResolvedValue(deviceFor(disabled)), upsert },
            mobilePushToken: { updateMany: vi.fn() },
            activityLog: { create: vi.fn() },
            $transaction: (callback: (value: any) => unknown) => callback(db),
        };
        const service = buildService(db);
        const nowSeconds = Math.floor(NOW.getTime() / 1_000);
        const access = service.tokenService.issueAccessToken({
            companyId: COMPANY_ID, userId: USER_ID, email: disabled.email, role: disabled.role,
            deviceId: DEVICE_ID, deviceSessionId: SESSION_ID, authzVersion: buildUserAuthorizationVersion(disabled),
        }, nowSeconds);
        await expect(service.authenticate(access)).rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCESS_DISABLED' });

        const refresh = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: SESSION_ID, authzVersion: buildUserAuthorizationVersion(disabled), refreshGeneration: 1,
        }, nowSeconds);
        (db.mobileDevice.findFirst as any).mockResolvedValue({
            ...deviceFor(disabled),
            refreshTokenHash: crypto.createHash('sha256').update(refresh).digest('hex'),
        });
        await expect(service.refresh(refresh, { ipAddress: '127.0.0.1', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCESS_DISABLED' });
        expect(upsert).not.toHaveBeenCalled();
    });

    it('blocks credential-valid login before creating a device when mobile access is disabled', async () => {
        const disabled = user();
        disabled.company.features = { mobileAccessDisabled: true };
        const upsert = vi.fn();
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(disabled) },
            mobileDevice: { upsert },
            activityLog: { create: vi.fn() },
            $transaction: (callback: (value: any) => unknown) => callback(db),
        };
        const service = buildService(db);
        const workspaceToken = service.tokenService.issueWorkspaceToken(COMPANY_ID, true, Math.floor(NOW.getTime() / 1_000));
        const challenge = await service.issueChallenge({
            workspaceToken,
            identifier: disabled.email,
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Disabled iPhone',
            platform: 'IOS',
        });

        await expect(service.login({
            challengeToken: challenge.challengeToken,
            identifier: disabled.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_ACCESS_DISABLED' });
        expect(upsert).not.toHaveBeenCalled();
    });

    it('does not let a late logout from an old session revoke the same device after re-enrollment', async () => {
        const reEnrolledSessionId = '00000000-0000-4000-8000-000000000099';
        const committed = {
            ...deviceFor(),
            sessionId: reEnrolledSessionId,
            refreshTokenHash: 'new-session-refresh-hash',
        };
        const updateMany = vi.fn(async ({ where, data }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
        }) => {
            if (
                where.id !== committed.id
                || where.userId !== committed.userId
                || where.isActive !== committed.isActive
                || where.revokedAt !== committed.revokedAt
                || (where.sessionId !== undefined && where.sessionId !== committed.sessionId)
            ) {
                return { count: 0 };
            }
            Object.assign(committed, data);
            return { count: 1 };
        });
        const pushUpdate = vi.fn();
        const audit = vi.fn();
        const tx = {
            mobileDevice: { updateMany },
            mobilePushToken: { updateMany: pushUpdate },
            activityLog: { create: audit },
        };
        const service = buildService({ $transaction: (callback: (value: typeof tx) => unknown) => callback(tx) });

        await expect(service.revokeDevice(
            authContext(),
            DEVICE_ID,
            { ipAddress: '127.0.0.1', userAgent: 'old-session' },
            'LOGOUT',
        )).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });

        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ sessionId: SESSION_ID }),
        }));
        expect(committed).toMatchObject({
            sessionId: reEnrolledSessionId,
            isActive: true,
            revokedAt: null,
            refreshTokenHash: 'new-session-refresh-hash',
        });
        expect(pushUpdate).not.toHaveBeenCalled();
        expect(audit).not.toHaveBeenCalled();
    });

    it('preserves explicit revocation of another owned device without binding it to the caller session', async () => {
        const otherDeviceId = '00000000-0000-4000-8000-000000000010';
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const tx = {
            mobileDevice: { updateMany },
            mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
        };
        const service = buildService({ $transaction: (callback: (value: typeof tx) => unknown) => callback(tx) });

        await expect(service.revokeDevice(
            authContext(),
            otherDeviceId,
            { ipAddress: '127.0.0.1', userAgent: 'test' },
        )).resolves.toEqual({ revoked: true });

        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: otherDeviceId,
                userId: USER_ID,
                isActive: true,
                revokedAt: null,
            },
        }));
    });

    it('never transfers a push token owned by another device or principal', async () => {
        const current = user();
        const tx = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: {
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, platform: 'IOS' }),
            },
            mobilePushToken: {
                findFirst: vi.fn().mockResolvedValue({ id: 'foreign-token', deviceId: '00000000-0000-4000-8000-000000000099', userId: '00000000-0000-4000-8000-000000000098' }),
                update: vi.fn(), create: vi.fn(),
            },
            activityLog: { create: vi.fn() },
        };
        const service = buildService({ $transaction: (callback: (value: any) => unknown) => callback(tx) });
        const auth = authContext(current);
        await expect(service.registerPushToken(auth, {
            deviceId: DEVICE_ID, platform: 'APNS', token: 'ab'.repeat(32), registeredAt: NOW.toISOString(),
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
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: {
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, platform: 'IOS' }),
            },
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
        const auth = authContext(current);
        const token = 'cd'.repeat(32);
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
        expect(tx.mobileDevice.updateMany).toHaveBeenCalledWith({
            where: {
                id: DEVICE_ID,
                userId: USER_ID,
                sessionId: SESSION_ID,
                isActive: true,
                revokedAt: null,
            },
            data: { lastSeenAt: NOW },
        });
        expect(tx.mobileDevice.updateMany.mock.invocationCallOrder[0])
            .toBeLessThan(tx.mobilePushToken.findFirst.mock.invocationCallOrder[0]);
    });

    it('cannot create an active token when device revocation wins the row-lock race', async () => {
        const current = user();
        const tx = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: {
                updateMany: vi.fn().mockResolvedValue({ count: 0 }),
                findFirst: vi.fn(),
            },
            mobilePushToken: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
            activityLog: { create: vi.fn() },
        };
        const service = buildService({ $transaction: (callback: (value: any) => unknown) => callback(tx) });

        await expect(service.registerPushToken(authContext(current), {
            deviceId: DEVICE_ID,
            platform: 'APNS',
            token: 'de'.repeat(32),
            registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });
        expect(tx.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.findFirst).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.update).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
    });

    it('blocks push registration server-side when the current company kill switch is enabled', async () => {
        const current = user();
        current.company.features = { mobilePushRegistrationDisabled: true };
        const tx = {
            user: { findFirst: vi.fn().mockResolvedValue(current) },
            mobileDevice: {
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, platform: 'IOS' }),
            },
            mobilePushToken: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
            activityLog: { create: vi.fn() },
        };
        const service = buildService({ $transaction: (callback: (value: any) => unknown) => callback(tx) });

        await expect(service.registerPushToken(authContext(current), {
            deviceId: DEVICE_ID, platform: 'APNS', token: 'ef'.repeat(32), registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'MOBILE_PUSH_DISABLED' });
        expect(tx.mobilePushToken.update).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
    });

    it('rejects a stolen bearer attempting to replace the enrolled device public key', async () => {
        const current = user();
        const updateMany = vi.fn();
        const audit = vi.fn();
        const tx = {
            mobileDevice: {
                findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, publicKey: 'enrolled-device-key' }),
                updateMany,
            },
            activityLog: { create: audit },
        };
        const service = buildService({ $transaction: (callback: (value: any) => unknown) => callback(tx) });

        await expect(service.registerCurrentDevice(authContext(current), {
            deviceId: DEVICE_ID,
            deviceName: 'Attacker-controlled metadata',
            publicKey: 'attacker-device-key',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 409,
            code: 'MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT',
        });

        expect(updateMany).not.toHaveBeenCalled();
        expect(audit).not.toHaveBeenCalled();
    });

    it('allows the enrolled public key as a no-op while updating device metadata', async () => {
        const current = user();
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const audit = vi.fn().mockResolvedValue({});
        const tx = {
            mobileDevice: {
                findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, publicKey: 'enrolled-device-key' }),
                updateMany,
            },
            activityLog: { create: audit },
        };
        const service = buildService({ $transaction: (callback: (value: any) => unknown) => callback(tx) });

        await expect(service.registerCurrentDevice(authContext(current), {
            deviceId: DEVICE_ID,
            deviceName: 'Engine Room iPhone',
            osVersion: '26.0',
            appVersion: '1.0.0',
            publicKey: 'enrolled-device-key',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).resolves.toEqual({
            deviceId: DEVICE_ID,
            status: 'ACTIVE',
        });

        expect(updateMany).toHaveBeenCalledWith({
            where: {
                id: DEVICE_ID,
                userId: USER_ID,
                sessionId: SESSION_ID,
                isActive: true,
                revokedAt: null,
            },
            data: {
                deviceName: 'Engine Room iPhone',
                osVersion: '26.0',
                appVersion: '1.0.0',
                lastSeenAt: NOW,
            },
        });
        expect(audit).toHaveBeenCalledOnce();
    });

    it('rolls device registration back when the required audit write fails', async () => {
        const current = user();
        const committed = { deviceName: 'Before' };
        const db = {
            $transaction: async (callback: (tx: any) => Promise<unknown>) => {
                const draft = { ...committed };
                const tx = {
                    mobileDevice: {
                        findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, publicKey: null }),
                        updateMany: vi.fn(async ({ data }: any) => {
                            Object.assign(draft, data);
                            return { count: 1 };
                        }),
                    },
                    activityLog: { create: vi.fn().mockRejectedValue(new Error('audit unavailable')) },
                };
                const result = await callback(tx);
                Object.assign(committed, draft);
                return result;
            },
        };
        const service = buildService(db);

        await expect(service.registerCurrentDevice(authContext(current), {
            deviceId: DEVICE_ID,
            deviceName: 'After',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toThrow('audit unavailable');
        expect(committed.deviceName).toBe('Before');
    });
});
