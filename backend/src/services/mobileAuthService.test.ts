import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { MobilePushPlatform } from '@neryth/shared/mobile';
import { createMobileAuthService, MobileApiError, type MobileAuthContext, type MobileChallengeStore } from './mobileAuthService';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const OTHER_DEVICE_ID = '00000000-0000-4000-8000-000000000008';
const SUBSCRIPTION_ID = '00000000-0000-4000-8000-000000000006';
const ENROLLMENT_ID = '00000000-0000-4000-8000-000000000007';
const DEVICE_PUBLIC_KEY_A = 'device-public-key-a';
const DEVICE_PUBLIC_KEY_B = 'device-public-key-b';
const SECRET = 'mobile-auth-test-secret-that-is-long-enough-for-safe-contracts';
const NOW = new Date('2026-08-12T10:00:00.000Z');
const MANAGEMENT_PASSWORD_HASH = bcrypt.hashSync('management-password', 4);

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
        company: {
            id: COMPANY_ID,
            isActive: true, status: 'active', suspendedAt: null,
            subscriptionStartDate: null, subscriptionEndDate: null, trialEndsAt: null,
            supportEmail: 'support@neryth.com', supportUrl: 'https://app.neryth.com/support', features: {},
            updatedAt: new Date('2026-08-01T00:00:00.000Z'),
            subscription: {
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: 'ACTIVE', source: 'ADMIN', trialStartedAt: null, trialEndsAt: null,
                readOnlyEndsAt: null, currentPeriodEnd: null, canceledAt: null, endedAt: null,
                version: 1, updatedAt: new Date('2026-08-01T00:00:00.000Z'),
            },
            selfServiceEnrollment: null,
        },
    };
}

function accountGraph(passwordHash: string, state: 'ACTIVE' | 'TRIAL' | 'READ_ONLY_GRACE' | 'EMAIL_UNVERIFIED' | 'PENDING_ADMIN_APPROVAL' | 'TRIAL_ENDED' | 'SUSPENDED' | 'USER_INACTIVE') {
    const candidate = user(passwordHash);
    let company: Record<string, unknown> = candidate.company;
    const trialStartedAt = new Date(state === 'TRIAL' ? '2026-08-01T00:00:00.000Z' : '2026-07-11T00:00:00.000Z');
    const trialEndsAt = new Date(state === 'TRIAL' ? '2026-08-31T00:00:00.000Z' : '2026-08-10T00:00:00.000Z');
    const approvedEnrollment = {
        id: ENROLLMENT_ID, companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID,
        status: 'APPROVED', ownerUserId: USER_ID, verifiedAt: trialStartedAt,
        reviewRequestedAt: trialStartedAt, reviewedAt: trialStartedAt,
        reviewedByAdminId: 'admin-1', approvedTrialDays: 30,
        updatedAt: new Date('2026-08-01T00:00:00.000Z'),
        ownerUser: {
            id: USER_ID, companyId: COMPANY_ID, securityVersion: 1,
            updatedAt: new Date('2026-08-01T00:00:00.000Z'),
        },
    };
    if (state === 'TRIAL' || state === 'READ_ONLY_GRACE' || state === 'TRIAL_ENDED') {
        company = {
            ...company,
            status: 'trial', subscriptionStartDate: trialStartedAt,
            subscriptionEndDate: trialEndsAt, trialEndsAt,
            subscription: {
                id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'TRIALING', source: 'SELF_SERVICE', trialStartedAt, trialEndsAt,
                readOnlyEndsAt: state === 'READ_ONLY_GRACE' ? new Date('2026-08-20T00:00:00.000Z') : null,
                currentPeriodEnd: trialEndsAt, canceledAt: null, endedAt: null,
                version: 1, updatedAt: new Date('2026-08-01T00:00:00.000Z'),
            },
            selfServiceEnrollment: approvedEnrollment,
        };
    }
    if (state === 'EMAIL_UNVERIFIED' || state === 'PENDING_ADMIN_APPROVAL') {
        const verified = state === 'PENDING_ADMIN_APPROVAL' ? new Date('2026-08-01T00:00:00.000Z') : null;
        candidate.status = 'PENDING';
        candidate.isActive = false;
        candidate.emailVerified = state === 'PENDING_ADMIN_APPROVAL';
        company = {
            ...company,
            isActive: false, status: 'pending', subscriptionStartDate: null,
            subscriptionEndDate: null, trialEndsAt: null,
            subscription: {
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: state === 'EMAIL_UNVERIFIED' ? 'PENDING_EMAIL_VERIFICATION' : 'PENDING_ADMIN_APPROVAL',
                source: 'SELF_SERVICE', trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null,
                currentPeriodEnd: null, canceledAt: null, endedAt: null,
                version: 1, updatedAt: new Date('2026-08-01T00:00:00.000Z'),
            },
            selfServiceEnrollment: {
                id: ENROLLMENT_ID, subscriptionId: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: state === 'EMAIL_UNVERIFIED' ? 'PENDING_EMAIL_VERIFICATION' : 'PENDING_ADMIN_APPROVAL',
                ownerUserId: USER_ID, verifiedAt: verified, reviewRequestedAt: verified,
                reviewedAt: null, reviewedByAdminId: null, approvedTrialDays: null,
                updatedAt: new Date('2026-08-01T00:00:00.000Z'),
                ownerUser: {
                    id: USER_ID, companyId: COMPANY_ID, securityVersion: 1,
                    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
                },
            },
        };
    }
    if (state === 'SUSPENDED') {
        company = {
            ...company,
            subscription: { ...(company.subscription as Record<string, unknown>), status: 'SUSPENDED' },
        };
    }
    if (state === 'USER_INACTIVE') candidate.isActive = false;
    return { ...candidate, company };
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

function authorityQuery(lockId: string, principalSource: () => unknown | Promise<unknown> = () => null) {
    return vi.fn(async (query: unknown) => {
        const candidate = query as { strings?: string[]; values?: unknown[] };
        const sql = candidate.strings?.join(' ') ?? '';
        const principal = await principalSource();
        if (sql.includes('snapshot_clock AS MATERIALIZED')) {
            return [{ databaseNow: NOW, principal }];
        }
        if (sql.includes('FROM "mobile_devices"')) {
            return [{ id: candidate.values?.[2] }];
        }
        if (sql.includes('SELECT enrollment."id"')) {
            const enrollmentId = (
                principal as { company?: { selfServiceEnrollment?: { id?: unknown } | null } } | null
            )?.company?.selfServiceEnrollment?.id;
            return [{ id: typeof enrollmentId === 'string' ? enrollmentId : lockId }];
        }
        return [{ id: lockId }];
    });
}

type LoginPrincipal = Omit<ReturnType<typeof accountGraph>, 'invitedById' | 'mobileDeletionRequestedAt'> & {
    invitedById: string | null;
    mobileDeletionRequestedAt: Date | null;
};

type LoginHarnessOptions = {
    minimumPublicLatencyMs?: number;
    monotonicNowMs?: () => number;
    delay?: (milliseconds: number) => Promise<void>;
    existingDevice?: { id: string; publicKey: string | null; isActive?: boolean; revokedAt?: Date | null; refreshExpiresAt?: Date | null; authzFingerprint?: string | null } | null;
    /** Live web sessions and other live mobile installations the device limit counts. */
    liveWebSessions?: number;
    otherLiveMobileDevices?: number;
};

function loginHarness(
    principal: LoginPrincipal,
    transactionPrincipal: LoginPrincipal = principal,
    lock = { locked: false },
    options: LoginHarnessOptions = {},
) {
    const enrollment = principal.company.selfServiceEnrollment as { id?: string } | null;
    const authoritativeLockId = enrollment?.id ?? SUBSCRIPTION_ID;
    let authoritativeTransactionPrincipal = transactionPrincipal;
    const mobileDevice = {
        findUnique: vi.fn().mockResolvedValue(options.existingDevice ?? null),
        upsert: vi.fn().mockResolvedValue({ id: DEVICE_ID }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        count: vi.fn().mockResolvedValue(options.otherLiveMobileDevices ?? 0),
    };
    const tx = {
        user: { findFirst: vi.fn().mockResolvedValue(transactionPrincipal) },
        mobileDevice,
        deviceSession: { count: vi.fn().mockResolvedValue(options.liveWebSessions ?? 0) },
        mobileDeletionRequest: { findFirst: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000090' }) },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
        $queryRaw: authorityQuery(authoritativeLockId, () => authoritativeTransactionPrincipal),
    };
    const transaction = vi.fn(async (work: (value: typeof tx) => Promise<unknown>) => work(tx));
    const db = {
        user: { findFirst: vi.fn().mockResolvedValue(principal) },
        $queryRaw: authorityQuery(authoritativeLockId, () => principal),
        $transaction: transaction,
    };
    const recordLoginAttempt = vi.fn().mockResolvedValue(undefined);
    const checkAccountLock = vi.fn().mockResolvedValue(lock);
    const service = createMobileAuthService({
        workspaceDiscoveryDb: { company: { findFirst: vi.fn().mockResolvedValue({
            id: COMPANY_ID, isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null,
        }) } },
        tenantDb: () => db as never,
        tokenSecret: SECRET,
        challengeStore: challengeStore(),
        now: () => NOW,
        minimumPublicLatencyMs: options.minimumPublicLatencyMs ?? 0,
        monotonicNowMs: options.monotonicNowMs,
        delay: options.delay,
        checkAccountLock,
        recordLoginAttempt,
    });
    return {
        service,
        db,
        tx,
        transaction,
        mobileDevice,
        recordLoginAttempt,
        checkAccountLock,
        setTransactionPrincipal(value: LoginPrincipal) {
            authoritativeTransactionPrincipal = value;
            tx.user.findFirst.mockResolvedValue(value);
        },
    };
}

async function issueLoginChallenge(
    service: ReturnType<typeof createMobileAuthService>,
    principal: { email: string },
    publicKey?: string,
) {
    const workspace = await service.discoverWorkspace('fleet.example');
    return service.issueChallenge({
        workspaceToken: workspace.workspaceToken,
        identifier: principal.email,
        installationId: '00000000-0000-4000-8000-000000000010',
        deviceName: 'Bridge iPad',
        platform: 'IOS',
        publicKey,
    });
}

describe('mobile auth service hostile boundaries', () => {
    function authenticatedContext(
        principal: ReturnType<typeof user> | ReturnType<typeof accountGraph> = user(MANAGEMENT_PASSWORD_HASH),
    ): MobileAuthContext {
        const authzFingerprint = buildUserAuthorizationVersion(principal);
        const sessionId = '00000000-0000-4000-8000-000000000005';
        return {
            claims: {
                type: 'mobile_access',
                clientType: 'MOBILE',
                companyId: COMPANY_ID,
                userId: USER_ID,
                email: principal.email,
                role: principal.role,
                deviceId: DEVICE_ID,
                deviceSessionId: sessionId,
                authzVersion: authzFingerprint,
                authzWireVersion: 1,
                iat: Math.floor(NOW.getTime() / 1_000) - 60,
                exp: Math.floor(NOW.getTime() / 1_000) + 900,
            },
            accessToken: 'access',
            authzFingerprint,
            contractVersion: 2,
            accountAccessRevision: 'b'.repeat(64),
            accountAccess: {
                state: 'ACTIVE', mode: 'FULL',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
            device: { id: DEVICE_ID, sessionId, userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
            user: { id: USER_ID, companyId: COMPANY_ID, email: principal.email, name: principal.name, role: principal.role, rank: principal.rank },
        };
    }

    function managementService(overrides: Record<string, unknown> = {}) {
        const userDelegate = { findFirst: vi.fn().mockResolvedValue(user(MANAGEMENT_PASSWORD_HASH)) };
        const tx = {
            user: userDelegate,
            mobileDevice: {
                findFirst: vi.fn().mockResolvedValue({ id: DEVICE_ID, publicKey: null, platform: 'IOS' }),
                findMany: vi.fn().mockResolvedValue([]),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            mobilePushToken: {
                findFirst: vi.fn().mockResolvedValue(null),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                create: vi.fn().mockResolvedValue({}),
                update: vi.fn().mockResolvedValue({}),
            },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            $queryRaw: vi.fn(),
            ...overrides,
        };
        tx.$queryRaw = authorityQuery(SUBSCRIPTION_ID, () => (
            tx.user as typeof userDelegate
        ).findFirst());
        const transaction = vi.fn(async (work: (value: typeof tx) => Promise<unknown>) => work(tx));
        const db = { ...tx, $transaction: transaction };
        const tenantDb = vi.fn(() => db as never);
        return {
            tx,
            transaction,
            tenantDb,
            service: createMobileAuthService({
                workspaceDiscoveryDb: { company: { findFirst: vi.fn() } },
                tenantDb,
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
            $queryRaw: authorityQuery(SUBSCRIPTION_ID, () => user(passwordHash)),
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
                user: { findFirst: vi.fn().mockResolvedValue(user(passwordHash)) },
                mobileDevice: {
                    upsert: vi.fn().mockResolvedValue({ id: DEVICE_ID }),
                    findUnique: vi.fn().mockResolvedValue(null),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                    count: vi.fn().mockResolvedValue(0),
                },
                deviceSession: { count: vi.fn().mockResolvedValue(0) },
                mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
                activityLog: { create: vi.fn().mockResolvedValue({}) },
                $queryRaw: authorityQuery(SUBSCRIPTION_ID, () => user(passwordHash)),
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
            accountAccess: { state: 'ACTIVE', mode: 'FULL' },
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

    it.each([
        'EMAIL_UNVERIFIED', 'PENDING_ADMIN_APPROVAL',
        'TRIAL_ENDED', 'SUSPENDED', 'USER_INACTIVE',
    ] as const)('discloses %s only after correct proof in contract v2 and creates no session', async (state) => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const restricted = accountGraph(passwordHash, state);
        const transaction = vi.fn();
        const mobileDevice = { upsert: vi.fn(), updateMany: vi.fn() };
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(restricted) },
            mobileDevice,
            $queryRaw: authorityQuery(SUBSCRIPTION_ID, () => restricted),
            $transaction: transaction,
        };
        const recordLoginAttempt = vi.fn().mockResolvedValue(undefined);
        const service = createMobileAuthService({
            workspaceDiscoveryDb: { company: { findFirst: vi.fn().mockResolvedValue({
                id: COMPANY_ID, isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null,
            }) } },
            tenantDb: () => db as never,
            tokenSecret: SECRET,
            challengeStore: challengeStore(),
            now: () => NOW,
            minimumPublicLatencyMs: 0,
            checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
            recordLoginAttempt,
        });
        const issueAccessToken = vi.spyOn(service.tokenService, 'issueAccessToken');
        const issueRefreshToken = vi.spyOn(service.tokenService, 'issueRefreshToken');
        const issuePrivacyStatusToken = vi.spyOn(service.tokenService, 'issuePrivacyStatusToken');
        const workspace = await service.discoverWorkspace('fleet.example');
        const challenge = await service.issueChallenge({
            workspaceToken: workspace.workspaceToken,
            identifier: restricted.email,
            installationId: '00000000-0000-4000-8000-000000000010',
            deviceName: 'Bridge iPad', platform: 'IOS',
        });

        await expect(service.login({
            challengeToken: challenge.challengeToken,
            identifier: restricted.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).resolves.toStrictEqual({
            outcome: 'RESTRICTED',
            accountAccess: expect.objectContaining({ state }),
            accountAccessRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(transaction).not.toHaveBeenCalled();
        expect(mobileDevice.upsert).not.toHaveBeenCalled();
        expect(issueAccessToken).not.toHaveBeenCalled();
        expect(issueRefreshToken).not.toHaveBeenCalled();
        expect(issuePrivacyStatusToken).not.toHaveBeenCalled();
        expect(recordLoginAttempt).toHaveBeenCalledWith(expect.any(String), '127.0.0.1', true, COMPANY_ID, 'test');
    });

    it.each(['READ_ONLY_GRACE', 'SUSPENDED'] as const)('keeps a proven %s account generic for legacy contract clients', async (state) => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const restricted = accountGraph(passwordHash, state);
        const db = {
            user: { findFirst: vi.fn().mockResolvedValue(restricted) },
            $queryRaw: authorityQuery(SUBSCRIPTION_ID, () => restricted),
            $transaction: vi.fn(),
        };
        const service = createMobileAuthService({
            workspaceDiscoveryDb: { company: { findFirst: vi.fn().mockResolvedValue({
                id: COMPANY_ID, isActive: false, status: 'suspended', subscriptionEndDate: null, trialEndsAt: null,
            }) } }, tenantDb: () => db as never, tokenSecret: SECRET, challengeStore: challengeStore(), now: () => NOW,
            minimumPublicLatencyMs: 0, checkAccountLock: vi.fn().mockResolvedValue({ locked: false }), recordLoginAttempt: vi.fn(),
        });
        const workspace = await service.discoverWorkspace('fleet.example');
        const challenge = await service.issueChallenge({
            workspaceToken: workspace.workspaceToken, identifier: restricted.email,
            installationId: '00000000-0000-4000-8000-000000000010', deviceName: 'iPad', platform: 'IOS',
        });
        await expect(service.login({
            challengeToken: challenge.challengeToken, identifier: restricted.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 1)).rejects.toMatchObject({
            statusCode: 401, code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication',
        });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it.each(['ACTIVE', 'TRIAL'] as const)('creates a v2 session only for proven %s full access', async (state) => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, state);
        const harness = loginHarness(principal);
        const challenge = await issueLoginChallenge(harness.service, principal);

        const result = await harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2);

        expect(result).toMatchObject({
            outcome: 'SESSION', accountAccess: { state, mode: 'FULL' },
            accountAccessRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
            accessToken: expect.any(String), refreshToken: expect.any(String), deviceId: DEVICE_ID,
        });
        expect(harness.transaction).toHaveBeenCalledOnce();
        expect(harness.mobileDevice.upsert).toHaveBeenCalledOnce();
        expect(harness.checkAccountLock).toHaveBeenCalledWith(expect.any(String), COMPANY_ID, '127.0.0.1');
        if (!('accessToken' in result)) throw new Error('expected contract-v2 access token');
        expect(harness.service.tokenService.verifyAccessToken(
            result.accessToken,
            Math.floor(NOW.getTime() / 1_000),
        ).authzVersion).toMatch(/^v2:[a-f0-9]{64}$/);
        expect(harness.mobileDevice.upsert).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({
                authzFingerprint: expect.stringMatching(/^v2:[a-f0-9]{64}$/),
            }),
            update: expect.objectContaining({
                authzFingerprint: expect.stringMatching(/^v2:[a-f0-9]{64}$/),
            }),
        }));
        if (state === 'ACTIVE') {
            const lockQuery = harness.tx.$queryRaw.mock.calls
                .map(([query]) => query as { strings?: string[]; values?: unknown[] })
                .find((query) => (query.strings?.join(' ') ?? '').includes('FOR UPDATE'));
            if (!lockQuery) throw new Error('expected an authority lock query');
            const lockSql = lockQuery.strings?.join(' ') ?? '';
            expect(lockSql).toMatch(/FROM "subscriptions" AS subscription[\s\S]*JOIN "companies" AS company[\s\S]*JOIN "users" AS principal_user/);
            expect(lockSql).toContain('FOR UPDATE OF subscription, company, principal_user');
            expect(lockQuery.values).toStrictEqual([SUBSCRIPTION_ID, COMPANY_ID, USER_ID]);
        }
    });

    it('preserves the enrolled key across repeated same-installation logins', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'ACTIVE');
        const harness = loginHarness(principal, principal, { locked: false }, {
            existingDevice: { id: DEVICE_ID, publicKey: DEVICE_PUBLIC_KEY_A },
        });

        for (let attempt = 0; attempt < 2; attempt += 1) {
            const challenge = await issueLoginChallenge(harness.service, principal, DEVICE_PUBLIC_KEY_A);
            await expect(harness.service.login({
                challengeToken: challenge.challengeToken, identifier: principal.email,
                password: 'correct-horse-battery-staple',
                integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
            }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).resolves.toMatchObject({ outcome: 'SESSION' });
        }

        expect(harness.mobileDevice.findUnique).toHaveBeenCalledTimes(2);
        expect(harness.mobileDevice.findUnique).toHaveBeenNthCalledWith(1, {
            where: {
                companyId_userId_installationId: {
                    companyId: COMPANY_ID, userId: USER_ID,
                    installationId: '00000000-0000-4000-8000-000000000010',
                },
            },
            select: { id: true, publicKey: true, isActive: true, revokedAt: true, refreshExpiresAt: true, authzFingerprint: true },
        });
        for (const [call] of harness.mobileDevice.upsert.mock.calls) {
            expect(call.update).not.toHaveProperty('publicKey');
        }
    });

    describe('two-device limit shared with web sessions', () => {
        /**
         * `otherDeviceFingerprint` gives one other installation that fingerprint, built from the current one;
         * `existingDeviceFingerprint` stamps `options.existingDevice` the same way.
         */
        const loginWith = async (
            options: LoginHarnessOptions,
            otherDeviceFingerprint?: (current: string) => string,
            existingDeviceFingerprint?: (current: string) => string,
        ) => {
            const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
            const principal = accountGraph(passwordHash, 'ACTIVE');
            const harness = loginHarness(principal, principal, { locked: false }, options);
            if (existingDeviceFingerprint && options.existingDevice) {
                harness.mobileDevice.findUnique.mockResolvedValue({
                    ...options.existingDevice,
                    authzFingerprint: existingDeviceFingerprint(buildUserAuthorizationVersion(principal)),
                });
            }
            if (otherDeviceFingerprint) {
                const stored = otherDeviceFingerprint(buildUserAuthorizationVersion(principal));
                harness.mobileDevice.count.mockImplementation(async ({ where }: { where: { authzFingerprint: string } }) => (
                    where.authzFingerprint === stored ? 1 : 0
                ));
            }
            const issueRefreshToken = vi.spyOn(harness.service.tokenService, 'issueRefreshToken');
            const challenge = await issueLoginChallenge(harness.service, principal);
            const result = harness.service.login({
                challengeToken: challenge.challengeToken, identifier: principal.email,
                password: 'correct-horse-battery-staple',
                integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
            }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2);
            return { harness, issueRefreshToken, principal, result };
        };

        it('refuses a new installation when one web session and one other installation are live', async () => {
            const { harness, issueRefreshToken, principal, result } = await loginWith({ liveWebSessions: 1, otherLiveMobileDevices: 1 });

            await expect(result).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_DEVICE_LIMIT_REACHED' });
            expect(harness.tx.deviceSession.count).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    userId: USER_ID, companyId: COMPANY_ID, isActive: true,
                    refreshToken: { is: { revokedAt: null, expiresAt: { gt: NOW } } },
                }),
            });
            expect(harness.mobileDevice.count).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    companyId: COMPANY_ID, userId: USER_ID, isActive: true, revokedAt: null,
                    authzFingerprint: expect.stringMatching(/^v2:[a-f0-9]{64}$/),
                    installationId: { not: '00000000-0000-4000-8000-000000000010' },
                }),
            });
            // The limit counts against the same fingerprint this login would store on the device.
            expect(harness.mobileDevice.count.mock.calls[0][0].where.authzFingerprint).toBe(buildUserAuthorizationVersion(principal));
            expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
            expect(issueRefreshToken).not.toHaveBeenCalled();
            // The password was right: the refusal must not count toward the account lock.
            expect(harness.recordLoginAttempt).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), false, expect.anything(), expect.anything());
        });

        it('does not count another installation whose fingerprint is stale', async () => {
            // Mobile refresh revokes it, so it can never sign in again and must not hold a slot.
            const { harness, result } = await loginWith({ liveWebSessions: 1 }, () => `v2:${'0'.repeat(64)}`);

            await expect(result).resolves.toMatchObject({ outcome: 'SESSION' });
            expect(harness.mobileDevice.upsert).toHaveBeenCalledOnce();
        });

        it('counts another installation whose fingerprint is current', async () => {
            const { harness, result } = await loginWith({ liveWebSessions: 1 }, (current) => current);

            await expect(result).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_DEVICE_LIMIT_REACHED' });
            expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
        });

        it('admits a new installation when only one other device is live', async () => {
            const { harness, result } = await loginWith({ liveWebSessions: 1 });

            await expect(result).resolves.toMatchObject({ outcome: 'SESSION' });
            expect(harness.mobileDevice.upsert).toHaveBeenCalledOnce();
        });

        it('lets an installation that is still signed in sign in again at the limit', async () => {
            const { harness, result } = await loginWith({
                existingDevice: {
                    id: DEVICE_ID, publicKey: null, isActive: true, revokedAt: null,
                    refreshExpiresAt: new Date(NOW.getTime() + 86_400_000),
                },
                liveWebSessions: 2,
                otherLiveMobileDevices: 1,
            }, undefined, (current) => current);

            await expect(result).resolves.toMatchObject({ outcome: 'SESSION' });
            expect(harness.mobileDevice.upsert).toHaveBeenCalledOnce();
        });

        it('counts an installation with a stale fingerprint signing in again as a new device', async () => {
            // Its row still looks active, but it can never refresh; skipping the check would let
            // a password change plus re-sign-ins exceed the limit.
            const { harness, result } = await loginWith({
                existingDevice: {
                    id: DEVICE_ID, publicKey: null, isActive: true, revokedAt: null,
                    refreshExpiresAt: new Date(NOW.getTime() + 86_400_000),
                },
                liveWebSessions: 2,
            }, undefined, () => `v2:${'0'.repeat(64)}`);

            await expect(result).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_DEVICE_LIMIT_REACHED' });
            expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
        });

        it('counts a signed-out installation signing in again as a new device', async () => {
            const { harness, result } = await loginWith({
                existingDevice: {
                    id: DEVICE_ID, publicKey: null, isActive: false, revokedAt: NOW,
                    refreshExpiresAt: new Date(NOW.getTime() + 86_400_000),
                },
                liveWebSessions: 2,
            });

            await expect(result).rejects.toMatchObject({ statusCode: 409, code: 'MOBILE_DEVICE_LIMIT_REACHED' });
            expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
        });
    });

    it('rejects a different key for an existing installation before session mutation or token issuance', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'ACTIVE');
        const existingDevice = { id: DEVICE_ID, publicKey: DEVICE_PUBLIC_KEY_A };
        const harness = loginHarness(principal, principal, { locked: false }, { existingDevice });
        const issueAccessToken = vi.spyOn(harness.service.tokenService, 'issueAccessToken');
        const issueRefreshToken = vi.spyOn(harness.service.tokenService, 'issueRefreshToken');
        const challenge = await issueLoginChallenge(harness.service, principal, DEVICE_PUBLIC_KEY_B);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject({
            statusCode: 409,
            code: 'MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT',
            message: 'Device signing key changes require re-enrollment',
        });

        expect(harness.mobileDevice.findUnique).toHaveBeenCalledOnce();
        expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
        expect(harness.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(harness.tx.activityLog.create).not.toHaveBeenCalled();
        expect(issueAccessToken).not.toHaveBeenCalled();
        expect(issueRefreshToken).not.toHaveBeenCalled();
        expect(existingDevice).toStrictEqual({ id: DEVICE_ID, publicKey: DEVICE_PUBLIC_KEY_A });

        const lockCallOrder = harness.tx.$queryRaw.mock.invocationCallOrder.find((order, index) => {
            const query = harness.tx.$queryRaw.mock.calls[index]?.[0] as { strings?: string[] } | undefined;
            return (query?.strings?.join(' ') ?? '').includes('FOR UPDATE');
        });
        const deviceReadOrder = harness.mobileDevice.findUnique.mock.invocationCallOrder[0];
        expect(lockCallOrder).toBeDefined();
        expect(deviceReadOrder).toBeGreaterThan(lockCallOrder ?? Number.POSITIVE_INFINITY);
    });

    it('does not clear an enrolled key when the login challenge omits a key', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'ACTIVE');
        const harness = loginHarness(principal, principal, { locked: false }, {
            existingDevice: { id: DEVICE_ID, publicKey: DEVICE_PUBLIC_KEY_A },
        });
        const challenge = await issueLoginChallenge(harness.service, principal);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).resolves.toMatchObject({ outcome: 'SESSION' });

        expect(harness.mobileDevice.upsert).toHaveBeenCalledOnce();
        const [upsertArgs] = harness.mobileDevice.upsert.mock.calls[0] ?? [];
        if (!upsertArgs) throw new Error('expected mobile device upsert arguments');
        expect(upsertArgs.update).not.toHaveProperty('publicKey');
        expect(upsertArgs.create).toHaveProperty('publicKey', null);
    });

    it('binds a submitted key exactly once when an existing installation has no key', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'ACTIVE');
        const harness = loginHarness(principal, principal, { locked: false }, {
            existingDevice: { id: DEVICE_ID, publicKey: null },
        });
        const challenge = await issueLoginChallenge(harness.service, principal, DEVICE_PUBLIC_KEY_A);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).resolves.toMatchObject({ outcome: 'SESSION' });

        const [upsertArgs] = harness.mobileDevice.upsert.mock.calls[0] ?? [];
        if (!upsertArgs) throw new Error('expected mobile device upsert arguments');
        expect(upsertArgs.update).toHaveProperty('publicKey', DEVICE_PUBLIC_KEY_A);
    });

    it('accepts a submitted key when creating a new installation record', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'ACTIVE');
        const harness = loginHarness(principal);
        const challenge = await issueLoginChallenge(harness.service, principal, DEVICE_PUBLIC_KEY_A);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).resolves.toMatchObject({ outcome: 'SESSION' });

        const [upsertArgs] = harness.mobileDevice.upsert.mock.calls[0] ?? [];
        if (!upsertArgs) throw new Error('expected mobile device upsert arguments');
        expect(upsertArgs.create).toHaveProperty('publicKey', DEVICE_PUBLIC_KEY_A);
    });

    it('creates a contract-v2 read-only session with lifecycle-bound access and refresh claims', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'READ_ONLY_GRACE');
        const harness = loginHarness(principal);
        const challenge = await issueLoginChallenge(harness.service, principal);

        const result = await harness.service.login({
            challengeToken: challenge.challengeToken,
            identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2);

        expect(result).toMatchObject({
            outcome: 'SESSION',
            accountAccess: { state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' },
            accountAccessRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
            accessToken: expect.any(String), refreshToken: expect.any(String), deviceId: DEVICE_ID,
        });
        if (!('accessToken' in result)
            || !('refreshToken' in result)
            || !('accountAccessRevision' in result)) throw new Error('expected contract-v2 session tokens');
        const access = harness.service.tokenService.verifyAccessToken(result.accessToken, Math.floor(NOW.getTime() / 1_000));
        const refresh = harness.service.tokenService.verifyRefreshToken(result.refreshToken, Math.floor(NOW.getTime() / 1_000));
        expect(access).toMatchObject({
            contractVersion: 2,
            accountAccess: 'READ_ONLY',
            accountAccessRevision: result.accountAccessRevision,
        });
        expect(refresh).toMatchObject({
            contractVersion: 2,
            accountAccess: 'READ_ONLY',
            accountAccessRevision: result.accountAccessRevision,
        });
        expect(harness.transaction).toHaveBeenCalledOnce();
        expect(harness.mobileDevice.upsert).toHaveBeenCalledOnce();
    });

    it('returns v2 privacy-only before classification and never issues a session token', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = { ...accountGraph(passwordHash, 'ACTIVE'), mobileDeletionRequestedAt: NOW };
        const transactionPrincipal = { ...principal };
        const harness = loginHarness(principal, transactionPrincipal);
        const challenge = await issueLoginChallenge(harness.service, principal);

        const result = await harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2);

        expect(result).toStrictEqual({
            outcome: 'PRIVACY_ONLY', privacyStatusToken: expect.any(String),
            tokenType: 'Bearer', expiresInSeconds: 900, access: 'PRIVACY_STATUS_ONLY',
        });
        expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
    });

    it('locks and rereads the authoritative self-service graph before observing a serialized lifecycle change', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const initial = accountGraph(passwordHash, 'TRIAL');
        const raced = {
            ...initial,
            company: {
                ...initial.company,
                subscription: {
                    ...(initial.company.subscription as Record<string, unknown>),
                    status: 'SUSPENDED',
                },
            },
        };
        const harness = loginHarness(initial, initial);
        const transactionQuery = harness.tx.$queryRaw.getMockImplementation()!;
        harness.tx.$queryRaw.mockImplementation(async (query: unknown) => {
            const result = await transactionQuery(query);
            const sql = (query as { strings?: string[] }).strings?.join(' ') ?? '';
            if (sql.includes('FOR UPDATE')) harness.setTransactionPrincipal(raced);
            return result;
        });
        const issueAccessToken = vi.spyOn(harness.service.tokenService, 'issueAccessToken');
        const issueRefreshToken = vi.spyOn(harness.service.tokenService, 'issueRefreshToken');
        const challenge = await issueLoginChallenge(harness.service, initial);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: initial.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).resolves.toMatchObject({
            outcome: 'RESTRICTED', accountAccess: { state: 'SUSPENDED', mode: 'BLOCKED' },
            accountAccessRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(3);
        const lockQuery = harness.tx.$queryRaw.mock.calls
            .map(([query]) => query as { strings?: string[]; values?: unknown[] })
            .find((query) => (query.strings?.join(' ') ?? '').includes('FOR UPDATE'));
        if (!lockQuery) throw new Error('expected an authority lock query');
        const lockSql = lockQuery.strings?.join(' ') ?? '';
        expect(lockSql).toMatch(/FROM "self_service_enrollments" AS enrollment[\s\S]*JOIN "subscriptions" AS subscription[\s\S]*JOIN "companies" AS company[\s\S]*JOIN "users" AS owner_user/);
        expect(lockSql).toContain('FOR UPDATE OF enrollment, subscription, company, owner_user');
        expect(lockQuery.values).toStrictEqual([
            ENROLLMENT_ID, COMPANY_ID, SUBSCRIPTION_ID, USER_ID, USER_ID,
        ]);
        expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
        expect(harness.tx.activityLog.create).not.toHaveBeenCalled();
        expect(issueAccessToken).not.toHaveBeenCalled();
        expect(issueRefreshToken).not.toHaveBeenCalled();
    });

    it('aborts without session side effects when the authoritative graph cannot be locked', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'ACTIVE');
        const harness = loginHarness(principal);
        const transactionQuery = harness.tx.$queryRaw.getMockImplementation()!;
        harness.tx.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = (query as { strings?: string[] }).strings?.join(' ') ?? '';
            return sql.includes('FOR UPDATE') ? [] : transactionQuery(query);
        });
        const issueAccessToken = vi.spyOn(harness.service.tokenService, 'issueAccessToken');
        const issueRefreshToken = vi.spyOn(harness.service.tokenService, 'issueRefreshToken');
        const challenge = await issueLoginChallenge(harness.service, principal);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject({
            statusCode: 401, code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication',
        });
        expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
        expect(harness.tx.activityLog.create).not.toHaveBeenCalled();
        expect(issueAccessToken).not.toHaveBeenCalled();
        expect(issueRefreshToken).not.toHaveBeenCalled();
    });

    it('fails generically under the principal lock when the password hash races', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const initial = accountGraph(passwordHash, 'ACTIVE');
        const raced = accountGraph(await bcrypt.hash('new-password', 4), 'ACTIVE');
        const harness = loginHarness(initial, raced);
        const issueAccessToken = vi.spyOn(harness.service.tokenService, 'issueAccessToken');
        const issueRefreshToken = vi.spyOn(harness.service.tokenService, 'issueRefreshToken');
        const challenge = await issueLoginChallenge(harness.service, initial);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: initial.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject({
            statusCode: 401, code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication',
        });
        expect(harness.mobileDevice.upsert).not.toHaveBeenCalled();
        expect(harness.tx.activityLog.create).not.toHaveBeenCalled();
        expect(issueAccessToken).not.toHaveBeenCalled();
        expect(issueRefreshToken).not.toHaveBeenCalled();
    });

    it('allows an invited active principal to inherit an approved self-service company lifecycle', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const ownerGraph = accountGraph(passwordHash, 'TRIAL');
        const invited = {
            ...ownerGraph,
            id: '00000000-0000-4000-8000-000000000099',
            email: 'invited@example.com',
            username: 'invited',
            invitedById: USER_ID,
        };
        const harness = loginHarness(invited, invited);
        const challenge = await issueLoginChallenge(harness.service, invited);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: invited.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).resolves.toMatchObject({
            outcome: 'SESSION', accountAccess: { state: 'TRIAL', mode: 'FULL' },
        });
        const lockQuery = harness.tx.$queryRaw.mock.calls
            .map(([query]) => query as { strings?: string[]; values?: unknown[] })
            .find((query) => (query.strings?.join(' ') ?? '').includes('FOR UPDATE'));
        if (!lockQuery) throw new Error('expected an authority lock query');
        const lockSql = lockQuery.strings?.join(' ') ?? '';
        expect(lockSql).toMatch(/JOIN "users" AS owner_user[\s\S]*JOIN "users" AS principal_user/);
        expect(lockSql).toContain('FOR UPDATE OF enrollment, subscription, company, owner_user, principal_user');
        expect(lockQuery.values).toStrictEqual([
            ENROLLMENT_ID, COMPANY_ID, SUBSCRIPTION_ID, USER_ID, invited.id,
        ]);
    });

    it.each([
        'unknown-user',
        'wrong-password',
        'locked',
        'invalid-integrity',
        'restricted',
        'success',
    ] as const)('enforces the same deterministic minimum public latency for %s', async (scenario) => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, scenario === 'restricted' ? 'SUSPENDED' : 'ACTIVE');
        let monotonicMs = 1_000;
        const delay = vi.fn(async (milliseconds: number) => { monotonicMs += milliseconds; });
        const harness = loginHarness(
            principal,
            principal,
            { locked: scenario === 'locked' },
            { minimumPublicLatencyMs: 137, monotonicNowMs: () => monotonicMs, delay },
        );
        if (scenario === 'unknown-user') harness.db.user.findFirst.mockResolvedValue(null);
        const challenge = await issueLoginChallenge(harness.service, principal);
        delay.mockClear();
        const loginStartedAt = monotonicMs;
        const result = harness.service.login({
            challengeToken: challenge.challengeToken,
            identifier: principal.email,
            password: scenario === 'wrong-password' ? 'wrong-password' : 'correct-horse-battery-staple',
            integritySignals: scenario === 'invalid-integrity'
                ? { provider: 'UNAVAILABLE', verdict: '', generatedAt: NOW.toISOString() }
                : { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2);

        if (scenario === 'success') {
            await expect(result).resolves.toMatchObject({ outcome: 'SESSION' });
        } else if (scenario === 'restricted') {
            await expect(result).resolves.toMatchObject({ outcome: 'RESTRICTED' });
        } else {
            await expect(result).rejects.toMatchObject({
                statusCode: 401, code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication',
            });
        }
        expect(delay).toHaveBeenCalledOnce();
        expect(delay).toHaveBeenCalledWith(137);
        expect(monotonicMs - loginStartedAt).toBe(137);
    });

    it('keeps unknown, mismatched, locked-known, and wrong-password failures indistinguishable with bcrypt work', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'SUSPENDED');
        const compare = vi.spyOn(bcrypt, 'compare');
        const expectedError = {
            statusCode: 401, code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication',
        };
        const integritySignals = { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() };

        const wrongPassword = loginHarness(principal);
        const wrongPasswordChallenge = await issueLoginChallenge(wrongPassword.service, principal);
        await expect(wrongPassword.service.login({
            challengeToken: wrongPasswordChallenge.challengeToken, identifier: principal.email,
            password: 'wrong-password', integritySignals,
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject(expectedError);
        expect(compare).toHaveBeenLastCalledWith('wrong-password', passwordHash);
        expect(wrongPassword.transaction).not.toHaveBeenCalled();

        const mismatched = loginHarness(principal);
        const mismatchChallenge = await issueLoginChallenge(mismatched.service, principal);
        await expect(mismatched.service.login({
            challengeToken: mismatchChallenge.challengeToken, identifier: 'other@example.com',
            password: 'correct-horse-battery-staple', integritySignals,
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject(expectedError);
        expect(compare.mock.calls.at(-1)?.[1]).not.toBe(passwordHash);
        expect(mismatched.transaction).not.toHaveBeenCalled();

        const locked = loginHarness(principal, principal, { locked: true });
        const lockedChallenge = await issueLoginChallenge(locked.service, principal);
        await expect(locked.service.login({
            challengeToken: lockedChallenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple', integritySignals,
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject(expectedError);
        expect(compare.mock.calls.at(-1)?.[1]).not.toBe(passwordHash);
        expect(locked.db.user.findFirst).toHaveBeenCalledOnce();
        expect(locked.transaction).not.toHaveBeenCalled();

        const unknownDb = { user: { findFirst: vi.fn().mockResolvedValue(null) }, $transaction: vi.fn() };
        const unknown = createMobileAuthService({
            workspaceDiscoveryDb: { company: { findFirst: vi.fn().mockResolvedValue({
                id: COMPANY_ID, isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null,
            }) } }, tenantDb: () => unknownDb as never, tokenSecret: SECRET, challengeStore: challengeStore(), now: () => NOW,
            minimumPublicLatencyMs: 0, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(),
        });
        const unknownChallenge = await issueLoginChallenge(unknown, { email: 'unknown@example.com' });
        await expect(unknown.login({
            challengeToken: unknownChallenge.challengeToken, identifier: 'unknown@example.com',
            password: 'correct-horse-battery-staple', integritySignals,
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject(expectedError);
        expect(compare.mock.calls.at(-1)?.[1]).not.toBe(passwordHash);
        expect(unknownDb.$transaction).not.toHaveBeenCalled();
    });

    it('does not evaluate account lifecycle before password and integrity proof', async () => {
        const passwordHash = await bcrypt.hash('correct-horse-battery-staple', 4);
        const principal = accountGraph(passwordHash, 'ACTIVE');
        const lifecycleRead = vi.fn(() => { throw new Error('classifier must not run'); });
        Object.defineProperty(principal.company, 'subscription', { configurable: true, get: lifecycleRead });
        const harness = loginHarness(principal);
        const challenge = await issueLoginChallenge(harness.service, principal);

        await expect(harness.service.login({
            challengeToken: challenge.challengeToken, identifier: principal.email,
            password: 'wrong-password',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toMatchObject({
            statusCode: 401, code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication',
        });
        expect(lifecycleRead).not.toHaveBeenCalled();
        expect(harness.transaction).not.toHaveBeenCalled();

        const provenChallenge = await issueLoginChallenge(harness.service, principal);
        await expect(harness.service.login({
            challengeToken: provenChallenge.challengeToken, identifier: principal.email,
            password: 'correct-horse-battery-staple',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: NOW.toISOString() },
        }, { ipAddress: '127.0.0.1', userAgent: 'test' }, 2)).rejects.toThrow('classifier must not run');
        expect(lifecycleRead).toHaveBeenCalledOnce();
        expect(harness.transaction).not.toHaveBeenCalled();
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
        if (!('privacyStatusToken' in result) || typeof result.privacyStatusToken !== 'string') throw new Error('expected a privacy-status credential');
        expect(() => service.tokenService.verifyAccessToken(result.privacyStatusToken, Math.floor(NOW.getTime() / 1_000))).toThrow();
        expect(() => service.tokenService.verifyRefreshToken(result.privacyStatusToken, Math.floor(NOW.getTime() / 1_000))).toThrow();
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
                $queryRaw: authorityQuery(SUBSCRIPTION_ID, () => user(passwordHash)),
            }),
        };
        const service = createMobileAuthService({
            workspaceDiscoveryDb: { company: { findFirst: vi.fn() } }, tenantDb: () => tenantDb as never, tokenSecret: SECRET, challengeStore: challengeStore(), now: () => NOW,
            minimumPublicLatencyMs: 0, checkAccountLock: vi.fn(), recordLoginAttempt: vi.fn(),
        });
        const token = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID,
            deviceSessionId: activeDevice.sessionId, authzVersion: `v2:${'a'.repeat(64)}`, refreshGeneration: 1,
        }, Math.floor(NOW.getTime() / 1_000));

        await expect(service.refresh(token, { ipAddress: '127.0.0.1', userAgent: 'test' }, 1)).rejects.toBeInstanceOf(MobileApiError);
        expect(revoked).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: DEVICE_ID, userId: USER_ID, revokedAt: null }),
            data: expect.objectContaining({ isActive: false, revokeReason: 'REFRESH_REPLAY' }),
        }));
    });

    it('rejects a verified refresh contract mismatch before tenant I/O and preserves the token for its bound contract', async () => {
        const principal = user(await bcrypt.hash('password', 4));
        const { service, tx, transaction, tenantDb } = managementService({
            user: { findFirst: vi.fn().mockResolvedValue(principal) },
        });
        const sessionId = '00000000-0000-4000-8000-000000000005';
        const authzFingerprint = buildUserAuthorizationVersion(principal);
        const refreshToken = service.tokenService.issueRefreshToken({
            companyId: COMPANY_ID,
            userId: USER_ID,
            deviceId: DEVICE_ID,
            deviceSessionId: sessionId,
            authzVersion: authzFingerprint,
            refreshGeneration: 1,
            contractVersion: 2,
            accountAccess: 'FULL',
            accountAccessRevision: 'b'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));
        const verifyRefreshToken = vi.spyOn(service.tokenService, 'verifyRefreshToken');
        const issueRefreshToken = vi.spyOn(service.tokenService, 'issueRefreshToken');
        const issueAccessToken = vi.spyOn(service.tokenService, 'issueAccessToken');
        tx.mobileDevice.findFirst.mockResolvedValue({
            id: DEVICE_ID,
            userId: USER_ID,
            companyId: COMPANY_ID,
            sessionId,
            platform: 'IOS',
            isActive: true,
            revokedAt: null,
            refreshTokenHash: crypto.createHash('sha256').update(refreshToken).digest('hex'),
            refreshGeneration: 1,
            authzFingerprint,
        });

        await expect(service.refresh(
            refreshToken,
            { ipAddress: '127.0.0.1', userAgent: 'test' },
            1,
        )).rejects.toMatchObject({
            statusCode: 426,
            code: 'MOBILE_CONTRACT_UNSUPPORTED',
        });
        expect(verifyRefreshToken).toHaveBeenCalledOnce();
        expect(tenantDb).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
        expect(tx.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
        expect(issueRefreshToken).not.toHaveBeenCalled();
        expect(issueAccessToken).not.toHaveBeenCalled();

        await expect(service.refresh(
            refreshToken,
            { ipAddress: '127.0.0.1', userAgent: 'test' },
            2,
        )).resolves.toMatchObject({
            accessToken: expect.any(String),
            refreshToken: expect.any(String),
            accountAccess: { mode: 'FULL' },
            accountAccessRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(verifyRefreshToken).toHaveBeenCalledTimes(2);
        expect(tenantDb).toHaveBeenCalledOnce();
        expect(transaction).toHaveBeenCalledOnce();
        expect(tx.mobileDevice.updateMany).toHaveBeenCalledOnce();
        expect(tx.activityLog.create).toHaveBeenCalledOnce();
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

    it('keeps active, pending, suspended, and unknown workspace/challenge responses opaque and shape-identical', async () => {
        const passwordHash = await bcrypt.hash('password', 4);
        const principals = [
            accountGraph(passwordHash, 'ACTIVE'),
            accountGraph(passwordHash, 'PENDING_ADMIN_APPROVAL'),
            accountGraph(passwordHash, 'SUSPENDED'),
            null,
        ];
        const workspaceResponses: Array<Record<string, unknown>> = [];
        const challengeResponses: Array<Record<string, unknown>> = [];

        for (const [index, principal] of principals.entries()) {
            const tenantFind = vi.fn().mockResolvedValue(principal);
            const service = createMobileAuthService({
                workspaceDiscoveryDb: { company: { findFirst: vi.fn().mockResolvedValue(principal ? {
                    id: COMPANY_ID, isActive: principal.isActive, status: String(principal.company.status),
                    subscriptionEndDate: null, trialEndsAt: null,
                } : null) } },
                tenantDb: () => ({ user: { findFirst: tenantFind } } as never),
                tokenSecret: `${SECRET}-${index}`,
                challengeStore: challengeStore(),
                now: () => NOW,
                minimumPublicLatencyMs: 0,
                checkAccountLock: vi.fn(),
                recordLoginAttempt: vi.fn(),
            });
            const workspace = await service.discoverWorkspace('fleet.example');
            const challenge = await service.issueChallenge({
                workspaceToken: workspace.workspaceToken,
                identifier: principal?.email ?? 'unknown@example.com',
                installationId: '00000000-0000-4000-8000-000000000010',
                deviceName: 'Bridge iPad', platform: 'IOS',
            });
            workspaceResponses.push(workspace);
            challengeResponses.push(challenge);
            if (principal) {
                expect(tenantFind).toHaveBeenCalledWith(expect.objectContaining({ select: { id: true } }));
            } else {
                expect(tenantFind).not.toHaveBeenCalled();
            }
        }

        expect(workspaceResponses.map((value) => Object.keys(value))).toStrictEqual([
            ['workspaceToken', 'expiresInSeconds', 'next'],
            ['workspaceToken', 'expiresInSeconds', 'next'],
            ['workspaceToken', 'expiresInSeconds', 'next'],
            ['workspaceToken', 'expiresInSeconds', 'next'],
        ]);
        expect(new Set(workspaceResponses.map((value) => String(value.workspaceToken).length)).size).toBe(1);
        expect(challengeResponses.map((value) => Object.keys(value))).toStrictEqual([
            ['challenge', 'challengeToken', 'expiresInSeconds', 'integrityVerification'],
            ['challenge', 'challengeToken', 'expiresInSeconds', 'integrityVerification'],
            ['challenge', 'challengeToken', 'expiresInSeconds', 'integrityVerification'],
            ['challenge', 'challengeToken', 'expiresInSeconds', 'integrityVerification'],
        ]);
        expect(new Set(challengeResponses.map((value) => String(value.challengeToken).length)).size).toBe(1);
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
            authzVersion: `v2:${'b'.repeat(64)}`,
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
            authzVersion: `v2:${'a'.repeat(64)}`,
        }, Math.floor(NOW.getTime() / 1_000));
        await expect(ineligible.authenticate(validButIneligible)).rejects.toMatchObject({ code: 'MOBILE_AUTH_FAILED' });
    });

    it('accepts contract-v2 read-only access from live authority while legacy remains full-only', async () => {
            const passwordHash = await bcrypt.hash('password', 4);
            const principal = accountGraph(passwordHash, 'READ_ONLY_GRACE');
            const { service, tx } = managementService({ user: { findFirst: vi.fn().mockResolvedValue(principal) } });
            const authzFingerprint = buildUserAuthorizationVersion(principal);
            tx.mobileDevice.findFirst.mockResolvedValue({
                id: DEVICE_ID,
                sessionId: '00000000-0000-4000-8000-000000000005',
                userId: USER_ID,
                companyId: COMPANY_ID,
                platform: 'IOS',
                authzFingerprint,
            });
            const legacy = service.tokenService.issueAccessToken({
                companyId: COMPANY_ID, userId: USER_ID, email: principal.email, role: principal.role,
                deviceId: DEVICE_ID, deviceSessionId: '00000000-0000-4000-8000-000000000005',
                authzVersion: authzFingerprint,
            }, Math.floor(NOW.getTime() / 1_000));
            const revision = 'c'.repeat(64);
            const v2 = service.tokenService.issueAccessToken({
                companyId: COMPANY_ID, userId: USER_ID, email: principal.email, role: principal.role,
                deviceId: DEVICE_ID, deviceSessionId: '00000000-0000-4000-8000-000000000005',
                authzVersion: authzFingerprint, contractVersion: 2, accountAccess: 'FULL', accountAccessRevision: revision,
            }, Math.floor(NOW.getTime() / 1_000));

            await expect(service.authenticate(legacy)).rejects.toMatchObject({
                statusCode: 401,
                code: 'MOBILE_AUTH_FAILED',
            });
            await expect(service.authenticate(v2)).resolves.toMatchObject({
                contractVersion: 2,
                accountAccess: { state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' },
                accountAccessRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
            });
    });

    it('rejects contract-v2 access when live authority is blocked', async () => {
        const passwordHash = await bcrypt.hash('password', 4);
        const principal = accountGraph(passwordHash, 'SUSPENDED');
        const service = managementService({ user: { findFirst: vi.fn().mockResolvedValue(principal) } }).service;
        const token = service.tokenService.issueAccessToken({
            companyId: COMPANY_ID, userId: USER_ID, email: principal.email, role: principal.role,
            deviceId: DEVICE_ID, deviceSessionId: '00000000-0000-4000-8000-000000000005',
            authzVersion: `v2:${'a'.repeat(64)}`, contractVersion: 2, accountAccess: 'READ_ONLY',
            accountAccessRevision: 'c'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));
        await expect(service.authenticate(token)).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });
    });

    it('allows only device recovery authentication through read-only and the mobile kill switch', async () => {
        const principal = accountGraph(MANAGEMENT_PASSWORD_HASH, 'READ_ONLY_GRACE');
        const disabledPrincipal = {
            ...principal,
            company: {
                ...principal.company,
                features: { mobileAccessDisabled: true },
            },
        };
        const { service, tx } = managementService({
            user: { findFirst: vi.fn().mockResolvedValue(disabledPrincipal) },
        });
        const authzFingerprint = buildUserAuthorizationVersion(disabledPrincipal);
        const sessionId = '00000000-0000-4000-8000-000000000005';
        tx.mobileDevice.findFirst.mockResolvedValue({
            id: DEVICE_ID,
            sessionId,
            userId: USER_ID,
            companyId: COMPANY_ID,
            platform: 'IOS',
            authzFingerprint,
        });
        const recoveryToken = service.tokenService.issueAccessToken({
            companyId: COMPANY_ID,
            userId: USER_ID,
            email: disabledPrincipal.email,
            role: disabledPrincipal.role,
            deviceId: DEVICE_ID,
            deviceSessionId: sessionId,
            authzVersion: authzFingerprint,
        }, Math.floor(NOW.getTime() / 1_000));

        await expect(service.authenticate(recoveryToken)).rejects.toMatchObject({
            statusCode: 401,
            code: 'MOBILE_AUTH_FAILED',
        });
        await expect(service.authenticateDeviceRecovery(recoveryToken)).resolves.toMatchObject({
            contractVersion: 1,
            accountAccess: { mode: 'READ_ONLY' },
            authzFingerprint,
        });
    });

    it.each([
        ['blocked account', (principal: ReturnType<typeof user>) => accountGraph(principal.passwordHash, 'SUSPENDED'), 'MOBILE_ACCOUNT_ACCESS_RESTRICTED'],
        ['inactive principal', (principal: ReturnType<typeof user>) => ({ ...principal, isActive: false }), 'MOBILE_ACCOUNT_ACCESS_RESTRICTED'],
        ['deleted principal', (principal: ReturnType<typeof user>) => ({ ...principal, deletedAt: NOW }), 'MOBILE_ACCOUNT_ACCESS_RESTRICTED'],
        ['stale authorization', (principal: ReturnType<typeof user>) => ({ ...principal, securityVersion: principal.securityVersion + 1 }), 'MOBILE_AUTHORIZATION_CHANGED'],
    ])('keeps recovery authentication closed for %s', async (_label, mutate, expectedCode) => {
        const tokenPrincipal = user(MANAGEMENT_PASSWORD_HASH);
        const livePrincipal = mutate(tokenPrincipal);
        const { service, tx } = managementService({
            user: { findFirst: vi.fn().mockResolvedValue(livePrincipal) },
        });
        const authzFingerprint = buildUserAuthorizationVersion(tokenPrincipal);
        const sessionId = '00000000-0000-4000-8000-000000000005';
        tx.mobileDevice.findFirst.mockResolvedValue({
            id: DEVICE_ID,
            sessionId,
            userId: USER_ID,
            companyId: COMPANY_ID,
            platform: 'IOS',
            authzFingerprint,
        });
        const token = service.tokenService.issueAccessToken({
            companyId: COMPANY_ID,
            userId: USER_ID,
            email: tokenPrincipal.email,
            role: tokenPrincipal.role,
            deviceId: DEVICE_ID,
            deviceSessionId: sessionId,
            authzVersion: authzFingerprint,
            contractVersion: 2,
            accountAccess: 'FULL',
            accountAccessRevision: 'c'.repeat(64),
        }, Math.floor(NOW.getTime() / 1_000));

        await expect(service.authenticateDeviceRecovery(token)).rejects.toMatchObject({
            code: expectedCode,
        });
    });

    it('rejects malformed, expired and expired-device recovery credentials', async () => {
        const principal = user(MANAGEMENT_PASSWORD_HASH);
        const { service, tx } = managementService();
        const authzFingerprint = buildUserAuthorizationVersion(principal);
        const sessionId = '00000000-0000-4000-8000-000000000005';
        const tokenInput = {
            companyId: COMPANY_ID,
            userId: USER_ID,
            email: principal.email,
            role: principal.role,
            deviceId: DEVICE_ID,
            deviceSessionId: sessionId,
            authzVersion: authzFingerprint,
            contractVersion: 2 as const,
            accountAccess: 'FULL' as const,
            accountAccessRevision: 'c'.repeat(64),
        };
        const expired = service.tokenService.issueAccessToken(
            tokenInput,
            Math.floor(NOW.getTime() / 1_000) - 901,
        );
        await expect(service.authenticateDeviceRecovery('not-a-token')).rejects.toMatchObject({
            code: 'MOBILE_TOKEN_INVALID',
        });
        await expect(service.authenticateDeviceRecovery(expired)).rejects.toMatchObject({
            code: 'MOBILE_TOKEN_INVALID',
        });

        const valid = service.tokenService.issueAccessToken(tokenInput, Math.floor(NOW.getTime() / 1_000));
        tx.mobileDevice.findFirst.mockResolvedValue(null);
        await expect(service.authenticateDeviceRecovery(valid)).rejects.toMatchObject({
            code: 'MOBILE_DEVICE_NOT_AUTHORIZED',
        });

        tx.mobileDevice.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: DEVICE_ID });
        await expect(service.authenticateDeviceRecovery(valid)).rejects.toMatchObject({
            statusCode: 401,
            code: 'MOBILE_DEVICE_REVOKED',
        });
        expect(tx.mobileDevice.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: DEVICE_ID, sessionId, revokedAt: { not: null } }),
        }));
    });

    it('lists only active devices for the live principal with exact current-first deterministic ordering', async () => {
        const { service, tx, tenantDb } = managementService();
        tx.mobileDevice.findFirst.mockResolvedValue({
            id: DEVICE_ID,
            deviceName: 'Bridge iPad',
            platform: 'IOS',
            osVersion: '18.0',
            appVersion: null,
            createdAt: new Date('2026-08-01T10:00:00.000Z'),
            lastSeenAt: new Date('2026-08-12T10:00:00.000Z'),
        });
        tx.mobileDevice.findMany.mockResolvedValue([
            {
                id: OTHER_DEVICE_ID,
                deviceName: 'Engine Android',
                platform: 'ANDROID',
                osVersion: null,
                appVersion: '2.0.0',
                createdAt: new Date('2026-08-02T10:00:00.000Z'),
                lastSeenAt: new Date('2026-08-12T11:00:00.000Z'),
                installationId: 'must-not-leak',
                publicKey: 'must-not-leak',
                refreshTokenHash: 'must-not-leak',
                riskLevel: 'must-not-leak',
            },
            {
                id: '00000000-0000-4000-8000-000000000009',
                deviceName: 'Spare iPad',
                platform: 'IOS',
                osVersion: null,
                appVersion: null,
                createdAt: new Date('2026-08-03T10:00:00.000Z'),
                lastSeenAt: null,
            },
        ]);

        await expect(service.listDevices(authenticatedContext())).resolves.toStrictEqual({
            devices: [
                {
                    deviceId: DEVICE_ID,
                    deviceName: 'Bridge iPad',
                    platform: 'IOS',
                    osVersion: '18.0',
                    appVersion: null,
                    registeredAt: '2026-08-01T10:00:00.000Z',
                    lastSeenAt: '2026-08-12T10:00:00.000Z',
                    isCurrent: true,
                    status: 'ACTIVE',
                },
                {
                    deviceId: OTHER_DEVICE_ID,
                    deviceName: 'Engine Android',
                    platform: 'ANDROID',
                    osVersion: null,
                    appVersion: '2.0.0',
                    registeredAt: '2026-08-02T10:00:00.000Z',
                    lastSeenAt: '2026-08-12T11:00:00.000Z',
                    isCurrent: false,
                    status: 'ACTIVE',
                },
                {
                    deviceId: '00000000-0000-4000-8000-000000000009',
                    deviceName: 'Spare iPad',
                    platform: 'IOS',
                    osVersion: null,
                    appVersion: null,
                    registeredAt: '2026-08-03T10:00:00.000Z',
                    lastSeenAt: null,
                    isCurrent: false,
                    status: 'ACTIVE',
                },
            ],
        });
        expect(tenantDb).toHaveBeenCalledWith(COMPANY_ID);
        expect(tx.mobileDevice.findMany).toHaveBeenCalledWith({
            where: {
                companyId: COMPANY_ID,
                userId: USER_ID,
                id: { not: DEVICE_ID },
                isActive: true,
                revokedAt: null,
                platform: { in: ['IOS', 'ANDROID'] },
            },
            orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
            select: {
                id: true,
                deviceName: true,
                platform: true,
                osVersion: true,
                appVersion: true,
                createdAt: true,
                lastSeenAt: true,
            },
            take: 49,
        });
    });

    it('fails device listing closed when live authority or the exact current device is gone', async () => {
        const passwordHash = bcrypt.hashSync('password', 4);
        const blocked = managementService({
            user: { findFirst: vi.fn().mockResolvedValue(accountGraph(passwordHash, 'SUSPENDED')) },
        });
        await expect(blocked.service.listDevices(authenticatedContext())).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });
        expect(blocked.tx.mobileDevice.findMany).not.toHaveBeenCalled();

        const lost = managementService();
        const baseQuery = authorityQuery(SUBSCRIPTION_ID, () => lost.tx.user.findFirst());
        lost.tx.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = (query as { strings?: string[] }).strings?.join(' ') ?? '';
            if (sql.includes('FROM "mobile_devices"')) return [];
            return baseQuery(query);
        });
        await expect(lost.service.listDevices(authenticatedContext())).rejects.toMatchObject({
            statusCode: 404,
            code: 'MOBILE_DEVICE_NOT_FOUND',
        });
        expect(lost.tx.mobileDevice.findMany).not.toHaveBeenCalled();
    });

    it('keeps list and revoke recovery available during read-only and mobile kill-switch states', async () => {
        const passwordHash = bcrypt.hashSync('password', 4);
        const readOnly = accountGraph(passwordHash, 'READ_ONLY_GRACE');
        const active = accountGraph(passwordHash, 'ACTIVE');
        const mobileDisabled = {
            ...active,
            company: { ...active.company, features: { mobileAccessDisabled: true } },
        };

        for (const principal of [readOnly, mobileDisabled]) {
            const harness = managementService({
                user: { findFirst: vi.fn().mockResolvedValue(principal) },
            });
            harness.tx.mobileDevice.findFirst.mockResolvedValue({
                id: DEVICE_ID,
                deviceName: 'Bridge iPad',
                platform: 'IOS',
                osVersion: null,
                appVersion: null,
                createdAt: new Date('2026-08-01T10:00:00.000Z'),
                lastSeenAt: NOW,
            });

            const auth = authenticatedContext(principal);
            await expect(harness.service.listDevices(auth)).resolves.toMatchObject({
                devices: [{ deviceId: DEVICE_ID, isCurrent: true, status: 'ACTIVE' }],
            });
            await expect(harness.service.revokeDevice(
                auth,
                OTHER_DEVICE_ID,
                { ipAddress: '127.0.0.1', userAgent: 'test' },
            )).resolves.toEqual({ revoked: true });
            expect(harness.tx.mobilePushToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    companyId: COMPANY_ID,
                    userId: USER_ID,
                    deviceId: OTHER_DEVICE_ID,
                }),
            }));
        }
    });

    it.each([
        ['role', (principal: ReturnType<typeof user>) => ({ ...principal, role: UserRole.MANAGER })],
        ['security version', (principal: ReturnType<typeof user>) => ({ ...principal, securityVersion: principal.securityVersion + 1 })],
    ])('rejects %s drift after the principal lock without device or audit effects', async (_label, drift) => {
        const stalePrincipal = user(MANAGEMENT_PASSWORD_HASH);
        const livePrincipal = drift(stalePrincipal);
        const harness = managementService({
            user: { findFirst: vi.fn().mockResolvedValue(livePrincipal) },
        });

        await expect(harness.service.revokeDevice(
            authenticatedContext(stalePrincipal),
            OTHER_DEVICE_ID,
            { ipAddress: '127.0.0.1', userAgent: 'test' },
        )).rejects.toMatchObject({
            statusCode: 401,
            code: 'MOBILE_AUTHORIZATION_CHANGED',
        });
        expect(harness.tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(harness.tx.mobilePushToken.updateMany).not.toHaveBeenCalled();
        expect(harness.tx.activityLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['bearer fingerprint', (auth: MobileAuthContext) => {
            auth.claims.authzVersion = `v2:${'f'.repeat(64)}`;
        }],
        ['bearer role', (auth: MobileAuthContext) => {
            auth.claims.role = UserRole.MANAGER;
        }],
        ['bearer principal', (auth: MobileAuthContext) => {
            auth.claims.userId = '00000000-0000-4000-8000-000000000099';
        }],
        ['bearer device session', (auth: MobileAuthContext) => {
            auth.claims.deviceSessionId = '00000000-0000-4000-8000-000000000099';
        }],
        ['expired bearer', (auth: MobileAuthContext) => {
            auth.claims.exp = Math.floor(NOW.getTime() / 1_000);
        }],
    ])('rejects a stale %s after the principal lock without listing data', async (_label, mutate) => {
        const harness = managementService();
        const auth = authenticatedContext();
        mutate(auth);

        await expect(harness.service.listDevices(auth)).rejects.toMatchObject({
            statusCode: 401,
        });
        expect(harness.tx.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(harness.tx.mobileDevice.findMany).not.toHaveBeenCalled();
        expect(harness.tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(harness.tx.mobilePushToken.updateMany).not.toHaveBeenCalled();
        expect(harness.tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('binds the current device lock to the exact session, fingerprint and unexpired refresh lease', async () => {
        const harness = managementService();
        const baseQuery = authorityQuery(SUBSCRIPTION_ID, () => harness.tx.user.findFirst());
        let deviceLockSql = '';
        harness.tx.$queryRaw.mockImplementation(async (query: unknown) => {
            const candidate = query as { strings?: string[] };
            const sql = candidate.strings?.join(' ') ?? '';
            if (sql.includes('FROM "mobile_devices"')) {
                deviceLockSql = sql;
                return [];
            }
            return baseQuery(query);
        });

        await expect(harness.service.revokeDevice(
            authenticatedContext(),
            OTHER_DEVICE_ID,
            { ipAddress: '127.0.0.1', userAgent: 'test' },
        )).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });
        expect(deviceLockSql).toContain('"sessionId" =');
        expect(deviceLockSql).toContain('"authzFingerprint" =');
        expect(deviceLockSql).toContain('"refreshExpiresAt" >');
        expect(harness.tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(harness.tx.mobilePushToken.updateMany).not.toHaveBeenCalled();
        expect(harness.tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('revokes current and other owned devices atomically but hides foreign devices as not found', async () => {
        const { service, tx } = managementService();
        const auth = authenticatedContext();
        await expect(service.revokeDevice(auth, DEVICE_ID, { ipAddress: '127.0.0.1', userAgent: 'test' }, 'LOGOUT')).resolves.toEqual({ revoked: true });
        expect(tx.mobilePushToken.updateMany).toHaveBeenCalled();
        await expect(service.revokeDevice(auth, OTHER_DEVICE_ID, { ipAddress: '127.0.0.1', userAgent: 'test' })).resolves.toEqual({ revoked: true });
        expect(tx.mobileDevice.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: OTHER_DEVICE_ID,
                companyId: COMPANY_ID,
                userId: USER_ID,
                isActive: true,
                revokedAt: null,
            }),
        }));

        const foreign = managementService();
        const baseQuery = authorityQuery(SUBSCRIPTION_ID, () => foreign.tx.user.findFirst());
        foreign.tx.$queryRaw.mockImplementation(async (query: unknown) => {
            const candidate = query as { strings?: string[]; values?: unknown[] };
            const sql = candidate.strings?.join(' ') ?? '';
            if (sql.includes('FROM "mobile_devices"') && candidate.values?.[2] === OTHER_DEVICE_ID) return [];
            return baseQuery(query);
        });
        await expect(foreign.service.revokeDevice(
            auth,
            OTHER_DEVICE_ID,
            { ipAddress: '127.0.0.1', userAgent: 'test' },
        )).rejects.toMatchObject({ statusCode: 404, code: 'MOBILE_DEVICE_NOT_FOUND' });
        expect(foreign.tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(foreign.tx.mobilePushToken.updateMany).not.toHaveBeenCalled();
        expect(foreign.tx.activityLog.create).not.toHaveBeenCalled();

        auth.user.name = 'Stale cached name';

        await expect(service.registerCurrentDevice(auth, {
            deviceId: DEVICE_ID, deviceName: 'Bridge iPad', osVersion: '18.0', appVersion: '1.0.0',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).resolves.toEqual({ deviceId: DEVICE_ID, status: 'ACTIVE' });
        expect(tx.mobileDevice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ deviceName: 'Bridge iPad', osVersion: '18.0' }),
        }));
        expect(tx.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                eventCode: 'MOBILE_DEVICE_REGISTERED',
                userNameSnapshot: 'Crew Member',
            }),
        });

        const registered = await service.registerPushToken(auth, {
            protocolVersion: 2, schemaVersion: 1,
            deviceId: DEVICE_ID, platform: MobilePushPlatform.APNS, token: 'a'.repeat(64), registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' });
        expect(registered).toEqual({ deviceId: DEVICE_ID, platform: 'APNS', status: 'REGISTERED' });
        expect(tx.mobilePushToken.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ companyId: COMPANY_ID, userId: USER_ID, deviceId: DEVICE_ID, tokenHash: expect.any(String) }),
        }));
        expect(tx.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                eventCode: 'MOBILE_PUSH_TOKEN_REGISTERED',
                userNameSnapshot: 'Crew Member',
            }),
        });

        // An 80-byte token (as iOS simulators issue) is accepted: APNs token length is not fixed.
        await expect(service.registerPushToken(auth, {
            protocolVersion: 2, schemaVersion: 1,
            deviceId: DEVICE_ID, platform: MobilePushPlatform.APNS, token: 'ab'.repeat(80), registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).resolves.toEqual({ deviceId: DEVICE_ID, platform: 'APNS', status: 'REGISTERED' });
    });

    it('denies an exact current-device replay when live account authority became read only', async () => {
        const passwordHash = bcrypt.hashSync('password', 4);
        const readOnlyPrincipal = accountGraph(passwordHash, 'READ_ONLY_GRACE');
        const userDelegate = { findFirst: vi.fn().mockResolvedValue(readOnlyPrincipal) };
        const { service, tx } = managementService({ user: userDelegate });
        const auth = authenticatedContext();

        await expect(service.registerCurrentDevice(auth, {
            deviceId: DEVICE_ID,
            deviceName: 'Bridge iPad',
            osVersion: '18.0',
            appVersion: '1.0.0',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_READ_ONLY',
        });

        expect(tx.$queryRaw).toHaveBeenCalled();
        expect(tx.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('denies an exact push-token replay when live account authority became read only', async () => {
        const passwordHash = bcrypt.hashSync('password', 4);
        const readOnlyPrincipal = accountGraph(passwordHash, 'READ_ONLY_GRACE');
        const userDelegate = { findFirst: vi.fn().mockResolvedValue(readOnlyPrincipal) };
        const { service, tx } = managementService({ user: userDelegate });
        tx.mobilePushToken.findFirst.mockResolvedValue({
            id: '00000000-0000-4000-8000-000000000099',
            deviceId: DEVICE_ID,
            userId: USER_ID,
        });
        const auth = authenticatedContext();

        await expect(service.registerPushToken(auth, {
            protocolVersion: 2,
            schemaVersion: 1,
            deviceId: DEVICE_ID,
            platform: MobilePushPlatform.APNS,
            token: 'a'.repeat(64),
            registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_READ_ONLY',
        });

        expect(tx.$queryRaw).toHaveBeenCalled();
        expect(tx.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.findFirst).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.update).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('denies device and push writes when live account authority became blocked', async () => {
        const passwordHash = bcrypt.hashSync('password', 4);
        const blockedPrincipal = accountGraph(passwordHash, 'SUSPENDED');
        const userDelegate = { findFirst: vi.fn().mockResolvedValue(blockedPrincipal) };
        const { service, tx } = managementService({ user: userDelegate });
        const auth = authenticatedContext();

        await expect(service.registerCurrentDevice(auth, {
            deviceId: DEVICE_ID,
            deviceName: 'Bridge iPad',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });
        await expect(service.registerPushToken(auth, {
            protocolVersion: 2,
            schemaVersion: 1,
            deviceId: DEVICE_ID,
            platform: MobilePushPlatform.APNS,
            token: 'a'.repeat(64),
            registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });

        expect(tx.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.findFirst).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.update).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('denies revocation before device or audit effects when live principal authority is revoked', async () => {
        const passwordHash = bcrypt.hashSync('password', 4);
        const blockedPrincipal = accountGraph(passwordHash, 'USER_INACTIVE');
        const { service, tx } = managementService({
            user: { findFirst: vi.fn().mockResolvedValue(blockedPrincipal) },
        });

        await expect(service.revokeDevice(
            authenticatedContext(),
            OTHER_DEVICE_ID,
            { ipAddress: '127.0.0.1', userAgent: 'test' },
        )).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });
        expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.updateMany).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('honors the live mobile-access kill switch before device and push writes', async () => {
        const passwordHash = bcrypt.hashSync('password', 4);
        const activePrincipal = accountGraph(passwordHash, 'ACTIVE');
        const disabledPrincipal = {
            ...activePrincipal,
            company: {
                ...activePrincipal.company,
                features: { mobileAccessDisabled: true },
            },
        };
        const userDelegate = { findFirst: vi.fn().mockResolvedValue(disabledPrincipal) };
        const { service, tx } = managementService({ user: userDelegate });
        const auth = authenticatedContext();

        await expect(service.registerCurrentDevice(auth, {
            deviceId: DEVICE_ID,
            deviceName: 'Bridge iPad',
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCESS_DISABLED',
        });
        await expect(service.registerPushToken(auth, {
            protocolVersion: 2,
            schemaVersion: 1,
            deviceId: DEVICE_ID,
            platform: MobilePushPlatform.APNS,
            token: 'a'.repeat(64),
            registeredAt: NOW.toISOString(),
        }, { ipAddress: '127.0.0.1', userAgent: 'test' })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCESS_DISABLED',
        });

        expect(tx.mobileDevice.findFirst).not.toHaveBeenCalled();
        expect(tx.mobileDevice.updateMany).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.findFirst).not.toHaveBeenCalled();
        expect(tx.mobilePushToken.create).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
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
        // APNs tokens are variable-length even hex: too short, odd length, non-hex and over-long are rejected.
        for (const token of ['ab'.repeat(31), 'a'.repeat(65), 'zz'.repeat(32), 'ab'.repeat(101)]) {
            await expect(service.registerPushToken(auth, { protocolVersion: 2, schemaVersion: 1, deviceId: DEVICE_ID, platform: MobilePushPlatform.APNS, token, registeredAt: NOW.toISOString() }, { ipAddress: 'x', userAgent: 'test' }))
                .rejects.toMatchObject({ code: 'MOBILE_PUSH_REGISTRATION_INVALID' });
        }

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
