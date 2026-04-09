import { Queue, QueueOptions, Job } from 'bullmq';
import Redis from 'ioredis';
import logger from '../config/logger';

// Redis connection configuration
const redisConfig = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    db: parseInt(process.env.REDIS_DB || '0', 10),
    maxRetriesPerRequest: null, // Required for BullMQ
    enableReadyCheck: false,      // Required for BullMQ
};

// Shared Redis connection for queue management (not for workers)
export const redisConnection = new Redis(redisConfig);

// Redis connection options for BullMQ
export const queueConnection = {
    host: redisConfig.host,
    port: redisConfig.port,
    password: redisConfig.password,
    db: redisConfig.db,
};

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
    from?: string;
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
// Queue Instances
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

// Document Processing Queue
export const documentQueue = new Queue<DocumentJobData>(QUEUE_NAMES.DOCUMENT_PROCESSING, {
    ...defaultQueueOptions,
    connection: queueConnection,
    defaultJobOptions: {
        ...defaultQueueOptions.defaultJobOptions,
        attempts: 3,
        backoff: {
            type: 'exponential',
            delay: 10000, // 10 seconds for document processing
        },
    },
});

// Prediction Calculation Queue
export const predictionQueue = new Queue<PredictionJobData>(QUEUE_NAMES.PREDICTION_CALCULATION, {
    ...defaultQueueOptions,
    connection: queueConnection,
    defaultJobOptions: {
        ...defaultQueueOptions.defaultJobOptions,
        attempts: 2, // Predictions are time-sensitive, fewer retries
        backoff: {
            type: 'fixed',
            delay: 30000, // 30 seconds fixed delay
        },
    },
});

// Email Notification Queue
export const emailQueue = new Queue<EmailJobData>(QUEUE_NAMES.EMAIL_NOTIFICATION, {
    ...defaultQueueOptions,
    connection: queueConnection,
    defaultJobOptions: {
        ...defaultQueueOptions.defaultJobOptions,
        attempts: 5, // More retries for emails
        backoff: {
            type: 'exponential',
            delay: 60000, // 1 minute base delay
        },
    },
});

// PDF Generation Queue
export const pdfQueue = new Queue<PDFJobData>(QUEUE_NAMES.PDF_GENERATION, {
    ...defaultQueueOptions,
    connection: queueConnection,
    defaultJobOptions: {
        ...defaultQueueOptions.defaultJobOptions,
        attempts: 2,
        backoff: {
            type: 'exponential',
            delay: 15000, // 15 seconds base delay
        },
    },
});

// Export all queues (typed as any to avoid complex union type issues)
export const queues: Record<QueueName, Queue<any>> = {
    [QUEUE_NAMES.DOCUMENT_PROCESSING]: documentQueue,
    [QUEUE_NAMES.PREDICTION_CALCULATION]: predictionQueue,
    [QUEUE_NAMES.EMAIL_NOTIFICATION]: emailQueue,
    [QUEUE_NAMES.PDF_GENERATION]: pdfQueue,
};

// ============================================
// Job Scheduling Helpers
// ============================================

export async function scheduleDocumentProcessing(
    data: DocumentJobData,
    options?: { delay?: number; priority?: number; jobId?: string }
): Promise<Job<DocumentJobData>> {
    return documentQueue.add('process-document', data, {
        delay: options?.delay,
        priority: options?.priority,
        jobId: options?.jobId || `doc-${data.documentId}`,
    });
}

export async function schedulePrediction(
    data: PredictionJobData,
    options?: { delay?: number; priority?: number; jobId?: string }
): Promise<Job<PredictionJobData>> {
    return predictionQueue.add('generate-prediction', data, {
        delay: options?.delay,
        priority: options?.priority,
        jobId: options?.jobId || `pred-${data.partId}-${Date.now()}`,
    });
}

export async function scheduleEmail(
    data: EmailJobData,
    options?: { delay?: number; priority?: number; jobId?: string }
): Promise<Job<EmailJobData>> {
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
): Promise<Job<PDFJobData>> {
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
    logger.info('Closing BullMQ queues...');

    await Promise.all([
        documentQueue.close(),
        predictionQueue.close(),
        emailQueue.close(),
        pdfQueue.close(),
    ]);

    redisConnection.disconnect();
    logger.info('BullMQ queues closed');
}

// ============================================
// Event Listeners for Monitoring
// ============================================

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
emailQueue.on('completed' as any, (job: Job<EmailJobData>) => {
    logger.info('Email sent successfully', {
        jobId: job.id,
        to: job.data.to,
        template: job.data.templateName,
    });
});

emailQueue.on('failed' as any, (job: Job<EmailJobData> | undefined, err: Error) => {
    logger.error('Email sending failed', {
        jobId: job?.id,
        to: job?.data.to,
        error: err.message,
    });
});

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

// Global error handler for Redis connection
redisConnection.on('error', (err) => {
    logger.error('Redis connection error', { error: err.message });
});

redisConnection.on('connect', () => {
    logger.info('Redis connected for BullMQ');
});
