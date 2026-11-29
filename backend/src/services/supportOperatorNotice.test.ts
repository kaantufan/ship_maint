import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { companyId: string; eventType: string; payload: Record<string, string> };
type Where = { companyId?: string; eventType: string; payload?: { equals: string } };

/**
 * An in-memory outbox behind a mock transaction whose $executeRaw advisory lock
 * really serialises transactions, so interleaving is observable.
 */
const mocks = vi.hoisted(() => {
    const state = {
        rows: [] as Row[],
        chain: Promise.resolve(),
        calls: [] as string[],
        subscription: null as null | { planCode: string; status: string },
        companyPlan: 'free' as string | null,
        failCreate: false,
        lock: true,
    };
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const db = {
        $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
            let release: () => void = () => undefined;
            const tx = {
                $executeRaw: vi.fn(async () => {
                    state.calls.push('lock');
                    if (!state.lock) return 1;
                    const previous = state.chain;
                    state.chain = new Promise<void>((resolve) => { release = resolve; });
                    await previous;
                    return 1;
                }),
                notificationOutbox: {
                    count: vi.fn(async ({ where }: { where: Where }) => {
                        state.calls.push('count');
                        await tick();
                        return state.rows.filter((row) => row.eventType === where.eventType
                            && (!where.companyId || row.companyId === where.companyId)
                            && (!where.payload || row.payload.budget === where.payload.equals)).length;
                    }),
                    create: vi.fn(async ({ data }: { data: Row }) => {
                        if (state.failCreate) throw new Error('db down');
                        await tick();
                        state.rows.push(data);
                        return data;
                    }),
                },
                company: { findUnique: vi.fn(async () => ({ name: 'Acme Marine', plan: state.companyPlan })) },
                subscription: { findUnique: vi.fn(async () => state.subscription) },
            };
            try {
                return await callback(tx);
            } finally {
                release();
            }
        }),
    };
    return { state, db, logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } };
});
vi.mock('../config/database', () => ({ prisma: mocks.db }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import { queueSupportThreadOperatorNotice, SUPPORT_NOTICE_SHARED_LIMIT } from './supportOperatorNotice';

const thread = (id: string, companyId = 'company-1') => ({ id, companyId, createdAt: new Date('2026-11-29T09:00:00.000Z') });

describe('queueSupportThreadOperatorNotice', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.assign(mocks.state, { rows: [], chain: Promise.resolve(), calls: [], subscription: null, companyPlan: 'free', failCreate: false, lock: true });
    });

    it('queues one fixed-recipient operator mail with the tenant name, time and inbox link only, after taking the lock', async () => {
        await expect(queueSupportThreadOperatorNotice(thread('thread-1'))).resolves.toBe(true);

        expect(mocks.state.calls[0]).toBe('lock');
        expect(mocks.state.rows).toEqual([expect.objectContaining({
            companyId: 'company-1',
            domainEventId: 'support-thread:thread-1',
            eventType: 'SUPPORT_THREAD_OPERATOR_NOTICE',
            recipientId: null,
            recipientEmailSnapshot: 'support.neryth@gmail.com',
            channel: 'EMAIL',
            actionUrl: '/admin/support',
            payload: { companyName: 'Acme Marine', createdAt: '2026-11-29T09:00:00.000Z', budget: 'shared' },
            status: 'PENDING',
        })]);
    });

    it('two interleaved threads of one tenant produce one mail', async () => {
        const results = await Promise.all([queueSupportThreadOperatorNotice(thread('thread-1')), queueSupportThreadOperatorNotice(thread('thread-2'))]);

        expect(results.filter(Boolean)).toHaveLength(1);
        expect(mocks.state.rows).toHaveLength(1);
        expect(mocks.logger.info).toHaveBeenCalledWith('Support thread operator notice suppressed', expect.objectContaining({ companyId: 'company-1', limit: 'per-tenant-30m' }));
    });

    it('the interleaving test is meaningful: without the lock both would be queued', async () => {
        mocks.state.lock = false;
        await Promise.all([queueSupportThreadOperatorNotice(thread('thread-1')), queueSupportThreadOperatorNotice(thread('thread-2'))]);
        expect(mocks.state.rows).toHaveLength(2);
    });

    it('a burst of free tenants stops at the shared budget and logs every suppression', async () => {
        const burst = Array.from({ length: SUPPORT_NOTICE_SHARED_LIMIT + 5 }, (_, index) => queueSupportThreadOperatorNotice(thread(`thread-${index}`, `free-${index}`)));
        const results = await Promise.all(burst);

        expect(results.filter(Boolean)).toHaveLength(SUPPORT_NOTICE_SHARED_LIMIT);
        expect(mocks.logger.info.mock.calls.filter(([, meta]) => meta.limit === 'shared-free-10h')).toHaveLength(5);
    });

    it('a tenant on an operator-set plan neither uses nor depends on the shared budget', async () => {
        for (let index = 0; index < SUPPORT_NOTICE_SHARED_LIMIT; index += 1) await queueSupportThreadOperatorNotice(thread(`t-${index}`, `free-${index}`));
        mocks.state.subscription = { planCode: 'team', status: 'ACTIVE' };

        await expect(queueSupportThreadOperatorNotice(thread('paid-thread', 'paid-1'))).resolves.toBe(true);
        expect(mocks.state.rows.at(-1)?.payload.budget).toBe('plan');

        mocks.state.subscription = { planCode: 'team', status: 'EXPIRED' };
        await expect(queueSupportThreadOperatorNotice(thread('lapsed-thread', 'lapsed-1'))).resolves.toBe(false);
        mocks.state.subscription = { planCode: 'free', status: 'ACTIVE' };
        await expect(queueSupportThreadOperatorNotice(thread('free-thread', 'free-x'))).resolves.toBe(false);
    });

    it('without a Subscription row, Company.plan decides: hand-created paid tenants are not starved by free ones', async () => {
        for (let index = 0; index < SUPPORT_NOTICE_SHARED_LIMIT; index += 1) await queueSupportThreadOperatorNotice(thread(`t-${index}`, `free-${index}`));

        mocks.state.companyPlan = 'pro';
        await expect(queueSupportThreadOperatorNotice(thread('manual-thread', 'manual-1'))).resolves.toBe(true);
        expect(mocks.state.rows.at(-1)?.payload.budget).toBe('plan');

        mocks.state.companyPlan = 'free';
        await expect(queueSupportThreadOperatorNotice(thread('free-thread', 'free-y'))).resolves.toBe(false);
        mocks.state.companyPlan = null;
        await expect(queueSupportThreadOperatorNotice(thread('no-plan-thread', 'no-plan'))).resolves.toBe(false);
    });

    it('with a Subscription row, the subscription decides even if Company.plan says otherwise', async () => {
        for (let index = 0; index < SUPPORT_NOTICE_SHARED_LIMIT; index += 1) await queueSupportThreadOperatorNotice(thread(`t-${index}`, `free-${index}`));
        mocks.state.companyPlan = 'pro';
        mocks.state.subscription = { planCode: 'free', status: 'ACTIVE' };
        await expect(queueSupportThreadOperatorNotice(thread('sub-free', 'sub-free-1'))).resolves.toBe(false);
    });

    it('never fails the tenant request when the outbox is unavailable', async () => {
        mocks.state.failCreate = true;
        await expect(queueSupportThreadOperatorNotice(thread('thread-1'))).resolves.toBe(false);
        expect(mocks.logger.warn).toHaveBeenCalledWith('Support thread operator notice was not queued', expect.objectContaining({ threadId: 'thread-1' }));
    });
});
