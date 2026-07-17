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
import {
    runUserAuthorizationMutation,
    runUsersAuthorizationMutation,
} from './authorizationBarrierService';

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

function batchUserClient(resolve: (userId: string) => any) {
    return {
        findFirst: vi.fn(),
        findMany: vi.fn(async ({ where }: any) => (
            where.id.in.map((userId: string) => resolve(userId)).filter(Boolean)
        )),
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

    it('maps a known preparation conflict to a canonical 503 without claiming the foreign gate', async () => {
        barrierMocks.prepare.mockRejectedValueOnce(Object.assign(
            new Error('authorization barrier already blocked'),
            { code: 'AUTHORIZATION_BARRIER_PREPARE_CONFLICT', outcome: 'conflict' },
        ));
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

    it('reconciles a single attempted nonce after an uncertain prepare acknowledgement', async () => {
        barrierMocks.prepare.mockRejectedValueOnce(Object.assign(
            new Error('socket closed after write'),
            { code: 'AUTHORIZATION_BARRIER_PREPARE_UNCERTAIN', outcome: 'uncertain' },
        ));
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
        expect(barrierMocks.finalize).toHaveBeenCalledWith(
            'company-1',
            'user-1',
            expect.stringMatching(/^[0-9a-f]{32}$/),
            buildUserAuthorizationVersion(state() as any),
        );
    });
});

describe('multi-user authorization barrier transaction reconciliation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        barrierMocks.prepare.mockResolvedValue(undefined);
        barrierMocks.finalize.mockResolvedValue(undefined);
    });

    it('sorts and deduplicates users before preparing and finalizing committed revisions', async () => {
        const rows = new Map([
            ['user-a', state({ id: 'user-a', email: 'a@example.com' })],
            ['user-b', state({ id: 'user-b', email: 'b@example.com' })],
        ]);
        const db: any = {
            user: batchUserClient((userId) => rows.get(userId)),
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-b', 'user-a', 'user-b']);
                rows.set('user-a', state({
                    id: 'user-a',
                    email: 'a@example.com',
                    role: 'MANAGER',
                    updatedAt: new Date('2026-07-17T00:00:01.000Z'),
                }));
                rows.set('user-b', state({
                    id: 'user-b',
                    email: 'b@example.com',
                    role: 'VIEWER',
                    updatedAt: new Date('2026-07-17T00:00:01.000Z'),
                }));
                return { changedUserIds: ['user-b', 'user-a'], value: 'changed' };
            },
        )).resolves.toBe('changed');

        expect(barrierMocks.prepare.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-b']);
        expect(barrierMocks.finalize.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-b']);
        expect(barrierMocks.finalize.mock.calls[0][3])
            .toBe(buildUserAuthorizationVersion(rows.get('user-a') as any));
        expect(barrierMocks.finalize.mock.calls[1][3])
            .toBe(buildUserAuthorizationVersion(rows.get('user-b') as any));
    });

    it('reconciles every attempted nonce when one preparation acknowledgement is uncertain', async () => {
        barrierMocks.prepare.mockImplementation(async (_companyId: string, userId: string) => {
            if (userId === 'user-b') {
                throw Object.assign(new Error('socket closed after write'), {
                    code: 'AUTHORIZATION_BARRIER_PREPARE_UNCERTAIN',
                    outcome: 'uncertain',
                });
            }
        });
        const db: any = {
            user: batchUserClient((userId) => state({
                id: userId,
                email: `${userId}@example.com`,
            })),
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-c', 'user-b', 'user-a']);
                return { changedUserIds: ['user-a', 'user-b', 'user-c'], value: true };
            },
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
        });

        expect(barrierMocks.prepare.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-b', 'user-c']);
        expect(barrierMocks.finalize.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-b', 'user-c']);
    });

    it('preserves a known foreign gate while reconciling other prepared users', async () => {
        barrierMocks.prepare.mockImplementation(async (_companyId: string, userId: string) => {
            if (userId === 'user-b') {
                throw Object.assign(new Error('authorization barrier already blocked'), {
                    code: 'AUTHORIZATION_BARRIER_PREPARE_CONFLICT',
                    outcome: 'conflict',
                });
            }
        });
        const db: any = {
            user: batchUserClient((userId) => state({
                id: userId,
                email: `${userId}@example.com`,
            })),
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-a', 'user-b', 'user-c']);
                return { changedUserIds: ['user-a', 'user-b', 'user-c'], value: true };
            },
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
        });

        expect(barrierMocks.finalize.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-c']);
    });

    it('freshly reconciles every user after a committed transaction loses its acknowledgement', async () => {
        const oldRows = new Map([
            ['user-a', state({ id: 'user-a', email: 'a@example.com' })],
            ['user-b', state({ id: 'user-b', email: 'b@example.com' })],
        ]);
        const rows = new Map(oldRows);
        let transactionFinished = false;
        const reader = vi.fn(async (_db: unknown, _companyId: string, userIds: string[]) => (
            new Map(userIds.map((userId) => {
                const row = rows.get(userId)!;
                return [
                    userId,
                    `${transactionFinished ? 'fresh' : 'tx'}:${buildUserAuthorizationVersion(row as any)}`,
                ];
            }))
        ));
        const db: any = {
            user: { findFirst: vi.fn(), findMany: vi.fn() },
            $transaction: vi.fn(async (callback) => {
                await callback(db);
                transactionFinished = true;
                throw new Error('commit acknowledgement lost');
            }),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-a', 'user-b']);
                rows.set('user-a', state({
                    id: 'user-a', email: 'a@example.com', role: 'MANAGER',
                }));
                rows.set('user-b', state({
                    id: 'user-b', email: 'b@example.com', role: 'VIEWER',
                }));
                return { changedUserIds: ['user-a', 'user-b'], value: true };
            },
            { readCurrentVersions: reader },
        )).rejects.toThrow('commit acknowledgement lost');

        expect(reader).toHaveBeenCalledTimes(2);
        expect(barrierMocks.finalize.mock.calls.map((call) => call[3]))
            .toEqual([
                `fresh:${buildUserAuthorizationVersion(rows.get('user-a') as any)}`,
                `fresh:${buildUserAuthorizationVersion(rows.get('user-b') as any)}`,
            ]);
        expect(barrierMocks.finalize.mock.calls.map((call) => call[3]))
            .not.toContain(`tx:${buildUserAuthorizationVersion(oldRows.get('user-a') as any)}`);
    });

    it('settles every reconciliation when one fresh read is unresolved', async () => {
        let transactionFinished = false;
        const reader = vi.fn(async (_db: unknown, _companyId: string, userIds: string[]) => (
            new Map(userIds
                .filter((userId) => !transactionFinished || userId !== 'user-b')
                .map((userId) => [
                    userId,
                    buildUserAuthorizationVersion(state({
                        id: userId,
                        email: `${userId}@example.com`,
                    }) as any),
                ]))
        ));
        const db: any = {
            user: { findFirst: vi.fn(), findMany: vi.fn() },
            $transaction: vi.fn(async (callback) => {
                await callback(db);
                transactionFinished = true;
                throw new Error('commit acknowledgement lost');
            }),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-a', 'user-b', 'user-c']);
                return { changedUserIds: ['user-a', 'user-b', 'user-c'], value: true };
            },
            { readCurrentVersions: reader },
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_MUTATION_OUTCOME_UNRESOLVED',
        });

        expect(barrierMocks.finalize.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-c']);
    });

    it('settles every reconciliation when one nonce finalization fails', async () => {
        let transactionFinished = false;
        barrierMocks.finalize.mockImplementation(async (
            _companyId: string,
            userId: string,
        ) => {
            if (transactionFinished && userId === 'user-b') {
                throw new Error('barrier changed concurrently');
            }
        });
        const db: any = {
            user: batchUserClient((userId) => state({
                id: userId,
                email: `${userId}@example.com`,
            })),
            $transaction: vi.fn(async (callback) => {
                await callback(db);
                transactionFinished = true;
                throw new Error('commit acknowledgement lost');
            }),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-a', 'user-b', 'user-c']);
                return { changedUserIds: ['user-a', 'user-b', 'user-c'], value: true };
            },
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_RECONCILIATION_FAILED',
        });

        expect(barrierMocks.finalize.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-b', 'user-c']);
    });

    it('settles every finalization and leaves the failed user blocked', async () => {
        barrierMocks.finalize.mockImplementation(async (
            _companyId: string,
            userId: string,
        ) => {
            if (userId === 'user-b') throw new Error('redis unavailable');
        });
        const db: any = {
            user: batchUserClient((userId) => state({
                id: userId,
                email: `${userId}@example.com`,
            })),
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-c', 'user-b', 'user-a']);
                return { changedUserIds: ['user-a', 'user-b', 'user-c'], value: true };
            },
        )).rejects.toMatchObject({
            statusCode: 503,
            code: 'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
        });

        expect(barrierMocks.finalize.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-b', 'user-c']);
    });

    it('bulk-reads fingerprints once and bounds Redis concurrency for a large user set', async () => {
        const userIds = Array.from({ length: 100 }, (_, index) => `user-${String(index).padStart(3, '0')}`);
        let activePreparations = 0;
        let maxActivePreparations = 0;
        let activeFinalizations = 0;
        let maxActiveFinalizations = 0;
        barrierMocks.prepare.mockImplementation(async () => {
            activePreparations += 1;
            maxActivePreparations = Math.max(maxActivePreparations, activePreparations);
            await new Promise((resolve) => setTimeout(resolve, 1));
            activePreparations -= 1;
        });
        barrierMocks.finalize.mockImplementation(async () => {
            activeFinalizations += 1;
            maxActiveFinalizations = Math.max(maxActiveFinalizations, activeFinalizations);
            await new Promise((resolve) => setTimeout(resolve, 1));
            activeFinalizations -= 1;
        });
        const findMany = vi.fn(async ({ where }: any) => where.id.in.map((id: string) => state({
            id,
            email: `${id}@example.com`,
        })));
        const db: any = {
            user: { findFirst: vi.fn(), findMany },
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers([...userIds].reverse());
                return { changedUserIds: userIds, value: true };
            },
        )).resolves.toBe(true);

        expect(findMany).toHaveBeenCalledOnce();
        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                companyId: 'company-1',
                id: { in: userIds },
                _includeDeleted: true,
            },
            orderBy: { id: 'asc' },
        }));
        expect(barrierMocks.prepare).toHaveBeenCalledTimes(userIds.length);
        expect(barrierMocks.finalize).toHaveBeenCalledTimes(userIds.length);
        expect(maxActivePreparations).toBeLessThanOrEqual(16);
        expect(maxActiveFinalizations).toBeLessThanOrEqual(16);
    });

    it('rejects a prepared/changed set mismatch and reconciles every owned barrier', async () => {
        const db: any = {
            user: batchUserClient((userId) => state({
                id: userId,
                email: `${userId}@example.com`,
            })),
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async (_tx, beginBarriers) => {
                await beginBarriers(['user-a', 'user-b']);
                return { changedUserIds: ['user-a'], value: true };
            },
        )).rejects.toThrow('Authorization barrier user set changed during mutation');
        expect(barrierMocks.finalize.mock.calls.map((call) => call[1]))
            .toEqual(['user-a', 'user-b']);
    });

    it('supports zero-user mutations without preparing a barrier', async () => {
        const db: any = {
            user: { findFirst: vi.fn() },
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async () => ({ changedUserIds: [], value: 'no affected users' }),
        )).resolves.toBe('no affected users');
        expect(barrierMocks.prepare).not.toHaveBeenCalled();
        expect(barrierMocks.finalize).not.toHaveBeenCalled();
    });

    it('forwards explicit interactive transaction options for long-running batch mutations', async () => {
        const db: any = {
            user: { findFirst: vi.fn() },
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async () => ({ changedUserIds: [], value: 'cleared' }),
            { transactionOptions: { maxWait: 4_000, timeout: 30_000 } },
        )).resolves.toBe('cleared');

        expect(db.$transaction).toHaveBeenCalledWith(
            expect.any(Function),
            { maxWait: 4_000, timeout: 30_000 },
        );
    });

    it('rejects a non-empty changed set when no barrier was prepared', async () => {
        const db: any = {
            user: { findFirst: vi.fn() },
            $transaction: vi.fn(async (callback) => callback(db)),
        };

        await expect(runUsersAuthorizationMutation(
            db,
            'company-1',
            async () => ({ changedUserIds: ['user-a'], value: true }),
        )).rejects.toThrow('Authorization mutation omitted its barriers');
        expect(barrierMocks.prepare).not.toHaveBeenCalled();
    });
});
