import { beforeEach, describe, expect, it, vi } from 'vitest';

const barrierMocks = vi.hoisted(() => ({
    prepare: vi.fn(),
    finalize: vi.fn(),
}));

vi.mock('./cacheInvalidator', () => ({
    prepareUserAuthorizationBarrierStrict: barrierMocks.prepare,
    setUserAuthorizationVersionFromBarrierStrict: barrierMocks.finalize,
}));

import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import { runUserAuthorizationMutation } from './authorizationBarrierService';

function state(overrides: Record<string, unknown> = {}) {
    return {
        id: 'user-1',
        companyId: 'company-1',
        email: 'user@example.com',
        passwordHash: 'old-hash',
        role: 'TECHNICIAN',
        invitedById: null,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-17T00:00:00.000Z'),
        rank: null,
        ...overrides,
    };
}

describe('authorization barrier transaction reconciliation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        barrierMocks.prepare.mockResolvedValue(undefined);
        barrierMocks.finalize.mockResolvedValue(undefined);
    });

    it('finalizes the committed revision after a normal transaction acknowledgement', async () => {
        let row = state();
        const db: any = {
            user: { findFirst: vi.fn(async () => row) },
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUserAuthorizationMutation(
            db,
            'company-1',
            'user-1',
            async (_tx, beginBarrier) => {
                await beginBarrier();
                row = state({ passwordHash: 'new-hash', updatedAt: new Date('2026-07-17T00:00:01.000Z') });
                return { changed: true, value: 'changed' };
            },
        )).resolves.toBe('changed');

        expect(barrierMocks.finalize).toHaveBeenCalledWith(
            'company-1',
            'user-1',
            expect.stringMatching(/^[0-9a-f]{32}$/),
            buildUserAuthorizationVersion(row as any),
        );
    });

    it('never restores the old revision when commit succeeds but the client observes rejection', async () => {
        const old = state();
        let row = old;
        const db: any = {
            user: { findFirst: vi.fn(async () => row) },
            $transaction: vi.fn(async (callback) => {
                await callback(db);
                throw new Error('commit acknowledgement lost');
            }),
        };

        await expect(runUserAuthorizationMutation(
            db,
            'company-1',
            'user-1',
            async (_tx, beginBarrier) => {
                await beginBarrier();
                row = state({ role: 'MANAGER', updatedAt: new Date('2026-07-17T00:00:01.000Z') });
                return { changed: true, value: true };
            },
        )).rejects.toThrow('commit acknowledgement lost');

        const finalizedVersion = barrierMocks.finalize.mock.calls[0][3];
        expect(finalizedVersion).toBe(buildUserAuthorizationVersion(row as any));
        expect(finalizedVersion).not.toBe(buildUserAuthorizationVersion(old as any));
    });

    it('leaves the barrier blocked when an ambiguous transaction cannot be freshly resolved', async () => {
        let transactionFinished = false;
        const db: any = {
            user: {
                findFirst: vi.fn(async () => {
                    if (transactionFinished) throw new Error('database unavailable');
                    return state();
                }),
            },
            $transaction: vi.fn(async (callback) => {
                await callback(db);
                transactionFinished = true;
                throw new Error('commit acknowledgement lost');
            }),
        };

        await expect(runUserAuthorizationMutation(
            db,
            'company-1',
            'user-1',
            async (_tx, beginBarrier) => {
                await beginBarrier();
                return { changed: true, value: true };
            },
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_MUTATION_OUTCOME_UNRESOLVED',
        });
        expect(barrierMocks.finalize).not.toHaveBeenCalled();
    });

    it('uses the caller reader for both committed and ambiguous fresh revisions', async () => {
        const reader = vi.fn().mockResolvedValueOnce('tx-version').mockResolvedValueOnce('fresh-version');
        const db: any = {
            user: { findFirst: vi.fn() },
            $transaction: vi.fn(async (callback) => {
                await callback(db);
                throw new Error('commit acknowledgement lost');
            }),
        };

        await expect(runUserAuthorizationMutation(
            db,
            'company-1',
            'user-1',
            async (_tx, beginBarrier) => {
                await beginBarrier();
                return { changed: true, value: true };
            },
            { readCurrentVersion: reader },
        )).rejects.toThrow('commit acknowledgement lost');

        expect(reader).toHaveBeenCalledTimes(2);
        expect(barrierMocks.finalize).toHaveBeenCalledWith(
            'company-1', 'user-1', expect.any(String), 'fresh-version',
        );
    });

    it('never leaves a prepared barrier behind when a mutation incorrectly reports no change', async () => {
        const db: any = {
            user: { findFirst: vi.fn(async () => state()) },
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUserAuthorizationMutation(
            db,
            'company-1',
            'user-1',
            async (_tx, beginBarrier) => {
                await beginBarrier();
                return { changed: false, value: true };
            },
        )).rejects.toThrow('Authorization barrier prepared for a no-op mutation');
        expect(barrierMocks.finalize).toHaveBeenCalledTimes(1);
    });

    it('maps preparation failure to a canonical 503 without claiming nonce ownership', async () => {
        barrierMocks.prepare.mockRejectedValueOnce(new Error('redis unavailable'));
        const db: any = {
            user: { findFirst: vi.fn(async () => state()) },
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUserAuthorizationMutation(
            db,
            'company-1',
            'user-1',
            async (_tx, beginBarrier) => {
                await beginBarrier();
                return { changed: true, value: true };
            },
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
        });
        expect(barrierMocks.finalize).not.toHaveBeenCalled();
    });
});
