import { ExpressAdapter } from '@bull-board/express';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { Express, Request, Response, NextFunction } from 'express';
import { queues, getQueueHealth, QueueHealth, isRedisAvailable } from '../queues';
import { getWorkersHealth, WorkerHealth } from '../workers';
import { requireRole } from '../middleware/requireRole';
import logger from '../config/logger';

// Bull Board server adapter
let serverAdapter: ExpressAdapter | null = null;

/**
 * Setup Bull Board for queue monitoring
 * Mounts at /admin/queues
 */
export function setupBullBoard(app: Express): void {
    if (!isRedisAvailable() || !queues) {
        logger.info('Bull Board skipped — Redis not available');
        return;
    }

    try {
        // Create Bull Board adapters for all queues
        const queueAdapters = Object.values(queues).map(
            queue => new BullMQAdapter(queue)
        );

        // Create server adapter
        serverAdapter = new ExpressAdapter();
        serverAdapter.setBasePath('/admin/queues');

        // Create Bull Board instance
        createBullBoard({
            queues: queueAdapters,
            serverAdapter,
            options: {
                uiConfig: {
                    boardTitle: 'Neryth CMMS Job Queue',
                    boardLogo: {
                        path: 'https://neryth.io/logo.svg',
                        width: '100px',
                        height: 'auto',
                    },
                    miscLinks: [
                        { text: 'Neryth Dashboard', url: '/' },
                        { text: 'API Documentation', url: '/api/docs' },
                    ],
                },
            },
        });

        // Mount Bull Board with admin role protection
        app.use(
            '/admin/queues',
            requireRole('ADMIN'),
            serverAdapter.getRouter()
        );

        logger.info('Bull Board mounted at /admin/queues');

    } catch (error) {
        logger.error('Failed to setup Bull Board', { error });
        // Don't crash the app, just log the error
    }
}

/**
 * Health check endpoint for queues and workers
 * GET /api/health/queues
 */
export async function getQueueHealthEndpoint(req: Request, res: Response): Promise<void> {
    if (!isRedisAvailable()) {
        res.json({
            status: 'disabled',
            message: 'Redis not available — async job processing is disabled',
            timestamp: new Date().toISOString(),
            queues: [],
            workers: [],
        });
        return;
    }

    try {
        const queueHealth = await getQueueHealth();
        const workerHealth = await getWorkersHealth();

        const overallStatus = determineOverallStatus(queueHealth, workerHealth);

        res.json({
            status: overallStatus,
            timestamp: new Date().toISOString(),
            queues: queueHealth,
            workers: workerHealth,
        });
    } catch (error) {
        logger.error('Failed to get queue health', { error });
        res.status(500).json({
            status: 'error',
            error: 'Failed to retrieve queue health',
            timestamp: new Date().toISOString(),
        });
    }
}

/**
 * Determine overall system health based on queues and workers
 */
function determineOverallStatus(
    queueHealth: QueueHealth[],
    workerHealth: WorkerHealth[]
): 'healthy' | 'degraded' | 'unhealthy' {
    const failedJobs = queueHealth.reduce((sum, q) => sum + q.jobCounts.failed, 0);
    const waitingJobs = queueHealth.reduce((sum, q) => sum + q.jobCounts.waiting, 0);
    const activeJobs = queueHealth.reduce((sum, q) => sum + q.jobCounts.active, 0);

    const nonRunningWorkers = workerHealth.filter(w => !w.isRunning).length;

    // Unhealthy: critical failures
    if (nonRunningWorkers > 0 || failedJobs > 100) {
        return 'unhealthy';
    }

    // Degraded: some issues but functional
    if (failedJobs > 10 || waitingJobs > 1000) {
        return 'degraded';
    }

    return 'healthy';
}

/**
 * Retry failed jobs endpoint
 * POST /api/admin/queues/:queueName/retry-failed
 */
export async function retryFailedJobs(req: Request, res: Response): Promise<void> {
    const { queueName } = req.params;
    const count = parseInt(req.query.count as string) || 10;

    try {
        const queue = queues[queueName as keyof typeof queues];

        if (!queue) {
            res.status(404).json({ error: `Queue ${queueName} not found` });
            return;
        }

        // Get failed jobs
        const failedJobs = await queue.getFailed(0, count);

        if (failedJobs.length === 0) {
            res.json({
                success: true,
                message: 'No failed jobs to retry',
                retried: 0,
            });
            return;
        }

        // Retry jobs
        const retryPromises = failedJobs.map(job => job.retry());
        const results = await Promise.allSettled(retryPromises);

        const successful = results.filter(r => r.status === 'fulfilled').length;
        const failed = results.filter(r => r.status === 'rejected').length;

        logger.info('Retried failed jobs', {
            queueName,
            attempted: failedJobs.length,
            successful,
            failed,
            requestedBy: req.user?.id,
        });

        res.json({
            success: true,
            retried: successful,
            failedToRetry: failed,
            totalFailed: failedJobs.length,
        });

    } catch (error) {
        logger.error('Failed to retry jobs', { queueName, error });
        res.status(500).json({
            error: 'Failed to retry jobs',
            details: error instanceof Error ? error.message : 'Unknown error',
        });
    }
}

/**
 * Clean completed jobs endpoint
 * POST /api/admin/queues/:queueName/clean-completed
 */
export async function cleanCompletedJobs(req: Request, res: Response): Promise<void> {
    const { queueName } = req.params;
    const olderThan = parseInt(req.query.olderThan as string) || 24; // hours

    try {
        const queue = queues[queueName as keyof typeof queues];

        if (!queue) {
            res.status(404).json({ error: `Queue ${queueName} not found` });
            return;
        }

        const gracePeriod = olderThan * 60 * 60 * 1000; // Convert to milliseconds
        const cleaned = await queue.clean(gracePeriod, 1000, 'completed');

        logger.info('Cleaned completed jobs', {
            queueName,
            cleaned: cleaned.length,
            olderThanHours: olderThan,
            requestedBy: req.user?.id,
        });

        res.json({
            success: true,
            cleaned: cleaned.length,
            olderThanHours: olderThan,
        });

    } catch (error) {
        logger.error('Failed to clean jobs', { queueName, error });
        res.status(500).json({
            error: 'Failed to clean jobs',
            details: error instanceof Error ? error.message : 'Unknown error',
        });
    }
}

/**
 * Pause queue endpoint
 * POST /api/admin/queues/:queueName/pause
 */
export async function pauseQueue(req: Request, res: Response): Promise<void> {
    const { queueName } = req.params;

    try {
        const queue = queues[queueName as keyof typeof queues];

        if (!queue) {
            res.status(404).json({ error: `Queue ${queueName} not found` });
            return;
        }

        await queue.pause();

        logger.info('Queue paused', { queueName, requestedBy: req.user?.id });

        res.json({
            success: true,
            message: `Queue ${queueName} paused`,
        });

    } catch (error) {
        logger.error('Failed to pause queue', { queueName, error });
        res.status(500).json({
            error: 'Failed to pause queue',
            details: error instanceof Error ? error.message : 'Unknown error',
        });
    }
}

/**
 * Resume queue endpoint
 * POST /api/admin/queues/:queueName/resume
 */
export async function resumeQueue(req: Request, res: Response): Promise<void> {
    const { queueName } = req.params;

    try {
        const queue = queues[queueName as keyof typeof queues];

        if (!queue) {
            res.status(404).json({ error: `Queue ${queueName} not found` });
            return;
        }

        await queue.resume();

        logger.info('Queue resumed', { queueName, requestedBy: req.user?.id });

        res.json({
            success: true,
            message: `Queue ${queueName} resumed`,
        });

    } catch (error) {
        logger.error('Failed to resume queue', { queueName, error });
        res.status(500).json({
            error: 'Failed to resume queue',
            details: error instanceof Error ? error.message : 'Unknown error',
        });
    }
}

/**
 * Get job details endpoint
 * GET /api/admin/queues/:queueName/jobs/:jobId
 */
export async function getJobDetails(req: Request, res: Response): Promise<void> {
    const { queueName, jobId } = req.params;

    try {
        const queue = queues[queueName as keyof typeof queues];

        if (!queue) {
            res.status(404).json({ error: `Queue ${queueName} not found` });
            return;
        }

        const job = await queue.getJob(jobId);

        if (!job) {
            res.status(404).json({ error: 'Job not found' });
            return;
        }

        // Get job state
        const state = await job.getState();

        res.json({
            id: job.id,
            name: job.name,
            data: job.data,
            opts: job.opts,
            progress: job.progress,
            attemptsMade: job.attemptsMade,
            failedReason: job.failedReason,
            stacktrace: job.stacktrace,
            returnvalue: job.returnvalue,
            state,
            timestamp: job.timestamp,
            processedOn: job.processedOn,
            finishedOn: job.finishedOn,
        });

    } catch (error) {
        logger.error('Failed to get job details', { queueName, jobId, error });
        res.status(500).json({
            error: 'Failed to get job details',
            details: error instanceof Error ? error.message : 'Unknown error',
        });
    }
}

/**
 * Mount all Bull Board and queue management routes
 */
export function mountBullBoardRoutes(app: Express): void {
    // Setup the Bull Board UI
    setupBullBoard(app);

    // Health check endpoint (authenticated - managers and above)
    app.get('/api/health/queues', requireRole('MANAGER'), getQueueHealthEndpoint);

    // Admin queue management endpoints (admin and above)
    app.post('/api/admin/queues/:queueName/retry-failed', requireRole('ADMIN'), retryFailedJobs);
    app.post('/api/admin/queues/:queueName/clean-completed', requireRole('ADMIN'), cleanCompletedJobs);
    app.post('/api/admin/queues/:queueName/pause', requireRole('ADMIN'), pauseQueue);
    app.post('/api/admin/queues/:queueName/resume', requireRole('ADMIN'), resumeQueue);
    app.get('/api/admin/queues/:queueName/jobs/:jobId', requireRole('ADMIN'), getJobDetails);

    logger.info('Bull Board API routes mounted');
}

// Export for testing
export {
    serverAdapter,
    determineOverallStatus,
};
