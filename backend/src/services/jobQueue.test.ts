import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const boss = {
        on: vi.fn(),
        start: vi.fn().mockResolvedValue(undefined),
        createQueue: vi.fn().mockResolvedValue(undefined),
        updateQueue: vi.fn().mockResolvedValue(undefined),
        work: vi.fn().mockResolvedValue(undefined),
        schedule: vi.fn().mockResolvedValue(undefined),
        send: vi.fn().mockResolvedValue('job-1'),
        stop: vi.fn().mockResolvedValue(undefined),
    };
    return {
        boss,
        PgBoss: vi.fn(function () { return boss; }),
        config: { databaseUrl: 'postgres://test' },
        queryRaw: vi.fn().mockResolvedValue([{ exists: true }]),
        drainNotificationOutbox: vi.fn().mockResolvedValue({ processed: 0 }),
        checkMaintenanceNotifications: vi.fn().mockResolvedValue(undefined),
        generatePlannedWorkOrders: vi.fn().mockResolvedValue(undefined),
        registerWebhookWorker: vi.fn().mockResolvedValue(undefined),
        runSendGridDeliverabilityMonitor: vi.fn().mockResolvedValue({ metrics: { transactionalEvents24h: 3 } }),
        runSendGridDailyEscalation: vi.fn().mockResolvedValue(undefined),
        setSendGridMonitorReady: vi.fn().mockResolvedValue(undefined),
        drainStorageDeletionOutbox: vi.fn().mockResolvedValue(undefined),
        drainSelfServiceVerificationCommands: vi.fn().mockResolvedValue({ claimed: 0, completed: 0, retried: 0, failed: 0 }),
        purgeExpiredErrorTrackingLogs: vi.fn().mockResolvedValue({ deleted: 0, batches: 0, complete: true }),
        runExpiryCheck: vi.fn().mockResolvedValue({ companies: 1, failedCompanies: 0 }),
        logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    };
});

vi.mock('pg-boss', () => ({ PgBoss: mocks.PgBoss }));
vi.mock('../config', () => ({ config: mocks.config }));
vi.mock('../config/database', () => ({ prisma: { $queryRaw: mocks.queryRaw } }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../utils/notifications', () => ({ checkMaintenanceNotifications: mocks.checkMaintenanceNotifications }));
vi.mock('../utils/workOrderScheduler', () => ({ generatePlannedWorkOrders: mocks.generatePlannedWorkOrders }));
vi.mock('./webhookService', () => ({ registerWebhookWorker: mocks.registerWebhookWorker }));
vi.mock('./notificationOutboxService', () => ({ drainNotificationOutbox: mocks.drainNotificationOutbox }));
vi.mock('./sendgridDeliverabilityMonitor', () => ({
    runSendGridDeliverabilityMonitor: mocks.runSendGridDeliverabilityMonitor,
    runSendGridDailyEscalation: mocks.runSendGridDailyEscalation,
    setSendGridMonitorReady: mocks.setSendGridMonitorReady,
}));
vi.mock('./storageDeletionOutboxService', () => ({
    drainStorageDeletionOutbox: mocks.drainStorageDeletionOutbox,
}));
vi.mock('./selfServiceVerificationCommandService', () => ({
    drainSelfServiceVerificationCommands: mocks.drainSelfServiceVerificationCommands,
}));
vi.mock('./errorTrackingRetentionService', () => ({
    purgeExpiredErrorTrackingLogs: mocks.purgeExpiredErrorTrackingLogs,
}));
vi.mock('./expiryReminderService', () => ({ runExpiryCheck: mocks.runExpiryCheck }));

import { enqueueJob, getJobQueueHealth, initJobQueue, JOBS, stopJobQueue } from './jobQueue';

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
        mocks.runSendGridDeliverabilityMonitor.mockResolvedValue({ metrics: { transactionalEvents24h: 3 } });
        mocks.setSendGridMonitorReady.mockResolvedValue(undefined);
        mocks.queryRaw.mockResolvedValue([{ exists: true }]);
    });

    it('lets pg-boss create its schema only when the deploy has not provisioned it', async () => {
        mocks.queryRaw.mockResolvedValueOnce([{ exists: false }]);
        await initJobQueue();
        await stopJobQueue();

        expect(mocks.PgBoss).toHaveBeenCalledWith({
            connectionString: 'postgres://test',
            schema: 'pgboss',
            createSchema: true,
        });
    });

    it('registers, schedules, executes, enqueues, and gracefully stops the outbox worker', async () => {
        await initJobQueue();

        // A provisioned schema must not trigger CREATE SCHEMA, which needs
        // database-level CREATE that the least-privilege app role lacks.
        expect(mocks.PgBoss).toHaveBeenCalledWith({
            connectionString: 'postgres://test',
            schema: 'pgboss',
            createSchema: false,
        });
        expect(mocks.setSendGridMonitorReady).toHaveBeenNthCalledWith(1, false);
        expect(mocks.setSendGridMonitorReady).toHaveBeenNthCalledWith(2, true);
        expect(mocks.runSendGridDeliverabilityMonitor).toHaveBeenCalledOnce();
        expect(mocks.runSendGridDeliverabilityMonitor.mock.invocationCallOrder[0])
            .toBeGreaterThan(Math.max(...mocks.boss.schedule.mock.invocationCallOrder));
        expect(mocks.boss.createQueue).toHaveBeenCalledWith(JOBS.PROCUREMENT_OUTBOX_DRAIN);
        expect(mocks.boss.work).toHaveBeenCalledWith(
            JOBS.PROCUREMENT_OUTBOX_DRAIN,
            { localConcurrency: 2 },
            expect.any(Function),
        );
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.PROCUREMENT_OUTBOX_DRAIN, '* * * * *', {}, { tz: 'UTC' });
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.SENDGRID_DELIVERABILITY_MONITOR, '*/5 * * * *', {}, { tz: 'UTC' });
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.SENDGRID_DAILY_ESCALATION, '0 7 * * *', {}, { tz: 'UTC' });
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.STORAGE_DELETION_RECONCILE, '* * * * *', {}, { tz: 'UTC' });
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.SELF_SERVICE_VERIFICATION_COMMANDS, '* * * * *', {}, { tz: 'UTC' });

        const monitorCall = mocks.boss.work.mock.calls.find((call: any[]) => call[0] === JOBS.SENDGRID_DELIVERABILITY_MONITOR);
        const dailyCall = mocks.boss.work.mock.calls.find((call: any[]) => call[0] === JOBS.SENDGRID_DAILY_ESCALATION);
        expect(monitorCall?.[1]).toEqual({ localConcurrency: 1 });
        expect(dailyCall?.[1]).toEqual({ localConcurrency: 1 });
        await monitorCall![2]();
        await dailyCall![2]();
        expect(mocks.runSendGridDeliverabilityMonitor).toHaveBeenCalledTimes(2);
        expect(mocks.setSendGridMonitorReady).toHaveBeenLastCalledWith(true);
        expect(mocks.runSendGridDailyEscalation).toHaveBeenCalledOnce();
        expect(mocks.logger.info).toHaveBeenCalledWith(
            'Job completed: SendGrid deliverability monitor',
            { metrics: { transactionalEvents24h: 3 } },
        );

        const storageDeletionCall = mocks.boss.work.mock.calls.find(
            (call: unknown[]) => call[0] === JOBS.STORAGE_DELETION_RECONCILE,
        );
        await storageDeletionCall![2]();
        expect(mocks.drainStorageDeletionOutbox).toHaveBeenCalledOnce();

        const verificationCommandCall = mocks.boss.work.mock.calls.find(
            (call: unknown[]) => call[0] === JOBS.SELF_SERVICE_VERIFICATION_COMMANDS,
        );
        await verificationCommandCall![2]();
        expect(mocks.drainSelfServiceVerificationCommands).toHaveBeenCalledOnce();

        expect(mocks.boss.createQueue).toHaveBeenCalledWith(JOBS.ERROR_TRACKING_RETENTION);
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.ERROR_TRACKING_RETENTION, '30 3 * * *', {}, { tz: 'UTC' });
        const retentionCall = mocks.boss.work.mock.calls.find(
            (call: unknown[]) => call[0] === JOBS.ERROR_TRACKING_RETENTION,
        );
        expect(retentionCall?.[1]).toEqual({ localConcurrency: 1 });
        await retentionCall![2]();
        expect(mocks.purgeExpiredErrorTrackingLogs).toHaveBeenCalledOnce();

        const expiryOptions = { expireInSeconds: 3600, retryLimit: 2, retryDelay: 900 };
        expect(mocks.boss.createQueue).toHaveBeenCalledWith(JOBS.CERTIFICATE_SURVEY_EXPIRY, expiryOptions);
        expect(mocks.boss.updateQueue).toHaveBeenCalledWith(JOBS.CERTIFICATE_SURVEY_EXPIRY, expiryOptions);
        expect(mocks.boss.updateQueue).toHaveBeenCalledTimes(1);
        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.CERTIFICATE_SURVEY_EXPIRY, '0 5 * * *', {}, { tz: 'UTC' });
        const expiryCall = mocks.boss.work.mock.calls.find(
            (call: unknown[]) => call[0] === JOBS.CERTIFICATE_SURVEY_EXPIRY,
        );
        expect(expiryCall?.[1]).toEqual({ localConcurrency: 1 });
        const signal = new AbortController().signal;
        await expiryCall![2]([{ data: {}, signal }]);
        expect(mocks.runExpiryCheck).toHaveBeenCalledWith(expect.any(Date), signal);
        mocks.runExpiryCheck.mockRejectedValueOnce(new Error('one tenant failed'));
        await expect(expiryCall![2]([{ data: {}, signal }])).rejects.toThrow('one tenant failed');
        expect(mocks.logger.error).toHaveBeenCalledWith('Job failed: certificate and survey expiry', expect.any(Object));

        const outboxCall = mocks.boss.work.mock.calls.find((call: any[]) => call[0] === JOBS.PROCUREMENT_OUTBOX_DRAIN);
        expect(outboxCall).toBeDefined();
        // pg-boss 12 hands workers a Job[] batch: every job's tenant is drained,
        // and the cron tick (no companyId) drains all tenants.
        const outboxHandler = outboxCall![2] as (jobs: Array<{ data?: { companyId?: string } }>) => Promise<void>;
        await outboxHandler([{ data: { companyId: 'company-1' } }, { data: { companyId: 'company-2' } }, { data: {} }]);
        expect(mocks.drainNotificationOutbox.mock.calls).toEqual([['company-1'], ['company-2'], [undefined]]);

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

    it('durably fails the invitation sender closed when queue initialization is incomplete', async () => {
        mocks.boss.schedule.mockRejectedValueOnce(new Error('schedule unavailable'));
        await initJobQueue();

        expect(mocks.boss.schedule).toHaveBeenCalledOnce();
        expect(mocks.runSendGridDeliverabilityMonitor).not.toHaveBeenCalled();
        expect(mocks.setSendGridMonitorReady).toHaveBeenNthCalledWith(1, false);
        expect(mocks.setSendGridMonitorReady).toHaveBeenNthCalledWith(2, false);
        expect(mocks.setSendGridMonitorReady).not.toHaveBeenCalledWith(true);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Failed to initialize pg-boss',
            expect.objectContaining({ error: expect.any(Error) }),
        );
        // The started instance is stopped so no worker or cron outlives the 'failed' state.
        expect(mocks.boss.stop).toHaveBeenCalledWith({ graceful: true, timeout: 10000 });
        mocks.queryRaw.mockResolvedValueOnce([]);
        await expect(getJobQueueHealth()).resolves.toMatchObject({ state: 'failed' });
    });

    it('keeps the queue running with the sender disabled when only the startup SendGrid evaluation fails', async () => {
        mocks.runSendGridDeliverabilityMonitor.mockRejectedValueOnce(new Error('lock timeout'));

        await initJobQueue();

        expect(mocks.boss.schedule).toHaveBeenCalledWith(JOBS.SENDGRID_DELIVERABILITY_MONITOR, '*/5 * * * *', {}, { tz: 'UTC' });
        expect(mocks.boss.stop).not.toHaveBeenCalled();
        expect(mocks.setSendGridMonitorReady).not.toHaveBeenCalledWith(true);
        expect(mocks.setSendGridMonitorReady).toHaveBeenLastCalledWith(false);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'SendGrid monitor failed at startup; sender stays disabled until the scheduled monitor recovers it',
            expect.objectContaining({ error: expect.any(Error) }),
        );
        mocks.queryRaw.mockResolvedValueOnce([]);
        await expect(getJobQueueHealth()).resolves.toMatchObject({ state: 'started' });

        // The scheduled monitor run is what re-enables the sender.
        const monitorCall = mocks.boss.work.mock.calls.find((call: unknown[]) => call[0] === JOBS.SENDGRID_DELIVERABILITY_MONITOR);
        await (monitorCall![2] as () => Promise<void>)();
        expect(mocks.setSendGridMonitorReady).toHaveBeenLastCalledWith(true);
    });

    it('still reports failed when stopping the partly started instance also fails', async () => {
        mocks.boss.schedule.mockRejectedValueOnce(new Error('schedule unavailable'));
        mocks.boss.stop.mockRejectedValueOnce(new Error('stop failed'));

        await initJobQueue();

        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Failed to stop partially started pg-boss',
            expect.objectContaining({ error: expect.any(Error) }),
        );
        mocks.queryRaw.mockResolvedValueOnce([]);
        await expect(getJobQueueHealth()).resolves.toMatchObject({ state: 'failed' });
    });

    it('reports a started queue with each scheduled job last success from pg-boss history', async () => {
        await initJobQueue();
        mocks.queryRaw.mockResolvedValueOnce([
            { name: JOBS.PROCUREMENT_OUTBOX_DRAIN, completedOn: new Date('2026-11-29T08:00:00.000Z') },
            { name: 'webhook-delivery', completedOn: new Date('2026-11-29T08:01:00.000Z') },
        ]);

        const health = await getJobQueueHealth();

        expect(health.state).toBe('started');
        expect(Object.keys(health.lastSuccessAt!)).toEqual(Object.values(JOBS));
        expect(health.lastSuccessAt![JOBS.PROCUREMENT_OUTBOX_DRAIN]).toBe('2026-11-29T08:00:00.000Z');
        expect(health.lastSuccessAt![JOBS.WORK_ORDER_GENERATION]).toBeNull();
    });

    it('keeps the queue state readable when pg-boss history cannot be queried', async () => {
        await initJobQueue();
        mocks.queryRaw.mockRejectedValueOnce(new Error('relation "pgboss.job" does not exist'));

        await expect(getJobQueueHealth()).resolves.toEqual({ state: 'started', lastSuccessAt: null });
        expect(mocks.logger.warn).toHaveBeenCalledWith('pg-boss job history unavailable', expect.any(Object));
    });

    it('durably fails the invitation sender closed when a scheduled monitor run fails', async () => {
        await initJobQueue();
        const monitorCall = mocks.boss.work.mock.calls.find(
            (call: any[]) => call[0] === JOBS.SENDGRID_DELIVERABILITY_MONITOR,
        );
        mocks.runSendGridDeliverabilityMonitor.mockRejectedValueOnce(new Error('monitor unavailable'));

        await expect(monitorCall![2]()).rejects.toThrow('monitor unavailable');
        expect(mocks.setSendGridMonitorReady).toHaveBeenLastCalledWith(false);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Job failed: SendGrid deliverability monitor',
            expect.objectContaining({ error: expect.any(Error) }),
        );
    });
});
