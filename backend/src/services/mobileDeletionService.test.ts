import { Prisma, UserRole, type MobileDeletionRequest } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { describe, expect, it, vi } from 'vitest';
import { type MobileAccountAccess } from '@neryth/shared/mobile';
import { type MobileAuthContext } from './mobileAuthService';
import { createMobileDeletionService } from './mobileDeletionService';
import {
    type MobileAccountAuthority,
    type MobileAccountAuthorityPrincipal,
} from './mobileAccountAuthorityService';
import { createMobileTokenService } from './mobileTokenService';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const NOW = new Date('2026-08-05T02:00:00.000Z');
const CURRENT_PASSWORD = 'current-password';
const CURRENT_PASSWORD_HASH = bcrypt.hashSync(CURRENT_PASSWORD, 4);
const ACCOUNT_ACCESS_REVISION = 'b'.repeat(64);
const TOKEN_SERVICE = createMobileTokenService('privacy-status-test-secret-at-least-32-characters');
type DeletionDb = ReturnType<Parameters<typeof createMobileDeletionService>[0]['tenantDb']>;
type DeletionTransactionClient = Parameters<Parameters<DeletionDb['$transaction']>[0]>[0];

function accountAccess(mode: 'FULL' | 'READ_ONLY' | 'BLOCKED' = 'FULL'): MobileAccountAccess {
    return {
        state: mode === 'READ_ONLY' ? 'READ_ONLY_GRACE' as const : mode === 'BLOCKED' ? 'SUSPENDED' as const : 'ACTIVE' as const,
        mode,
        dates: {
            trialStartedAt: null,
            trialEndsAt: null,
            readOnlyEndsAt: mode === 'READ_ONLY' ? '2026-08-12T02:00:00.000Z' : null,
        },
        support: { email: null, url: null },
        checkoutEnabled: false as const,
    } as MobileAccountAccess;
}

function livePrincipal(overrides: Record<string, unknown> = {}): MobileAccountAuthorityPrincipal {
    return {
        id: USER_ID,
        companyId: COMPANY_ID,
        email: 'crew@example.com',
        passwordHash: CURRENT_PASSWORD_HASH,
        name: 'Crew',
        role: UserRole.TECHNICIAN,
        invitedById: null,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date(NOW.getTime() - 1_000),
        rank: null,
        company: {
            id: COMPANY_ID,
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
            suspendedAt: null,
            subscriptionStartDate: null,
            supportEmail: null,
            supportUrl: null,
            features: {},
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
            subscription: null,
            selfServiceEnrollment: null,
        },
        ...overrides,
    } as unknown as MobileAccountAuthorityPrincipal;
}

function authority(
    mode: 'FULL' | 'READ_ONLY' | 'BLOCKED' = 'FULL',
    principal: MobileAccountAuthorityPrincipal | null = livePrincipal(),
): MobileAccountAuthority {
    return {
        graphStatus: principal ? 'SCOPED' : 'MISSING',
        principal,
        accountAccess: accountAccess(mode),
        accountAccessRevision: ACCOUNT_ACCESS_REVISION,
        databaseNow: NOW,
    };
}

function auth(mode: 'FULL' | 'READ_ONLY' = 'FULL'): MobileAuthContext {
    const principal = livePrincipal();
    const authzFingerprint = buildUserAuthorizationVersion(principal);
    return {
        claims: {
            type: 'mobile_access',
            clientType: 'MOBILE',
            companyId: COMPANY_ID,
            userId: USER_ID,
            email: principal.email,
            role: UserRole.TECHNICIAN,
            deviceId: DEVICE_ID,
            deviceSessionId: 'session',
            authzVersion: authzFingerprint,
            authzWireVersion: 1,
            contractVersion: 2,
            accountAccess: mode,
            accountAccessRevision: ACCOUNT_ACCESS_REVISION,
            iat: Math.floor(NOW.getTime() / 1_000) - 60,
            exp: Math.floor(NOW.getTime() / 1_000) + 900,
        },
        accessToken: 'access',
        authzFingerprint,
        contractVersion: 2,
        accountAccess: accountAccess(mode),
        accountAccessRevision: ACCOUNT_ACCESS_REVISION,
        device: { id: DEVICE_ID, sessionId: 'session', userId: USER_ID, companyId: COMPANY_ID, platform: 'IOS' },
        user: { id: USER_ID, companyId: COMPANY_ID, email: 'crew@example.com', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
    };
}

function database() {
    let row: MobileDeletionRequest | null = null;
    const db = {
        $transaction: vi.fn(),
        $queryRaw: vi.fn().mockResolvedValue([{ id: DEVICE_ID }]),
        mobileDeletionRequest: {
            findFirst: vi.fn().mockImplementation(async () => row),
            create: vi.fn().mockImplementation(async ({ data }: Prisma.MobileDeletionRequestCreateArgs) => {
                const input = data as Prisma.MobileDeletionRequestUncheckedCreateInput;
                row = {
                    id: '00000000-0000-4000-8000-000000000004',
                    companyId: input.companyId,
                    userId: input.userId,
                    deviceId: input.deviceId,
                    status: input.status ?? 'PSEUDONYMIZATION_PENDING',
                    reason: input.reason ?? null,
                    legalHold: input.legalHold ?? false,
                    requestedAt: input.requestedAt instanceof Date ? input.requestedAt : NOW,
                    processingAt: null,
                    completedAt: null,
                    updatedAt: NOW,
                };
                return row;
            }),
        },
        refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        deviceSession: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        mobileDevice: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        mobilePushToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        user: {
            findFirst: vi.fn().mockResolvedValue({ id: USER_ID, updatedAt: new Date(NOW.getTime() - 1_000) }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
        company: { findFirst: vi.fn().mockResolvedValue({ name: 'Acme Marine' }) },
        notificationOutbox: { create: vi.fn().mockResolvedValue({}) },
    };
    db.$transaction.mockImplementation(async (callback: (tx: DeletionTransactionClient) => Promise<unknown>) => (
        callback(db as DeletionTransactionClient)
    ));
    return { db, get row() { return row; } };
}

function serviceFor(
    state: ReturnType<typeof database>,
    liveAuthority: MobileAccountAuthority = authority(),
    tokenService = TOKEN_SERVICE,
) {
    const lockAuthority = vi.fn().mockResolvedValue(liveAuthority);
    const service = createMobileDeletionService({
        tenantDb: () => state.db,
        tokenService,
        lockAuthority,
        now: () => NOW,
    });
    return { service, lockAuthority };
}

function deletionRow(state: ReturnType<typeof database>): MobileDeletionRequest {
    expect(state.row).not.toBeNull();
    if (!state.row) throw new Error('Expected a deletion request row');
    return state.row;
}

function deletionRequest(currentPassword = CURRENT_PASSWORD, reason?: string) {
    return {
        protocolVersion: 2,
        schemaVersion: 1,
        confirmation: 'DELETE_MY_ACCOUNT' as const,
        currentPassword,
        ...(reason === undefined ? {} : { reason }),
    };
}

function expectNoDeletionSideEffects(state: ReturnType<typeof database>) {
    expect(state.db.mobileDeletionRequest.create).not.toHaveBeenCalled();
    expect(state.db.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(state.db.deviceSession.updateMany).not.toHaveBeenCalled();
    expect(state.db.mobileDevice.updateMany).not.toHaveBeenCalled();
    expect(state.db.mobilePushToken.updateMany).not.toHaveBeenCalled();
    expect(state.db.user.updateMany).not.toHaveBeenCalled();
    expect(state.db.activityLog.create).not.toHaveBeenCalled();
    expect(state.db.notificationOutbox.create).not.toHaveBeenCalled();
}

describe('mobile deletion workflow', () => {
    it('rejects drain-only deletion creation before any transaction', async () => {
        const state = database();
        const { service } = serviceFor(state);

        await expect(service.create(auth(), {
            protocolVersion: 1,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
            currentPassword: CURRENT_PASSWORD,
        }, { ipAddress: '127.0.0.1' }))
            .rejects.toMatchObject({ statusCode: 426, code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' });
        expect(state.db.$transaction).not.toHaveBeenCalled();
    });

    it('atomically revokes interactive/mobile/push access and records pending pseudonymization audit', async () => {
        const state = database();
        const { service, lockAuthority } = serviceFor(state);
        const result = await service.create(auth(), {
            protocolVersion: 2,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
            currentPassword: CURRENT_PASSWORD,
            reason: 'No longer required',
        }, { ipAddress: '127.0.0.1', requestId: 'request-1' });

        expect(result).toMatchObject({ status: 'PSEUDONYMIZATION_PENDING', pseudonymizationComplete: false, legalAuditReferencesPreserved: true, replayed: false });
        expect(result).toMatchObject({
            privacyStatusToken: expect.any(String),
            tokenType: 'Bearer',
            expiresInSeconds: 900,
            access: 'PRIVACY_STATUS_ONLY',
        });
        expect(state.db.$transaction).toHaveBeenCalledTimes(1);
        expect(lockAuthority).toHaveBeenCalledWith(state.db, { companyId: COMPANY_ID, principalId: USER_ID });
        expect(state.db.refreshToken.updateMany).toHaveBeenCalled();
        expect(state.db.deviceSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: false }) }));
        expect(state.db.mobileDevice.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: false, refreshTokenHash: null }) }));
        expect(state.db.mobilePushToken.updateMany).toHaveBeenCalled();
        expect(state.db.user.updateMany).toHaveBeenCalled();
        expect(state.db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ mobileDeletionRequestedAt: NOW }),
        }));
        expect(state.db.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ eventCode: 'MOBILE_ACCOUNT_DELETION_REQUESTED', outcome: 'PSEUDONYMIZATION_PENDING', metadata: { reasonProvided: true, sessionsRevoked: true, replayed: false } }),
        }));
        expect(JSON.stringify(state.db.activityLog.create.mock.calls)).not.toContain('No longer required');
        expect(JSON.stringify(state.db.activityLog.create.mock.calls)).not.toContain(CURRENT_PASSWORD);
        const deviceLock = state.db.$queryRaw.mock.calls
            .map(([query]) => (query as Prisma.Sql).strings.join(' '))
            .find((sql) => sql.includes('FROM "mobile_devices"'));
        expect(deviceLock).toMatch(/"companyId"[\s\S]*"userId"[\s\S]*"id"[\s\S]*"sessionId"[\s\S]*"authzFingerprint"[\s\S]*"refreshExpiresAt"[\s\S]*FOR UPDATE/);
    });

    it('accepts a read-only v2 account for privacy deletion self-service', async () => {
        const state = database();
        const { service } = serviceFor(state, authority('READ_ONLY'));

        await expect(service.create(auth('READ_ONLY'), deletionRequest(), { ipAddress: 'x' }))
            .resolves.toMatchObject({ status: 'PSEUDONYMIZATION_PENDING', access: 'PRIVACY_STATUS_ONLY' });
        expect(state.db.mobileDeletionRequest.create).toHaveBeenCalledOnce();
    });

    it('rejects a wrong current password before deletion, revocation, principal mutation, or audit', async () => {
        const state = database();
        const { service } = serviceFor(state);

        await expect(service.create(auth(), deletionRequest('wrong-password'), { ipAddress: 'x' }))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_CURRENT_PASSWORD_INVALID' });
        expectNoDeletionSideEffects(state);
    });

    it('fails stale account, bearer, principal, and device authority closed before side effects', async () => {
        const scenarios: Array<{
            name: string;
            authorization: MobileAuthContext;
            liveAuthority?: MobileAccountAuthority;
            deviceRows?: unknown[];
            code: string;
        }> = [
            {
                name: 'account revision',
                authorization: { ...auth(), accountAccessRevision: 'c'.repeat(64) },
                code: 'MOBILE_AUTHORIZATION_CHANGED',
            },
            {
                name: 'signed account revision',
                authorization: {
                    ...auth(),
                    claims: {
                        ...auth().claims,
                        accountAccessRevision: 'c'.repeat(64),
                    } as MobileAuthContext['claims'],
                },
                code: 'MOBILE_AUTHORIZATION_CHANGED',
            },
            {
                name: 'authorization fingerprint',
                authorization: {
                    ...auth(),
                    authzFingerprint: `v2:${'c'.repeat(64)}`,
                    claims: {
                        ...auth().claims,
                        authzVersion: `v2:${'c'.repeat(64)}`,
                    } as MobileAuthContext['claims'],
                },
                code: 'MOBILE_AUTHORIZATION_CHANGED',
            },
            {
                name: 'expired bearer',
                authorization: {
                    ...auth(),
                    claims: {
                        ...auth().claims,
                        exp: Math.floor(NOW.getTime() / 1_000),
                    } as MobileAuthContext['claims'],
                },
                code: 'MOBILE_TOKEN_INVALID',
            },
            {
                name: 'foreign principal',
                authorization: auth(),
                liveAuthority: authority('FULL', livePrincipal({
                    id: '00000000-0000-4000-8000-000000000099',
                })),
                code: 'MOBILE_AUTHORIZATION_CHANGED',
            },
            {
                name: 'foreign tenant',
                authorization: {
                    ...auth(),
                    user: {
                        ...auth().user,
                        companyId: '00000000-0000-4000-8000-000000000099',
                    },
                },
                code: 'MOBILE_AUTHORIZATION_CHANGED',
            },
            {
                name: 'foreign device',
                authorization: auth(),
                deviceRows: [],
                code: 'MOBILE_DEVICE_NOT_AUTHORIZED',
            },
        ];

        for (const scenario of scenarios) {
            const state = database();
            if (scenario.deviceRows !== undefined) state.db.$queryRaw.mockResolvedValue(scenario.deviceRows);
            const { service } = serviceFor(state, scenario.liveAuthority ?? authority());
            await expect(service.create(scenario.authorization, deletionRequest(), { ipAddress: 'x' }), scenario.name)
                .rejects.toMatchObject({ code: scenario.code });
            expectNoDeletionSideEffects(state);
        }
    });

    it('is idempotent and never pretends pseudonymization already completed', async () => {
        const state = database();
        const { service } = serviceFor(state);
        await service.create(auth(), deletionRequest(CURRENT_PASSWORD, 'first reason'), { ipAddress: 'x' });
        const replay = await service.create(auth(), deletionRequest(CURRENT_PASSWORD, 'replacement reason'), { ipAddress: 'x' });
        expect(replay).toMatchObject({ replayed: true, status: 'PSEUDONYMIZATION_PENDING', pseudonymizationComplete: false });
        expect(state.db.refreshToken.updateMany).toHaveBeenCalledTimes(2);
        expect(state.db.mobileDeletionRequest.create).toHaveBeenCalledOnce();
        expect(deletionRow(state).reason).toBe('first reason');
        expect(await service.current(auth())).toMatchObject({ deletionRequestId: deletionRow(state).id, status: 'PSEUDONYMIZATION_PENDING' });
    });

    it('enqueues exactly one operator notice with ids and times only, and not again on replay', async () => {
        const state = database();
        const { service } = serviceFor(state);
        await service.create(auth(), deletionRequest(CURRENT_PASSWORD, 'private reason'), { ipAddress: '203.0.113.9' });
        await service.create(auth(), deletionRequest(), { ipAddress: '203.0.113.9' });

        expect(state.db.notificationOutbox.create).toHaveBeenCalledOnce();
        const { data } = state.db.notificationOutbox.create.mock.calls[0][0] as { data: Prisma.NotificationOutboxUncheckedCreateInput };
        const requestId = deletionRow(state).id;
        expect(data).toMatchObject({
            companyId: COMPANY_ID,
            domainEventId: `mobile-deletion-request:${requestId}`,
            eventType: 'MOBILE_DELETION_REQUEST_NOTICE',
            recipientId: null,
            recipientEmailSnapshot: 'support.neryth@gmail.com',
            channel: 'EMAIL',
            payload: {
                companyName: 'Acme Marine',
                companyId: COMPANY_ID,
                deletionRequestId: requestId,
                userId: USER_ID,
                userRole: UserRole.TECHNICIAN,
                requestedAt: NOW.toISOString(),
                dueAt: '2026-09-04T02:00:00.000Z',
            },
        });
        const serialized = JSON.stringify(data);
        for (const forbidden of [DEVICE_ID, 'session', '203.0.113.9', 'crew@example.com', 'private reason', CURRENT_PASSWORD]) {
            expect(serialized).not.toContain(forbidden);
        }
    });

    it('propagates an enqueue failure out of the transaction so the request rolls back with its notice', async () => {
        const state = database();
        state.db.notificationOutbox.create.mockRejectedValueOnce(new Error('outbox down'));
        const { service } = serviceFor(state);
        await expect(service.create(auth(), deletionRequest(), { ipAddress: 'x' })).rejects.toThrow('outbox down');
    });

    it('does not disclose another tenant deletion request through the current endpoint', async () => {
        const state = database();
        const foreignDb = {
            ...state.db,
            mobileDeletionRequest: { findFirst: vi.fn().mockResolvedValue(null) },
        };
        const service = createMobileDeletionService({
            tenantDb: (companyId) => companyId === COMPANY_ID ? state.db : foreignDb,
            tokenService: TOKEN_SERVICE,
            lockAuthority: vi.fn().mockResolvedValue(authority()),
            now: () => NOW,
        });
        await service.create(auth(), {
            protocolVersion: 2,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
            currentPassword: CURRENT_PASSWORD,
        }, { ipAddress: 'x' });
        const foreign = {
            ...auth(),
            user: { ...auth().user, companyId: '00000000-0000-4000-8000-000000000099' },
        };
        await expect(service.current(foreign)).resolves.toBeNull();
        expect(foreignDb.mobileDeletionRequest.findFirst).toHaveBeenCalledWith({
            where: {
                companyId: '00000000-0000-4000-8000-000000000099',
                userId: USER_ID,
            },
        });
    });

    it('recovers only the bound deletion status with the restricted credential after revocation', async () => {
        const state = database();
        const tokenService = createMobileTokenService('privacy-status-test-secret-at-least-32-characters');
        const { service } = serviceFor(state, authority(), tokenService);
        const created = await service.create(auth(), {
            protocolVersion: 2,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
            currentPassword: CURRENT_PASSWORD,
        }, { ipAddress: 'x' });
        await expect(service.currentWithPrivacyToken(created.privacyStatusToken!))
            .resolves.toMatchObject({ deletionRequestId: deletionRow(state).id, status: 'PSEUDONYMIZATION_PENDING' });
        await expect(service.currentWithPrivacyToken(`${created.privacyStatusToken!.slice(0, -1)}x`))
            .rejects.toMatchObject({ statusCode: 401, code: 'MOBILE_TOKEN_INVALID' });
        expect(() => tokenService.verifyAccessToken(created.privacyStatusToken!, Math.floor(NOW.getTime() / 1_000))).toThrow();
        expect(() => tokenService.verifyRefreshToken(created.privacyStatusToken!, Math.floor(NOW.getTime() / 1_000))).toThrow();
    });
});
