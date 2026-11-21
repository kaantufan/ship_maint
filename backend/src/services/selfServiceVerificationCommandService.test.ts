import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../utils/errors';

const mocks = vi.hoisted(() => ({
    queueInvitationIntent: vi.fn(),
    prisma: {
        selfServiceVerificationCommand: {
            findMany: vi.fn(),
            updateMany: vi.fn(),
            deleteMany: vi.fn(),
        },
        $transaction: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('./tenantAccessInvitationDelivery', () => ({
    queueInvitationIntent: mocks.queueInvitationIntent,
}));

import { drainSelfServiceVerificationCommands } from './selfServiceVerificationCommandService';

const NOW = new Date('2026-08-23T12:00:00.000Z');
const EMAIL_HASH = 'a'.repeat(64);
const WORKSPACE_HASH = 'b'.repeat(64);

function command(overrides: Record<string, unknown> = {}) {
    return {
        id: 'command-1',
        emailHash: EMAIL_HASH,
        workspaceHash: WORKSPACE_HASH,
        status: 'PENDING',
        attemptCount: 0,
        nextAttemptAt: NOW,
        lockToken: null,
        lockExpiresAt: null,
        expiresAt: new Date(NOW.getTime() + 15 * 60_000),
        createdAt: NOW,
        ...overrides,
    };
}

function tx(enrollment: unknown) {
    return {
        selfServiceVerificationCommand: {
            findFirst: vi.fn().mockResolvedValue(command({ status: 'PROCESSING', attemptCount: 1 })),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        selfServiceEnrollment: { findFirst: vi.fn().mockResolvedValue(enrollment) },
        user: { findFirst: vi.fn() },
        notificationOutbox: { findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'user-1' }]),
    };
}

describe('self-service verification command worker', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.SELF_REGISTRATION_HMAC_SECRET = 'h'.repeat(32);
        mocks.prisma.selfServiceVerificationCommand.findMany.mockResolvedValue([command()]);
        mocks.prisma.selfServiceVerificationCommand.updateMany.mockImplementation(async (args: { data?: { status?: string } }) => ({
            count: args?.data?.status === 'FAILED' ? 0 : 1,
        }));
        mocks.prisma.selfServiceVerificationCommand.deleteMany.mockResolvedValue({ count: 0 });
    });

    it.each([
        ['missing', null],
        ['ineligible', {
            companyId: 'company-1',
            ownerUserId: 'user-1',
            expiresAt: new Date(NOW.getTime() - 1),
            company: { id: 'company-1', subdomain: 'north-star-shipping', status: 'pending', isActive: false },
        }],
    ])('completes a %s target without attempting delivery', async (_label, enrollment) => {
        const client = tx(enrollment);
        mocks.prisma.$transaction.mockImplementation(async (callback: (value: typeof client) => unknown) => callback(client));

        const result = await drainSelfServiceVerificationCommands(NOW);

        expect(result).toEqual({ claimed: 1, completed: 1, retried: 0, failed: 0 });
        expect(mocks.queueInvitationIntent).not.toHaveBeenCalled();
        expect(client.selfServiceVerificationCommand.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'COMPLETED', completedAt: NOW }),
        }));
    });

    it('queues an eligible target only after HMAC workspace binding and row lock', async () => {
        const client = tx({
            companyId: 'company-1',
            ownerUserId: 'user-1',
            expiresAt: new Date(NOW.getTime() + 60_000),
            company: { id: 'company-1', subdomain: 'north-star-shipping', status: 'pending', isActive: false },
        });
        client.user.findFirst.mockResolvedValue({
            id: 'user-1', companyId: 'company-1', email: 'owner@example.com', name: 'Owner',
            role: 'ADMIN', status: 'PENDING', isActive: false, deletedAt: null,
            emailVerified: false, invitedById: null, emailVerificationToken: null,
            emailVerificationExpires: null, emailVerificationInvitationId: null,
            emailVerificationResendAvailableAt: null, updatedAt: NOW,
        });
        mocks.prisma.$transaction.mockImplementation(async (callback: (value: typeof client) => unknown) => callback(client));
        mocks.queueInvitationIntent.mockResolvedValue({ outboxId: 'outbox-1' });

        await drainSelfServiceVerificationCommands(NOW, { workspaceDigest: () => WORKSPACE_HASH });

        expect(client.$queryRaw).toHaveBeenCalledTimes(2);
        expect(mocks.queueInvitationIntent).toHaveBeenCalledWith(client, expect.objectContaining({
            companyId: 'company-1',
            enforceCooldown: true,
            reason: 'RESEND',
            now: NOW,
        }));
    });

    it.each(['workspace-mismatch', 'company-lock-lost', 'owner-lock-lost', 'owner-ineligible']) (
        'consumes a stale %s command without delivering or retrying', async (scenario) => {
            const client = tx({
                companyId: 'company-1', ownerUserId: 'user-1', expiresAt: new Date(NOW.getTime() + 60_000),
                company: { id: 'company-1', subdomain: 'north-star-shipping', status: 'pending', isActive: false },
            });
            client.user.findFirst.mockResolvedValue(null);
            if (scenario === 'company-lock-lost') client.$queryRaw.mockResolvedValueOnce([]);
            if (scenario === 'owner-lock-lost') {
                client.$queryRaw.mockResolvedValueOnce([{ id: 'company-1' }]).mockResolvedValueOnce([]);
            }
            mocks.prisma.$transaction.mockImplementation(async (callback: (value: typeof client) => unknown) => callback(client));
            const result = await drainSelfServiceVerificationCommands(NOW, {
                workspaceDigest: () => scenario === 'workspace-mismatch' ? 'c'.repeat(64) : WORKSPACE_HASH,
            });
            expect(result).toEqual({ claimed: 1, completed: 1, retried: 0, failed: 0 });
            expect(mocks.queueInvitationIntent).not.toHaveBeenCalled();
            expect(client.selfServiceVerificationCommand.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ id: 'command-1', status: 'PROCESSING', lockToken: expect.any(String) }),
                data: expect.objectContaining({ status: 'COMPLETED', completedAt: NOW, lockToken: null }),
            }));
            expect(client.$queryRaw).toHaveBeenCalledTimes(
                scenario === 'workspace-mismatch' ? 0 : scenario === 'company-lock-lost' ? 1 : 2,
            );
        },
    );

    it.each([
        ['cooldown', new HttpError(409, 'INVITATION_RESEND_COOLDOWN', 'cooldown')],
        ['complaint', new HttpError(409, 'INVITATION_COMPLAINT_RECONSENT_REQUIRED', 'complaint')],
    ])('terminally consumes an eligibility %s without retry or outward signal', async (_label, failure) => {
        const client = tx({
            companyId: 'company-1', ownerUserId: 'user-1', expiresAt: new Date(NOW.getTime() + 60_000),
            company: { id: 'company-1', subdomain: 'north-star-shipping', status: 'pending', isActive: false },
        });
        client.user.findFirst.mockResolvedValue({
            id: 'user-1', companyId: 'company-1', email: 'owner@example.com', name: 'Owner',
            role: 'ADMIN', status: 'PENDING', isActive: false, deletedAt: null,
            emailVerified: false, invitedById: null, emailVerificationToken: null,
            emailVerificationExpires: null, emailVerificationInvitationId: null,
            emailVerificationResendAvailableAt: null, updatedAt: NOW,
        });
        mocks.prisma.$transaction.mockImplementation(async (callback: (value: typeof client) => unknown) => callback(client));
        mocks.queueInvitationIntent.mockRejectedValue(failure);

        const result = await drainSelfServiceVerificationCommands(NOW, { workspaceDigest: () => WORKSPACE_HASH });

        expect(result.completed).toBe(1);
        expect(result.retried).toBe(0);
    });

    it('retries an unexpected persistence failure without storing target data', async () => {
        const client = tx({
            companyId: 'company-1', ownerUserId: 'user-1', expiresAt: new Date(NOW.getTime() + 60_000),
            company: { id: 'company-1', subdomain: 'north-star-shipping', status: 'pending', isActive: false },
        });
        client.user.findFirst.mockResolvedValue({ id: 'user-1', companyId: 'company-1' });
        mocks.prisma.$transaction.mockRejectedValue(new Error('database unavailable'));

        const result = await drainSelfServiceVerificationCommands(NOW, { workspaceDigest: () => WORKSPACE_HASH });

        expect(result).toEqual({ claimed: 1, completed: 0, retried: 1, failed: 0 });
        expect(mocks.prisma.selfServiceVerificationCommand.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'PENDING', lockToken: null, lockExpiresAt: null }),
        }));
    });
});
