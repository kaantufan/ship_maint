import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
    verify: vi.fn(),
    findFirst: vi.fn(),
    companyFindFirst: vi.fn(),
    getTenantPrisma: vi.fn(),
    isAccessTokenRevoked: vi.fn(),
    isAccessTokenHashRevoked: vi.fn(),
    isAccessTokenRevokedStrict: vi.fn(),
    isAccessTokenHashRevokedStrict: vi.fn(),
    findRevokedAccessTokenHashes: vi.fn().mockResolvedValue(new Set()),
    assertWorkOrderAccess: vi.fn().mockResolvedValue(true),
    resolveWorkOrderParent: vi.fn(),
    workOrderFindFirst: vi.fn(),
    facilityFindFirst: vi.fn(),
    liveUserFindFirst: vi.fn(),
    assignmentFindFirst: vi.fn(),
    queryRaw: vi.fn(),
    transaction: vi.fn(),
}));

vi.mock('jsonwebtoken', () => ({
    default: { verify: mocks.verify },
}));

vi.mock('../../config', () => ({
    config: { jwtSecret: 'test-secret' },
}));

vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));

vi.mock('../../middleware/facilityAccess', () => ({
    assertWorkOrderAccess: mocks.assertWorkOrderAccess,
}));

vi.mock('../../services/facilityScopeService', () => ({
    resolveWorkOrderParent: mocks.resolveWorkOrderParent,
}));

vi.mock('../../services/authService', () => ({
    authService: {
        isAccessTokenRevoked: mocks.isAccessTokenRevoked,
        isAccessTokenHashRevoked: mocks.isAccessTokenHashRevoked,
        isAccessTokenRevokedStrict: mocks.isAccessTokenRevokedStrict,
        isAccessTokenHashRevokedStrict: mocks.isAccessTokenHashRevokedStrict,
        findRevokedAccessTokenHashes: mocks.findRevokedAccessTokenHashes,
    },
}));

import {
    refreshSocketUser,
    resolveWorkOrderRealtimeScope,
    verifySocketToken,
    withLockedWorkOrderAccess,
} from './socketAuth';

function currentUser(overrides: Record<string, unknown> = {}) {
    return {
        id: 'user-1',
        email: 'user@test.com',
        passwordHash: 'hashed-password',
        invitedById: null,
        name: 'User',
        role: UserRole.TECHNICIAN,
        rankId: null,
        rank: null,
        status: 'APPROVED',
        companyId: 'company-1',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-14T00:00:00.123Z'),
        company: {
            id: 'company-1',
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
        },
        ...overrides,
    };
}

describe('socket authorization refresh', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.findFirst.mockResolvedValue(currentUser());
        mocks.isAccessTokenRevoked.mockResolvedValue(false);
        mocks.isAccessTokenHashRevoked.mockResolvedValue(false);
        mocks.isAccessTokenRevokedStrict.mockResolvedValue(false);
        mocks.isAccessTokenHashRevokedStrict.mockResolvedValue(false);
        mocks.getTenantPrisma.mockReturnValue({
            user: { findFirst: mocks.findFirst },
            workOrder: { findFirst: mocks.workOrderFindFirst },
            $transaction: mocks.transaction,
        });
        mocks.assertWorkOrderAccess.mockResolvedValue(true);
        mocks.workOrderFindFirst.mockResolvedValue({
            id: '11111111-1111-4111-8111-111111111111',
            facilityId: 'facility-1',
        });
        mocks.resolveWorkOrderParent.mockResolvedValue({
            id: '11111111-1111-4111-8111-111111111111',
            facilityId: 'facility-1',
            assignedToId: 'user-1',
        });
        mocks.facilityFindFirst.mockResolvedValue({ id: 'facility-1' });
        mocks.liveUserFindFirst.mockResolvedValue({
            id: 'user-1',
            name: 'User',
            role: UserRole.TECHNICIAN,
        });
        mocks.assignmentFindFirst.mockResolvedValue({ id: 'assignment-1' });
        mocks.queryRaw.mockResolvedValue([]);
        mocks.transaction.mockImplementation(async (operation) => operation({
            $queryRaw: mocks.queryRaw,
            workOrder: { findFirst: mocks.workOrderFindFirst },
            facility: { findFirst: mocks.facilityFindFirst },
            user: { findFirst: mocks.liveUserFindFirst },
            facilityAssignment: { findFirst: mocks.assignmentFindFirst },
        }));
    });

    it('returns a durable user revision from the database snapshot', async () => {
        const user = await refreshSocketUser({
            userId: 'user-1',
            companyId: 'company-1',
        });

        expect(user).toEqual(expect.objectContaining({
            userId: 'user-1',
            companyId: 'company-1',
            authzVersion: expect.stringMatching(/^v2:[0-9a-f]{64}$/),
            securityVersion: 1,
            verifiedAt: expect.any(Number),
        }));
        expect(mocks.getTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'user-1' },
            select: expect.objectContaining({
                updatedAt: true,
                passwordHash: true,
                rank: { select: expect.objectContaining({ updatedAt: true }) },
                isActive: true,
                deletedAt: true,
                mobileDeletionRequestedAt: true,
            }),
        }));
    });

    it('rejects inactive, deleted, invited-pending and cross-tenant principals', async () => {
        for (const user of [
            currentUser({ isActive: false }),
            currentUser({ deletedAt: new Date() }),
            currentUser({ status: 'PENDING', invitedById: 'admin-1' }),
            currentUser({ companyId: 'company-other' }),
        ]) {
            mocks.findFirst.mockResolvedValueOnce(user);
            await expect(refreshSocketUser({
                userId: 'user-1',
                companyId: 'company-1',
            })).resolves.toBeNull();
        }
    });

    it('rejects suspended, inactive and expired tenant accounts', async () => {
        for (const company of [
            {
                id: 'company-1', isActive: false, status: 'active',
                subscriptionEndDate: null, trialEndsAt: null,
            },
            {
                id: 'company-1', isActive: true, status: 'suspended',
                subscriptionEndDate: null, trialEndsAt: null,
            },
            {
                id: 'company-1', isActive: true, status: 'active',
                subscriptionEndDate: new Date(Date.now() - 1_000), trialEndsAt: null,
            },
            {
                id: 'company-1', isActive: true, status: 'trial',
                subscriptionEndDate: null, trialEndsAt: new Date(Date.now() - 1_000),
            },
        ]) {
            mocks.findFirst.mockResolvedValueOnce(currentUser({ company }));
            await expect(refreshSocketUser({
                userId: 'user-1',
                companyId: 'company-1',
            })).resolves.toBeNull();
        }
    });

    it('rejects a token without an exact authorization-version claim', async () => {
        mocks.verify.mockReturnValue({
            userId: 'user-1',
            companyId: 'company-1',
            email: 'user@test.com',
            role: UserRole.TECHNICIAN,
            type: 'user',
            exp: Math.floor(Date.now() / 1_000) + 60,
        });

        await expect(verifySocketToken('legacy-token')).resolves.toBeNull();
    });

    it('allows only regular-user access-token types (impersonation is HTTP-only)', async () => {
        for (const type of [undefined, 'admin', 'impersonation', 'set-password', 'api-key']) {
            mocks.verify.mockReturnValueOnce({
                userId: 'user-1',
                companyId: 'company-1',
                type,
                exp: Math.floor(Date.now() / 1_000) + 60,
            });
            await expect(verifySocketToken(`wrong-type-${type}`)).resolves.toBeNull();
        }
        expect(mocks.findFirst).not.toHaveBeenCalled();
    });

    it('accepts only an exact authorization fingerprint, including same-second mutations', async () => {
        const current = await refreshSocketUser({
            userId: 'user-1',
            companyId: 'company-1',
        });
        mocks.verify.mockReturnValue({
            userId: 'user-1',
            companyId: 'company-1',
            email: 'user@test.com',
            role: UserRole.TECHNICIAN,
            type: 'user',
            authzVersion: current!.authzVersion,
            securityVersion: current!.securityVersion,
            exp: Math.floor(Date.now() / 1_000) + 60,
        });

        await expect(verifySocketToken('current-token')).resolves.toMatchObject({
            authzVersion: current!.authzVersion,
        });

        mocks.findFirst.mockResolvedValue(currentUser({ rankId: 'rank-changed' }));
        await expect(verifySocketToken('same-second-stale-token')).resolves.toBeNull();
    });

    it.each([
        ['legacy token', undefined],
        ['stale explicit epoch', 1],
    ])('rejects %s after the durable socket security version is bumped', async (_label, securityVersion) => {
        mocks.findFirst.mockResolvedValue(currentUser({ securityVersion: 2 }));
        const current = await refreshSocketUser({
            userId: 'user-1',
            companyId: 'company-1',
        });
        mocks.verify.mockReturnValue({
            userId: 'user-1',
            companyId: 'company-1',
            email: 'user@test.com',
            role: UserRole.TECHNICIAN,
            type: 'user',
            authzVersion: current!.authzVersion,
            securityVersion,
            exp: Math.floor(Date.now() / 1_000) + 60,
        });

        await expect(verifySocketToken(`stale-${_label}`)).resolves.toBeNull();
    });

    it('rejects an explicitly revoked access token after cheap signature verification', async () => {
        mocks.isAccessTokenRevokedStrict.mockResolvedValue(true);
        mocks.verify.mockReturnValue({ type: 'user' });

        await expect(verifySocketToken('logged-out-token')).resolves.toBeNull();
        expect(mocks.verify).toHaveBeenCalledWith('logged-out-token', 'test-secret', { algorithms: ['HS256'] });
        expect(mocks.findFirst).not.toHaveBeenCalled();
    });

    it('resolves a tenant and facility scoped realtime room only after current access revalidation', async () => {
        const user = await refreshSocketUser({ userId: 'user-1', companyId: 'company-1' });

        await expect(resolveWorkOrderRealtimeScope(user!, '11111111-1111-4111-8111-111111111111'))
            .resolves.toEqual({
                companyId: 'company-1',
                facilityId: 'facility-1',
                userId: 'user-1',
                workOrderId: '11111111-1111-4111-8111-111111111111',
            });
        expect(mocks.getTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(mocks.resolveWorkOrderParent).toHaveBeenCalledWith(
            expect.any(Object),
            { id: 'user-1', role: UserRole.TECHNICIAN, companyId: 'company-1' },
            '11111111-1111-4111-8111-111111111111',
        );
        expect(mocks.assertWorkOrderAccess).not.toHaveBeenCalled();
    });

    it('fails closed when the work order disappeared or facility membership was revoked', async () => {
        const user = await refreshSocketUser({ userId: 'user-1', companyId: 'company-1' });
        mocks.resolveWorkOrderParent.mockRejectedValueOnce(new Error('facility revoked'));
        await expect(resolveWorkOrderRealtimeScope(user!, '11111111-1111-4111-8111-111111111111'))
            .resolves.toBeNull();

        mocks.resolveWorkOrderParent.mockRejectedValueOnce(new Error('work order deleted'));
        await expect(resolveWorkOrderRealtimeScope(user!, '11111111-1111-4111-8111-111111111111'))
            .resolves.toBeNull();
    });

    it('locks the work-order boundary and rechecks the live writer before its callback', async () => {
        const user = await refreshSocketUser({ userId: 'user-1', companyId: 'company-1' });
        const operation = vi.fn().mockResolvedValue('created');

        await expect(withLockedWorkOrderAccess(
            user!,
            '11111111-1111-4111-8111-111111111111',
            UserRole.TECHNICIAN,
            operation,
        )).resolves.toBe('created');

        expect(mocks.transaction).toHaveBeenCalledOnce();
        expect(mocks.queryRaw).toHaveBeenCalledTimes(5);
        expect(operation).toHaveBeenCalledWith(
            expect.objectContaining({ workOrder: expect.any(Object) }),
            expect.objectContaining({
                workOrderId: '11111111-1111-4111-8111-111111111111',
                facilityId: 'facility-1',
                actor: expect.objectContaining({ id: 'user-1', role: UserRole.TECHNICIAN }),
            }),
        );
    });

    it('rejects a live role downgrade inside the same transaction before the callback', async () => {
        const user = await refreshSocketUser({ userId: 'user-1', companyId: 'company-1' });
        mocks.liveUserFindFirst.mockResolvedValueOnce({
            id: 'user-1',
            name: 'User',
            role: UserRole.VIEWER,
        });
        const operation = vi.fn();

        await expect(withLockedWorkOrderAccess(
            user!,
            '11111111-1111-4111-8111-111111111111',
            UserRole.TECHNICIAN,
            operation,
        )).rejects.toMatchObject({ code: 'WORK_ORDER_COMMENT_FORBIDDEN', statusCode: 403 });
        expect(operation).not.toHaveBeenCalled();
        expect(mocks.assignmentFindFirst).not.toHaveBeenCalled();
    });
});
