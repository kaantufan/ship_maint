import { PgBoss } from 'pg-boss';
import { config } from '../config';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { checkMaintenanceNotifications } from '../utils/notifications';
import { generatePlannedWorkOrders } from '../utils/workOrderScheduler';
import { registerWebhookWorker } from './webhookService';
import { drainNotificationOutbox } from './notificationOutboxService';
import {
    runSendGridDailyEscalation,
    runSendGridDeliverabilityMonitor,
    setSendGridMonitorReady,
} from './sendgridDeliverabilityMonitor';
import { drainStorageDeletionOutbox } from './storageDeletionOutboxService';
import { runSubscriptionLifecycleReconciliation } from '../workers/subscriptionLifecycleWorker';
import { drainSelfServiceVerificationCommands } from './selfServiceVerificationCommandService';
import { purgeExpiredErrorTrackingLogs } from './errorTrackingRetentionService';
import { runExpiryCheck } from './expiryReminderService';

let boss: PgBoss | null = null;

// A failed start is logged and swallowed so the API stays up; this keeps it visible.
type JobQueueState = 'disabled' | 'starting' | 'started' | 'failed';
let queueState: JobQueueState = 'disabled';

// Job names
const JOBS = {
    MAINTENANCE_NOTIFICATIONS: 'maintenance-notifications',
    WORK_ORDER_GENERATION: 'work-order-generation',
    PROCUREMENT_OUTBOX_DRAIN: 'procurement-outbox-drain',
    SENDGRID_DELIVERABILITY_MONITOR: 'sendgrid-deliverability-monitor',
    SENDGRID_DAILY_ESCALATION: 'sendgrid-daily-escalation',
    STORAGE_DELETION_RECONCILE: 'storage-deletion-reconcile',
    SUBSCRIPTION_LIFECYCLE_RECONCILE: 'subscription-lifecycle-reconcile',
    SELF_SERVICE_VERIFICATION_COMMANDS: 'self-service-verification-commands',
    ERROR_TRACKING_RETENTION: 'error-tracking-retention',
    CERTIFICATE_SURVEY_EXPIRY: 'certificate-survey-expiry',
} as const;

/**
 * Queues that need more than pg-boss's defaults (15 min active limit, 2 retries, no delay).
 * The expiry check walks every tenant: give it an hour, and space its retries so a retry
 * never starts while a timed-out run is still stopping.
 */
const QUEUE_OPTIONS: Partial<Record<string, { expireInSeconds: number; retryLimit: number; retryDelay: number }>> = {
    [JOBS.CERTIFICATE_SURVEY_EXPIRY]: { expireInSeconds: 3600, retryLimit: 2, retryDelay: 900 },
};

/**
 * Initialize pg-boss and register all job handlers.
 * Uses the same DATABASE_URL as Prisma — pg-boss creates its own schema.
 */
export async function initJobQueue(): Promise<void> {
    if (!config.databaseUrl) {
        logger.warn('DATABASE_URL not set — job queue disabled');
        return;
    }

    queueState = 'starting';
    try {
        // Close an already-enabled sender before any partial queue startup.
        await setSendGridMonitorReady(false);
        // Deploys create the pgboss schema as the database owner and grant the
        // least-privilege app role CREATE only inside it. pg-boss's own
        // CREATE SCHEMA IF NOT EXISTS also needs database-level CREATE, which
        // that role deliberately lacks, so only let pg-boss create a missing one.
        const [pgBossSchema] = await prisma.$queryRaw<Array<{ exists: boolean }>>`
            SELECT to_regnamespace('pgboss') IS NOT NULL AS "exists"`;
        boss = new PgBoss({
            connectionString: config.databaseUrl,
            schema: 'pgboss',
            createSchema: !pgBossSchema?.exists,
        });

        // Error handling
        boss.on('error', (error: Error) => {
            logger.error('pg-boss error', { error });
        });

        // Start pg-boss
        await boss.start();
        logger.info('pg-boss job queue started');

        // Create queues first (required in pg-boss v10+)
        await createQueues();

        // Register job handlers
        await registerJobHandlers();

        // Register webhook delivery worker
        await registerWebhookWorker();

        // Schedule recurring jobs
        await scheduleRecurringJobs();
        queueState = 'started';

    } catch (error) {
        queueState = 'failed';
        // A partly started instance keeps its workers and cron running; stop it
        // so 'failed' is true and nothing is left that stopJobQueue cannot reach.
        if (boss) {
            try {
                await boss.stop({ graceful: true, timeout: 10000 });
            } catch (stopError) {
                logger.error('Failed to stop partially started pg-boss', { error: stopError });
            }
        }
        try {
            await setSendGridMonitorReady(false);
        } catch (stateError) {
            logger.error('Failed to persist SendGrid monitor fail-closed state', { error: stateError });
        }
        logger.error('Failed to initialize pg-boss', { error });
        // Fallback: don't crash the app, just log the error
        // Jobs won't run but the API remains available
        boss = null;
        return;
    }

    // Fail-closed bootstrap is deliberately last. The migration keeps the
    // sender disabled while workers/schedules initialize; only a completely
    // initialized queue plus a healthy monitor may enable first use. A failed
    // evaluation keeps the sender disabled but the queue running, so the
    // scheduled monitor job re-enables the sender once the provider is healthy.
    try {
        await runSendGridDeliverabilityMonitor();
        await setSendGridMonitorReady(true);
    } catch (error) {
        try {
            await setSendGridMonitorReady(false);
        } catch (stateError) {
            logger.error('Failed to persist SendGrid monitor fail-closed state', { error: stateError });
        }
        logger.error('SendGrid monitor failed at startup; sender stays disabled until the scheduled monitor recovers it', { error });
    }
}

/**
 * Create all queues before registering workers (required in pg-boss v10+).
 */
async function createQueues(): Promise<void> {
    if (!boss) return;

    const allQueues = [
        ...Object.values(JOBS),
        'webhook-delivery',
        'webhook-delivery-dead',
    ];

    for (const queue of allQueues) {
        try {
            const options = QUEUE_OPTIONS[queue];
            if (options) {
                await boss.createQueue(queue, options);
                // createQueue ignores options for a queue that already exists.
                await boss.updateQueue(queue, options);
            } else {
                await boss.createQueue(queue);
            }
        } catch (error: unknown) {
            // Queue already exists — safe to ignore
            if (error instanceof Error && error.message.includes('already exists')) {
                continue;
            }
            logger.warn(
                `Failed to create job queue "${queue}". This is non-critical and the application will continue running, but jobs targeting this queue will not be processed until the queue is created successfully. Check database connectivity, pg-boss schema, and database permissions for this queue.`,
                { error, queue }
            );
        }
    }

    logger.info('Job queues created', { queues: allQueues });
}

/**
 * Register all job handler functions.
 */
async function registerJobHandlers(): Promise<void> {
    if (!boss) return;

    // Maintenance notification check
    await boss.work(JOBS.MAINTENANCE_NOTIFICATIONS, { localConcurrency: 1 }, async () => {
        logger.info('Job running: maintenance notifications check');
        try {
            await checkMaintenanceNotifications();
            logger.info('Job completed: maintenance notifications check');
        } catch (error) {
            logger.error('Job failed: maintenance notifications check', { error });
            throw error; // pg-boss will retry
        }
    });

    // Work order generation
    await boss.work(JOBS.WORK_ORDER_GENERATION, { localConcurrency: 1 }, async () => {
        logger.info('Job running: work order generation');
        try {
            await generatePlannedWorkOrders();
            logger.info('Job completed: work order generation');
        } catch (error) {
            logger.error('Job failed: work order generation', { error });
            throw error; // pg-boss will retry
        }
    });

    // The DB outbox, not pg-boss, is the reliability boundary. This worker
    // merely wakes the lease-based processor; an unavailable queue is safe.
    // pg-boss passes a batch (Job[]); a job without companyId (the cron tick) drains every tenant.
    await boss.work<{ companyId?: string }>(JOBS.PROCUREMENT_OUTBOX_DRAIN, { localConcurrency: 2 }, async (jobs) => {
        for (const job of jobs) {
            const companyId = job.data?.companyId;
            try {
                await drainNotificationOutbox(companyId);
            } catch (error) {
                logger.error('Job failed: procurement outbox drain', { companyId, error });
                throw error;
            }
        }
    });

    await boss.work(JOBS.SENDGRID_DELIVERABILITY_MONITOR, { localConcurrency: 1 }, async () => {
        try {
            const evaluation = await runSendGridDeliverabilityMonitor();
            await setSendGridMonitorReady(true);
            logger.info('Job completed: SendGrid deliverability monitor', { metrics: evaluation.metrics });
        } catch (error) {
            try {
                await setSendGridMonitorReady(false);
            } catch (stateError) {
                logger.error('Failed to persist SendGrid monitor fail-closed state', { error: stateError });
            }
            logger.error('Job failed: SendGrid deliverability monitor', { error });
            throw error;
        }
    });

    await boss.work(JOBS.SENDGRID_DAILY_ESCALATION, { localConcurrency: 1 }, async () => {
        try {
            await runSendGridDailyEscalation();
        } catch (error) {
            logger.error('Job failed: SendGrid daily escalation', { error });
            throw error;
        }
    });

    await boss.work(JOBS.STORAGE_DELETION_RECONCILE, { localConcurrency: 1 }, async () => {
        await drainStorageDeletionOutbox();
    });

    await boss.work(JOBS.SUBSCRIPTION_LIFECYCLE_RECONCILE, { localConcurrency: 1 }, async () => {
        const result = await runSubscriptionLifecycleReconciliation();
        logger.info('Job completed: subscription lifecycle reconciliation', { result });
    });

    await boss.work(JOBS.SELF_SERVICE_VERIFICATION_COMMANDS, { localConcurrency: 1 }, async () => {
        const result = await drainSelfServiceVerificationCommands();
        logger.info('Job completed: self-service verification commands', { result });
    });

    await boss.work(JOBS.ERROR_TRACKING_RETENTION, { localConcurrency: 1 }, async () => {
        try {
            const result = await purgeExpiredErrorTrackingLogs();
            logger.info('Job completed: error tracking retention', { result });
        } catch (error) {
            logger.error('Job failed: error tracking retention', { error });
            throw error;
        }
    });

    await boss.work(JOBS.CERTIFICATE_SURVEY_EXPIRY, { localConcurrency: 1 }, async ([job]) => {
        try {
            // pg-boss aborts the signal when the hour runs out; the walk stops at the next tenant.
            const result = await runExpiryCheck(new Date(), job?.signal);
            logger.info('Job completed: certificate and survey expiry', { result });
        } catch (error) {
            logger.error('Job failed: certificate and survey expiry', { error });
            throw error; // pg-boss will retry; every step is idempotent
        }
    });

    logger.info('Job handlers registered', { jobs: Object.values(JOBS) });
}

/**
 * Schedule recurring jobs using pg-boss cron syntax.
 * pg-boss handles deduplication — safe to call on every server start.
 */
async function scheduleRecurringJobs(): Promise<void> {
    if (!boss) return;

    // Check maintenance notifications every 6 hours
    await boss.schedule(JOBS.MAINTENANCE_NOTIFICATIONS, '0 */6 * * *', {}, {
        tz: 'UTC',
    });

    // Generate planned work orders daily at 06:00 UTC
    await boss.schedule(JOBS.WORK_ORDER_GENERATION, '0 6 * * *', {}, {
        tz: 'UTC',
    });

    await boss.schedule(JOBS.PROCUREMENT_OUTBOX_DRAIN, '* * * * *', {}, {
        tz: 'UTC',
    });

    await boss.schedule(JOBS.SENDGRID_DELIVERABILITY_MONITOR, '*/5 * * * *', {}, {
        tz: 'UTC',
    });

    await boss.schedule(JOBS.SENDGRID_DAILY_ESCALATION, '0 7 * * *', {}, {
        tz: 'UTC',
    });

    await boss.schedule(JOBS.STORAGE_DELETION_RECONCILE, '* * * * *', {}, {
        tz: 'UTC',
    });

    await boss.schedule(JOBS.SUBSCRIPTION_LIFECYCLE_RECONCILE, '15 * * * *', {}, {
        tz: 'UTC',
    });

    await boss.schedule(JOBS.SELF_SERVICE_VERIFICATION_COMMANDS, '* * * * *', {}, {
        tz: 'UTC',
    });

    // Expire ErrorTrackingLog rows older than the retention window daily.
    await boss.schedule(JOBS.ERROR_TRACKING_RETENTION, '30 3 * * *', {}, {
        tz: 'UTC',
    });

    // Certificate and survey statuses and reminders daily at 05:00 UTC (08:00 in Turkey).
    await boss.schedule(JOBS.CERTIFICATE_SURVEY_EXPIRY, '0 5 * * *', {}, {
        tz: 'UTC',
    });

    logger.info('Recurring jobs scheduled');
}

/**
 * Enqueue a one-off job. Useful for triggering from API routes.
 */
export async function enqueueJob(
    jobName: string,
    data: Record<string, any> = {},
    options: { priority?: number; retryLimit?: number; startAfter?: Date } = {}
): Promise<string | null> {
    if (!boss) {
        logger.warn('Job queue not available, skipping enqueue', { jobName });
        return null;
    }

    const jobId = await boss.send(jobName, data, {
        priority: options.priority,
        retryLimit: options.retryLimit,
        startAfter: options.startAfter ? options.startAfter.toISOString() : undefined,
    });

    logger.info('Job enqueued', { jobName, jobId });
    return jobId;
}

/**
 * This process's queue state plus each scheduled job's last successful run.
 * Run times come from pg-boss's own job table (completed rows are kept 7 days),
 * so they survive restarts and stay readable after a failed start.
 */
export async function getJobQueueHealth(): Promise<{
    state: JobQueueState;
    lastSuccessAt: Record<string, string | null> | null;
}> {
    let lastSuccessAt: Record<string, string | null> | null = null;
    try {
        // @neryth/raw-sql-scope -- pg-boss's own platform job table, holds no tenant rows
        const rows = await prisma.$queryRaw<Array<{ name: string; completedOn: Date }>>`
            SELECT name, max(completed_on) AS "completedOn"
            FROM pgboss.job
            WHERE state = 'completed'
            GROUP BY name`;
        const byName = new Map(rows.map((row) => [row.name, row.completedOn.toISOString()]));
        lastSuccessAt = Object.fromEntries(Object.values(JOBS).map((name) => [name, byName.get(name) ?? null]));
    } catch (error) {
        logger.warn('pg-boss job history unavailable', { error });
    }
    return { state: queueState, lastSuccessAt };
}

/**
 * Graceful shutdown — stop accepting new jobs, wait for active ones.
 */
export async function stopJobQueue(): Promise<void> {
    if (!boss) return;
    try {
        await boss.stop({ graceful: true, timeout: 10000 });
        logger.info('pg-boss stopped gracefully');
    } catch (error) {
        logger.error('Error stopping pg-boss', { error });
    }
}

export { boss, JOBS };
