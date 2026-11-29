import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    db: {
        notificationOutbox: { count: vi.fn(), create: vi.fn() },
        company: { findUnique: vi.fn() },
    },
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../config/database', () => ({ prisma: mocks.db }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import { queueSupportThreadOperatorNotice, SUPPORT_NOTICE_GLOBAL_LIMIT } from './supportOperatorNotice';

const thread = { id: 'thread-1', companyId: 'company-1', createdAt: new Date('2026-11-29T09:00:00.000Z') };

describe('queueSupportThreadOperatorNotice', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.db.notificationOutbox.count.mockResolvedValue(0);
        mocks.db.notificationOutbox.create.mockResolvedValue({ id: 'outbox-1' });
        mocks.db.company.findUnique.mockResolvedValue({ name: 'Acme Marine' });
    });

    it('queues one fixed-recipient operator mail with the tenant name, time and inbox link only', async () => {
        await expect(queueSupportThreadOperatorNotice(thread)).resolves.toBe(true);

        expect(mocks.db.notificationOutbox.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: 'company-1',
                domainEventId: 'support-thread:thread-1',
                eventType: 'SUPPORT_THREAD_OPERATOR_NOTICE',
                recipientId: null,
                recipientEmailSnapshot: 'support.neryth@gmail.com',
                channel: 'EMAIL',
                actionUrl: '/admin/support',
                payload: { companyName: 'Acme Marine', createdAt: '2026-11-29T09:00:00.000Z' },
                status: 'PENDING',
            }),
        });
    });

    it('sends at most one notice per tenant per window', async () => {
        mocks.db.notificationOutbox.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
        await expect(queueSupportThreadOperatorNotice(thread)).resolves.toBe(false);
        expect(mocks.db.notificationOutbox.count).toHaveBeenNthCalledWith(1, {
            where: expect.objectContaining({ companyId: 'company-1', recipientId: null, eventType: 'SUPPORT_THREAD_OPERATOR_NOTICE' }),
        });
        expect(mocks.db.notificationOutbox.create).not.toHaveBeenCalled();
    });

    it('caps notices across all tenants', async () => {
        mocks.db.notificationOutbox.count.mockResolvedValueOnce(0).mockResolvedValueOnce(SUPPORT_NOTICE_GLOBAL_LIMIT);
        await expect(queueSupportThreadOperatorNotice(thread)).resolves.toBe(false);
        expect(mocks.db.notificationOutbox.create).not.toHaveBeenCalled();
    });

    it('never fails the tenant request when the outbox is unavailable', async () => {
        mocks.db.notificationOutbox.create.mockRejectedValueOnce(new Error('db down'));
        await expect(queueSupportThreadOperatorNotice(thread)).resolves.toBe(false);
        expect(mocks.logger.warn).toHaveBeenCalledWith('Support thread operator notice was not queued', expect.objectContaining({ threadId: 'thread-1' }));
    });

    it('falls back to the tenant id when the company name is missing', async () => {
        mocks.db.company.findUnique.mockResolvedValueOnce(null);
        await queueSupportThreadOperatorNotice(thread);
        expect(mocks.db.notificationOutbox.create.mock.calls[0][0].data.payload.companyName).toBe('company-1');
    });
});
