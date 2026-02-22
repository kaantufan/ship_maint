import { PgBoss } from 'pg-boss';
import { config } from '../config';
import logger from '../config/logger';
import { checkMaintenanceNotifications } from '../utils/notifications';
import { generatePlannedWorkOrders } from '../utils/workOrderScheduler';
import { checkCertificateExpiry, checkSurveyDue } from '../utils/certificateSurveyChecks';
import { registerWebhookWorker } from './webhookService';

let boss: PgBoss | null = null;

// Job names
const JOBS = {
    MAINTENANCE_NOTIFICATIONS: 'maintenance-notifications',
    WORK_ORDER_GENERATION: 'work-order-generation',
    CERTIFICATE_EXPIRY_CHECK: 'certificate-expiry-check',
    SURVEY_DUE_CHECK: 'survey-due-check',
} as const;

/**
 * Initialize pg-boss and register all job handlers.
 * Uses the same DATABASE_URL as Prisma — pg-boss creates its own schema.
 */
export async function initJobQueue(): Promise<void> {
    if (!config.databaseUrl) {
        logger.warn('DATABASE_URL not set — job queue disabled');
        return;
    }

    try {
        boss = new PgBoss({
            connectionString: config.databaseUrl,
            schema: 'pgboss',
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

    } catch (error) {
        logger.error('Failed to initialize pg-boss', { error });
        // Fallback: don't crash the app, just log the error
        // Jobs won't run but the API remains available
        boss = null;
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
    ];

    for (const queue of allQueues) {
        try {
            await boss.createQueue(queue);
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

    // Certificate expiry check
    await boss.work(JOBS.CERTIFICATE_EXPIRY_CHECK, { localConcurrency: 1 }, async () => {
        logger.info('Job running: certificate expiry check');
        try {
            await checkCertificateExpiry();
            logger.info('Job completed: certificate expiry check');
        } catch (error) {
            logger.error('Job failed: certificate expiry check', { error });
            throw error;
        }
    });

    // Survey due date check
    await boss.work(JOBS.SURVEY_DUE_CHECK, { localConcurrency: 1 }, async () => {
        logger.info('Job running: survey due date check');
        try {
            await checkSurveyDue();
            logger.info('Job completed: survey due date check');
        } catch (error) {
            logger.error('Job failed: survey due date check', { error });
            throw error;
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

    // Check certificate expiry daily at 06:00 UTC
    await boss.schedule(JOBS.CERTIFICATE_EXPIRY_CHECK, '0 6 * * *', {}, {
        tz: 'UTC',
    });

    // Check survey due dates daily at 06:00 UTC
    await boss.schedule(JOBS.SURVEY_DUE_CHECK, '5 6 * * *', {}, {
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
