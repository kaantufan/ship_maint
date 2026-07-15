import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const boss = {
        on: vi.fn(),
        start: vi.fn().mockResolvedValue(undefined),
        createQueue: vi.fn().mockResolvedValue(undefined),
        work: vi.fn().mockResolvedValue(undefined),
        schedule: vi.fn().mockResolvedValue(undefined),
        send: vi.fn().mockResolvedValue('job-1'),
        stop: vi.fn().mockResolvedValue(undefined),
    };
    return {
        boss,
        PgBoss: vi.fn(() => boss),
        config: { databaseUrl: 'postgres://test' },
        drainNotificationOutbox: vi.fn().mockResolvedValue({ processed: 0 }),
        checkMaintenanceNotifications: vi.fn().mockResolvedValue(undefined),
        generatePlannedWorkOrders: vi.fn().mockResolvedValue(undefined),
        registerWebhookWorker: vi.fn().mockResolvedValue(undefined),
        logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    };
});

vi.mock('pg-boss', () => ({ PgBoss: mocks.PgBoss }));
vi.mock('../config', () => ({ config: mocks.config }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../utils/notifications', () => ({ checkMaintenanceNotifications: mocks.checkMaintenanceNotifications }));
vi.mock('../utils/workOrderScheduler', () => ({ generatePlannedWorkOrders: mocks.generatePlannedWorkOrders }));
vi.mock('./webhookService', () => ({ registerWebhookWorker: mocks.registerWebhookWorker }));
vi.mock('./notificationOutboxService', () => ({ drainNotificationOutbox: mocks.drainNotificationOutbox }));

import { enqueueJob, initJobQueue, JOBS, stopJobQueue } from './jobQueue';

describe('job queue procurement outbox worker', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.boss.start.mockResolvedValue(undefined);
        mocks.boss.createQueue.mockResolvedValue(undefined);
        mocks.boss.work.mockResolvedValue(undefined);
        mocks.boss.schedule.mockResolvedValue(undefined);
        mocks.boss.send.mockResolvedValue('job-1');
        mocks.boss.stop.mockResolvedValue(undefined);
        mocks.drainNotificationOutbox.mockResolvedValue({ processed: 0 });
    });

    it('registers, schedules, executes, enqueues, and gracefully stops the outbox worker', async () => {
        await initJobQueue();

        expect(mocks.PgBoss).toHaveBeenCalledWith({ connectionString: 'postgres://test', schema: 'pgboss' });
        expect(mocks.boss.createQueue).toHaveBeenCalledWith(JOBS.PROCUREMENT_OUTBOX_DRAIN);
        expect(mocks.boss.work).toHaveBeenCalledWith(
            JOBS.PROCUREMENT_OUTBOX_DRAIN,
            { localConcurrency: 2 },
            expect.any(Function),
        );
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.PROCUREMENT_OUTBOX_DRAIN, '* * * * *', {}, { tz: 'UTC' });

        const outboxCall = mocks.boss.work.mock.calls.find((call: any[]) => call[0] === JOBS.PROCUREMENT_OUTBOX_DRAIN);
        expect(outboxCall).toBeDefined();
        const outboxHandler = outboxCall![2] as (job: { data?: { companyId?: string } }) => Promise<void>;
        await outboxHandler({ data: { companyId: 'company-1' } });
        expect(mocks.drainNotificationOutbox).toHaveBeenCalledWith('company-1');

        await expect(enqueueJob(JOBS.PROCUREMENT_OUTBOX_DRAIN, { companyId: 'company-1' }, {
            priority: 5,
            retryLimit: 3,
            startAfter: new Date('2026-07-15T08:00:00.000Z'),
        })).resolves.toBe('job-1');
        expect(mocks.boss.send).toHaveBeenCalledWith(JOBS.PROCUREMENT_OUTBOX_DRAIN, { companyId: 'company-1' }, expect.objectContaining({
            priority: 5,
            retryLimit: 3,
            startAfter: '2026-07-15T08:00:00.000Z',
        }));

        await stopJobQueue();
        expect(mocks.boss.stop).toHaveBeenCalledWith({ graceful: true, timeout: 10000 });
    });
});
