import { Queue, QueueOptions, Job } from 'bullmq';
import Redis from 'ioredis';
import logger from '../config/logger';
import { safeEmailDomain, safeEmailErrorMetadata } from '../utils/emailSafety';

// Redis connection configuration
const redisConfig = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    db: parseInt(process.env.REDIS_DB || '0', 10),
    maxRetriesPerRequest: null, // Required for BullMQ
    enableReadyCheck: false,      // Required for BullMQ
};

// Track whether Redis is available
let redisAvailable = false;

// Redis connection options for BullMQ
export const queueConnection = {
    host: redisConfig.host,
    port: redisConfig.port,
    password: redisConfig.password,
    db: redisConfig.db,
};

/**
 * Check if Redis is reachable before creating persistent connections.
 * Returns true if Redis responds to PING, false otherwise.
 */
export async function checkRedisAvailability(): Promise<boolean> {
    return new Promise((resolve) => {
        const testConn = new Redis({
            ...redisConfig,
            lazyConnect: true,
            retryStrategy: () => null, // Don't retry — just fail fast
            connectTimeout: 3000,
        });

        testConn.connect()
            .then(() => testConn.ping())
            .then(() => {
                testConn.disconnect();
                redisAvailable = true;
                resolve(true);
            })
            .catch(() => {
                testConn.disconnect();
                redisAvailable = false;
                resolve(false);
            });
    });
}

export function isRedisAvailable(): boolean {
    return redisAvailable;
}

// Shared Redis connection — created lazily after availability check
let _redisConnection: Redis | null = null;

export function getRedisConnection(): Redis | null {
    return _redisConnection;
}

/**
 * Initialize Redis connection and queues. Call only after checkRedisAvailability() returns true.
 */
export function initializeRedisConnection(): void {
    if (!redisAvailable) return;

    _redisConnection = new Redis(redisConfig);

    _redisConnection.on('error', (err) => {
        logger.error('Redis connection error', { error: err.message });
    });

    _redisConnection.on('connect', () => {
        logger.info('Redis connected for BullMQ');
    });
}

// Use getRedisConnection() to access the connection safely

// ============================================
// Queue Names
// ============================================

export const QUEUE_NAMES = {
    DOCUMENT_PROCESSING: 'document-processing',
    PREDICTION_CALCULATION: 'prediction-calculation',
    EMAIL_NOTIFICATION: 'email-notification',
    PDF_GENERATION: 'pdf-generation',
} as const;

export type QueueName = typeof QUEUE_NAMES[keyof typeof QUEUE_NAMES];

// ============================================
// Job Data Types
// ============================================

export interface DocumentJobData {
    documentId: string;
    companyId: string;
    facilityId?: string;
    filePath: string;
    fileType: string;
    fileName: string;
    uploadedById: string;
    category?: string;
}

export type PredictionAlgorithm = 'mtbf' | 'weibull' | 'anomaly';

export interface PredictionJobData {
    partId: string;
    companyId: string;
    facilityId: string;
    algorithm: PredictionAlgorithm;
    triggeredBy?: string; // User ID or 'system'
}

export interface EmailJobData {
    to: string;
    templateName: string;
    templateData: Record<string, any>;
    subject?: string;
    priority?: 'high' | 'normal' | 'low';
    attachments?: Array<{
        filename: string;
        content: Buffer | string;
        contentType?: string;
    }>;
    metadata?: {
        companyId?: string;
        facilityId?: string;
        userId?: string;
        notificationId?: string;
    };
}

interface EmailQueueSubmissionResult {
    state?: 'accepted' | 'partially_accepted';
    acceptedRecipientCount?: number;
    rejectedRecipientCount?: number;
    messageId?: string;
}

export interface PDFJobData {
    reportType: 'work-order' | 'maintenance' | 'inventory' | 'custom';
    companyId: string;
    facilityId?: string;
    generatedBy: string;
    filters?: Record<string, any>;
    htmlContent?: string; // For custom HTML reports
    options?: {
        title?: string;
        companyName?: string;
        companyLogo?: string;
        format?: 'A4' | 'Letter';
        headerText?: string;
        footerText?: string;
    };
    storageConfig?: {
        saveToStorage: boolean;
        category?: string;
        fileName?: string;
    };
}

// Union type for all job data types
export type JobData = DocumentJobData | PredictionJobData | EmailJobData | PDFJobData;

// ============================================
// Queue Instances (lazily initialized)
// ============================================

const defaultQueueOptions: Partial<QueueOptions> = {
    defaultJobOptions: {
        attempts: 3,
        backoff: {
            type: 'exponential',
            delay: 5000, // 5 seconds base delay
        },
        removeOnComplete: {
            count: 100, // Keep last 100 completed jobs
        },
        removeOnFail: {
            count: 50, // Keep last 50 failed jobs for debugging
        },
    },
};

// Queues are created only when Redis is available
let documentQueue: Queue<DocumentJobData> | null = null;
let predictionQueue: Queue<PredictionJobData> | null = null;
let emailQueue: Queue<EmailJobData> | null = null;
let pdfQueue: Queue<PDFJobData> | null = null;
let queues: Record<QueueName, Queue<any>> | null = null;

/**
 * Initialize all BullMQ queues. Call only after Redis availability is confirmed.
 */
export function initializeQueues(): void {
    if (!redisAvailable) {
        logger.warn('Skipping queue initialization — Redis not available');
        return;
    }

    documentQueue = new Queue<DocumentJobData>(QUEUE_NAMES.DOCUMENT_PROCESSING, {
        ...defaultQueueOptions,
        connection: queueConnection,
        defaultJobOptions: {
            ...defaultQueueOptions.defaultJobOptions,
            attempts: 3,
            backoff: {
                type: 'exponential',
                delay: 10000,
            },
        },
    });

    predictionQueue = new Queue<PredictionJobData>(QUEUE_NAMES.PREDICTION_CALCULATION, {
        ...defaultQueueOptions,
        connection: queueConnection,
        defaultJobOptions: {
            ...defaultQueueOptions.defaultJobOptions,
            attempts: 2,
            backoff: {
                type: 'fixed',
                delay: 30000,
            },
        },
    });

    emailQueue = new Queue<EmailJobData>(QUEUE_NAMES.EMAIL_NOTIFICATION, {
        ...defaultQueueOptions,
        connection: queueConnection,
        defaultJobOptions: {
            ...defaultQueueOptions.defaultJobOptions,
            attempts: 5,
            backoff: {
                type: 'exponential',
                delay: 60000,
            },
        },
    });

    pdfQueue = new Queue<PDFJobData>(QUEUE_NAMES.PDF_GENERATION, {
        ...defaultQueueOptions,
        connection: queueConnection,
        defaultJobOptions: {
            ...defaultQueueOptions.defaultJobOptions,
            attempts: 2,
            backoff: {
                type: 'exponential',
                delay: 15000,
            },
        },
    });

    queues = {
        [QUEUE_NAMES.DOCUMENT_PROCESSING]: documentQueue,
        [QUEUE_NAMES.PREDICTION_CALCULATION]: predictionQueue,
        [QUEUE_NAMES.EMAIL_NOTIFICATION]: emailQueue,
        [QUEUE_NAMES.PDF_GENERATION]: pdfQueue,
    };

    // Setup queue event listeners
    setupQueueEvents();

    logger.info('BullMQ queues initialized successfully');
}

export { documentQueue, predictionQueue, emailQueue, pdfQueue, queues };

// ============================================
// Job Scheduling Helpers
// ============================================

/**
 * A completed/failed BullMQ job remains retained for diagnostics. Reusing a
 * static `doc-<id>` would make later repair/re-embed requests look queued while
 * BullMQ deduplicates them against that terminal job. Remove only terminal
 * generations before reusing the stable id; active generations stay deduped.
 */
export async function enqueueDocumentProcessing(
    queue: Queue<DocumentJobData>,
    data: DocumentJobData,
    options?: { delay?: number; priority?: number; jobId?: string },
): Promise<Job<DocumentJobData>> {
    const jobId = options?.jobId || `doc-${data.documentId}`;
    const existing = await queue.getJob(jobId);
    if (existing) {
        let state = 'unknown';
        try {
            state = await existing.getState();
        } catch {
            // A concurrent scheduler may have removed the terminal row between
            // getJob and getState. Fall through to idempotent remove/re-add.
        }
        const activeStates = new Set([
            'active',
            'waiting',
            'delayed',
            'prioritized',
            'waiting-children',
            'paused',
        ]);
        if (activeStates.has(state)) {
            return existing;
        }

        try {
            await existing.remove();
        } catch (error) {
            logger.debug('Terminal document job was already removed', {
                documentId: data.documentId,
                jobId,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    return queue.add('process-document', data, {
        delay: options?.delay,
        priority: options?.priority,
        jobId,
    });
}

export async function scheduleDocumentProcessing(
    data: DocumentJobData,
    options?: { delay?: number; priority?: number; jobId?: string }
): Promise<Job<DocumentJobData> | null> {
    if (!documentQueue) {
        logger.warn('Document queue not available — Redis is offline. Job skipped.');
        return null;
    }
    return enqueueDocumentProcessing(documentQueue, data, options);
}

export async function schedulePrediction(
    data: PredictionJobData,
    options?: { delay?: number; priority?: number; jobId?: string }
): Promise<Job<PredictionJobData> | null> {
    if (!predictionQueue) {
        logger.warn('Prediction queue not available — Redis is offline. Job skipped.');
        return null;
    }
    return predictionQueue.add('generate-prediction', data, {
        delay: options?.delay,
        priority: options?.priority,
        jobId: options?.jobId || `pred-${data.partId}-${Date.now()}`,
    });
}

export async function scheduleEmail(
    data: EmailJobData,
    options?: { delay?: number; priority?: number; jobId?: string }
): Promise<Job<EmailJobData> | null> {
    if (!emailQueue) {
        logger.warn('Email queue not available — Redis is offline. Job skipped.');
        return null;
    }
    const priority = data.priority === 'high' ? 1 : data.priority === 'low' ? 10 : 5;
    return emailQueue.add('send-email', data, {
        delay: options?.delay,
        priority: options?.priority ?? priority,
        jobId: options?.jobId || `email-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    });
}

export async function schedulePDFGeneration(
    data: PDFJobData,
    options?: { delay?: number; priority?: number; jobId?: string }
): Promise<Job<PDFJobData> | null> {
    if (!pdfQueue) {
        logger.warn('PDF queue not available — Redis is offline. Job skipped.');
        return null;
    }
    return pdfQueue.add('generate-pdf', data, {
        delay: options?.delay,
        priority: options?.priority,
        jobId: options?.jobId || `pdf-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    });
}

// ============================================
// Queue Health & Stats
// ============================================

export interface QueueHealth {
    name: string;
    isReady: boolean;
    jobCounts: {
        waiting: number;
        active: number;
        completed: number;
        failed: number;
        delayed: number;
        paused: number;
    };
}

export async function getQueueHealth(): Promise<QueueHealth[]> {
    if (!queues) return [];
    const results: QueueHealth[] = [];

    for (const [name, queue] of Object.entries(queues)) {
        try {
            const jobCounts = await queue.getJobCounts(
                'waiting',
                'active',
                'completed',
                'failed',
                'delayed',
                'paused'
            );

            results.push({
                name,
                isReady: true,
                jobCounts: {
                    waiting: jobCounts.waiting || 0,
                    active: jobCounts.active || 0,
                    completed: jobCounts.completed || 0,
                    failed: jobCounts.failed || 0,
                    delayed: jobCounts.delayed || 0,
                    paused: jobCounts.paused || 0,
                },
            });
        } catch (error) {
            logger.error(`Failed to get health for queue ${name}`, { error });
            results.push({
                name,
                isReady: false,
                jobCounts: {
                    waiting: 0,
                    active: 0,
                    completed: 0,
                    failed: 0,
                    delayed: 0,
                    paused: 0,
                },
            });
        }
    }

    return results;
}

// ============================================
// Graceful Cleanup
// ============================================

export async function closeQueues(): Promise<void> {
    if (!queues) return;
    logger.info('Closing BullMQ queues...');

    const closePromises: Promise<void>[] = [];
    if (documentQueue) closePromises.push(documentQueue.close());
    if (predictionQueue) closePromises.push(predictionQueue.close());
    if (emailQueue) closePromises.push(emailQueue.close());
    if (pdfQueue) closePromises.push(pdfQueue.close());

    await Promise.all(closePromises);

    if (_redisConnection) {
        _redisConnection.disconnect();
    }
    logger.info('BullMQ queues closed');
}

// ============================================
// Event Listeners for Monitoring (set up after queues are created)
// ============================================

export function logEmailQueueCompleted(
    job: Pick<Job<EmailJobData>, 'id' | 'data'>,
    result?: EmailQueueSubmissionResult,
): void {
    logger.info('Email submission job completed', {
        jobId: job.id,
        templateName: job.data.templateName,
        notificationId: job.data.metadata?.notificationId,
        companyId: job.data.metadata?.companyId,
        recipientDomain: safeEmailDomain(job.data.to),
        state: result?.state,
        acceptedRecipientCount: result?.acceptedRecipientCount,
        rejectedRecipientCount: result?.rejectedRecipientCount,
        messageId: result?.messageId,
    });
}

export function logEmailQueueFailed(
    job: Pick<Job<EmailJobData>, 'id' | 'data' | 'attemptsMade'> | undefined,
    error: unknown,
): void {
    logger.error('Email submission job failed', {
        jobId: job?.id,
        templateName: job?.data.templateName,
        notificationId: job?.data.metadata?.notificationId,
        companyId: job?.data.metadata?.companyId,
        recipientDomain: job ? safeEmailDomain(job.data.to) : undefined,
        attemptsMade: job?.attemptsMade,
        ...safeEmailErrorMetadata(error),
    });
}

function setupQueueEvents(): void {
    if (!documentQueue || !predictionQueue || !emailQueue || !pdfQueue) return;

    // Document queue events
    documentQueue.on('completed' as any, (job: Job<DocumentJobData>) => {
        logger.info('Document processing completed', {
            jobId: job.id,
            documentId: job.data.documentId,
            duration: job.finishedOn! - job.timestamp,
        });
    });

    documentQueue.on('failed' as any, (job: Job<DocumentJobData> | undefined, err: Error) => {
        logger.error('Document processing failed', {
            jobId: job?.id,
            documentId: job?.data.documentId,
            error: err.message,
            attempts: job?.attemptsMade,
        });
    });

    // Prediction queue events
    predictionQueue.on('completed' as any, (job: Job<PredictionJobData>) => {
        logger.info('Prediction calculation completed', {
            jobId: job.id,
            partId: job.data.partId,
            algorithm: job.data.algorithm,
        });
    });

    predictionQueue.on('failed' as any, (job: Job<PredictionJobData> | undefined, err: Error) => {
        logger.error('Prediction calculation failed', {
            jobId: job?.id,
            partId: job?.data.partId,
            error: err.message,
        });
    });

    // Email queue events
    emailQueue.on('completed' as any, logEmailQueueCompleted);

    emailQueue.on('failed' as any, logEmailQueueFailed);

    // PDF queue events
    pdfQueue.on('completed' as any, (job: Job<PDFJobData>) => {
        logger.info('PDF generation completed', {
            jobId: job.id,
            reportType: job.data.reportType,
            companyId: job.data.companyId,
        });
    });

    pdfQueue.on('failed' as any, (job: Job<PDFJobData> | undefined, err: Error) => {
        logger.error('PDF generation failed', {
            jobId: job?.id,
            reportType: job?.data.reportType,
            error: err.message,
        });
    });
}
