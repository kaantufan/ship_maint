import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    redisConnectReject: false,
    redisInstances: [] as Array<{
        connect: ReturnType<typeof vi.fn>;
        ping: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
        listeners: Map<string, (...args: unknown[]) => void>;
    }>,
    queues: new Map<string, {
        add: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
        getJob: ReturnType<typeof vi.fn>;
        getJobCounts: ReturnType<typeof vi.fn>;
        listeners: Map<string, (...args: unknown[]) => void>;
        options: Record<string, unknown>;
    }>(),
    logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

vi.mock('ioredis', () => ({
    default: class Redis {
        connect = vi.fn(() => state.redisConnectReject
            ? Promise.reject(new Error('redis unavailable'))
            : Promise.resolve());
        ping = vi.fn().mockResolvedValue('PONG');
        disconnect = vi.fn();
        listeners = new Map<string, (...args: unknown[]) => void>();

        constructor() {
            state.redisInstances.push(this);
        }

        on(event: string, listener: (...args: unknown[]) => void) {
            this.listeners.set(event, listener);
            return this;
        }
    },
}));

vi.mock('bullmq', () => ({
    Queue: class Queue {
        add = vi.fn().mockImplementation(async (_name, _data, options) => ({ id: options.jobId }));
        close = vi.fn().mockResolvedValue(undefined);
        getJob = vi.fn().mockResolvedValue(null);
        getJobCounts = vi.fn().mockResolvedValue({
            waiting: 2,
            active: 1,
            completed: 0,
            failed: 0,
            delayed: 0,
            paused: 0,
        });
        listeners = new Map<string, (...args: unknown[]) => void>();

        constructor(readonly name: string, readonly options: Record<string, unknown>) {
            state.queues.set(name, this);
        }

        on(event: string, listener: (...args: unknown[]) => void) {
            this.listeners.set(event, listener);
            return this;
        }
    },
}));

vi.mock('../config/logger', () => ({ default: state.logger }));

import {
    QUEUE_NAMES,
    checkRedisAvailability,
    closeQueues,
    getQueueHealth,
    getRedisConnection,
    initializeQueues,
    initializeRedisConnection,
    isDocumentRagFileTypeSupported,
    isRedisAvailable,
    scheduleDocumentMalwareScan,
    scheduleDocumentProcessing,
    schedulePDFGeneration,
    schedulePrediction,
    type DocumentJobData,
} from './index';

const documentData: DocumentJobData = {
    documentId: 'doc-1',
    companyId: 'company-1',
    facilityId: 'facility-1',
    filePath: 'company-1/manual.pdf',
    fileType: 'application/pdf',
    fileName: 'manual.pdf',
    uploadedById: 'user-1',
};

describe.sequential('BullMQ queue lifecycle', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.redisConnectReject = false;
    });

    it('runs the queue lifecycle from offline fail-closed behavior through healthy scheduling and cleanup', async () => {
        expect(isRedisAvailable()).toBe(false);
        expect(getRedisConnection()).toBeNull();
        expect(isDocumentRagFileTypeSupported('application/pdf')).toBe(true);
        expect(isDocumentRagFileTypeSupported('application/octet-stream')).toBe(false);

        initializeRedisConnection();
        initializeQueues();

        await expect(scheduleDocumentProcessing(documentData)).resolves.toBeNull();
        await expect(scheduleDocumentMalwareScan({
            documentId: 'doc-1', companyId: 'company-1', attemptToken: 'attempt-1',
        })).resolves.toBeNull();
        await expect(schedulePrediction({
            partId: 'part-1', companyId: 'company-1', facilityId: 'facility-1', algorithm: 'mtbf',
        })).resolves.toBeNull();
        await expect(schedulePDFGeneration({
            reportType: 'custom', companyId: 'company-1', generatedBy: 'user-1',
        })).resolves.toBeNull();
        await expect(getQueueHealth()).resolves.toEqual([]);
        await expect(closeQueues()).resolves.toBeUndefined();

        expect(state.logger.warn).toHaveBeenCalledWith('Skipping queue initialization — Redis not available');
        expect(state.logger.warn).toHaveBeenCalledTimes(5);

        state.redisConnectReject = true;

        await expect(checkRedisAvailability()).resolves.toBe(false);

        expect(state.redisInstances.at(-1)?.disconnect).toHaveBeenCalledOnce();
        expect(isRedisAvailable()).toBe(false);

        state.redisConnectReject = false;
        await expect(checkRedisAvailability()).resolves.toBe(true);
        const probe = state.redisInstances.at(-1);
        expect(probe?.ping).toHaveBeenCalledOnce();
        expect(probe?.disconnect).toHaveBeenCalledOnce();

        initializeRedisConnection();
        const sharedRedis = state.redisInstances.at(-1);
        sharedRedis?.listeners.get('connect')?.();
        sharedRedis?.listeners.get('error')?.(new Error('socket reset'));
        expect(state.logger.info).toHaveBeenCalledWith('Redis connected for BullMQ');
        expect(state.logger.error).toHaveBeenCalledWith('Redis connection error', { error: 'socket reset' });
        expect(getRedisConnection()).not.toBeNull();

        initializeQueues();
        expect([...state.queues.keys()]).toEqual(Object.values(QUEUE_NAMES));

        await expect(scheduleDocumentProcessing(documentData, {
            delay: 10, priority: 2, jobId: 'document-explicit',
        })).resolves.toEqual({ id: 'document-explicit' });
        await expect(scheduleDocumentMalwareScan({
            documentId: 'doc-1', companyId: 'company-1', attemptToken: 'attempt-2',
        })).resolves.toEqual({ id: 'malware-attempt-attempt-2' });
        await expect(schedulePrediction({
            partId: 'part-1', companyId: 'company-1', facilityId: 'facility-1', algorithm: 'weibull',
        }, { delay: 20, priority: 3, jobId: 'prediction-explicit' }))
            .resolves.toEqual({ id: 'prediction-explicit' });
        await expect(schedulePDFGeneration({
            reportType: 'work-order', companyId: 'company-1', generatedBy: 'user-1',
        }, { delay: 30, priority: 4, jobId: 'pdf-explicit' }))
            .resolves.toEqual({ id: 'pdf-explicit' });

        const predictionQueue = state.queues.get(QUEUE_NAMES.PREDICTION_CALCULATION)!;
        predictionQueue.getJobCounts.mockRejectedValueOnce(new Error('stats unavailable'));
        const health = await getQueueHealth();
        expect(health).toHaveLength(4);
        expect(health.find((entry) => entry.name === QUEUE_NAMES.DOCUMENT_PROCESSING)).toEqual({
            name: QUEUE_NAMES.DOCUMENT_PROCESSING,
            isReady: true,
            jobCounts: { waiting: 2, active: 1, completed: 0, failed: 0, delayed: 0, paused: 0 },
        });
        expect(health.find((entry) => entry.name === QUEUE_NAMES.PREDICTION_CALCULATION)?.isReady).toBe(false);
        expect(state.logger.error).toHaveBeenCalledWith(
            `Failed to get health for queue ${QUEUE_NAMES.PREDICTION_CALCULATION}`,
            { error: expect.any(Error) },
        );

        const documentQueue = state.queues.get(QUEUE_NAMES.DOCUMENT_PROCESSING)!;
        const malwareQueue = state.queues.get(QUEUE_NAMES.DOCUMENT_MALWARE_SCAN)!;
        const pdfQueue = state.queues.get(QUEUE_NAMES.PDF_GENERATION)!;
        documentQueue.listeners.get('completed')?.({
            id: 'job-doc', data: { documentId: 'doc-1' }, timestamp: 100, finishedOn: 140,
        });
        documentQueue.listeners.get('failed')?.(undefined, new Error('document failed'));
        malwareQueue.listeners.get('completed')?.({ id: 'job-malware', data: { documentId: 'doc-1' } });
        malwareQueue.listeners.get('failed')?.(undefined, new Error('SCANNER_TIMEOUT'));
        predictionQueue.listeners.get('completed')?.({
            id: 'job-prediction', data: { partId: 'part-1', algorithm: 'mtbf' },
        });
        predictionQueue.listeners.get('failed')?.(undefined, new Error('prediction failed'));
        pdfQueue.listeners.get('completed')?.({
            id: 'job-pdf', data: { reportType: 'custom', companyId: 'company-1' },
        });
        pdfQueue.listeners.get('failed')?.(undefined, new Error('pdf failed'));

        expect(state.logger.info).toHaveBeenCalledWith('Document processing completed', {
            jobId: 'job-doc', documentId: 'doc-1', duration: 40,
        });
        expect(state.logger.error).toHaveBeenCalledWith('Document malware scan failed', {
            jobId: undefined, documentId: undefined, errorCode: 'SCANNER_TIMEOUT', attempts: undefined,
        });
        expect(state.logger.info).toHaveBeenCalledWith('PDF generation completed', {
            jobId: 'job-pdf', reportType: 'custom', companyId: 'company-1',
        });

        await closeQueues();
        for (const queue of state.queues.values()) expect(queue.close).toHaveBeenCalledOnce();
        expect(sharedRedis?.disconnect).toHaveBeenCalledOnce();
    });
});
