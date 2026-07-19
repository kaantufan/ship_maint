import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    redisAvailable: vi.fn(),
    logger: {
        warn: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
    createDocumentWorker: vi.fn(),
    createPredictionWorker: vi.fn(),
    createPDFWorker: vi.fn(),
}));

vi.mock('../queues', () => ({
    checkRedisAvailability: vi.fn(),
    closeQueues: vi.fn(),
    initializeQueues: vi.fn(),
    initializeRedisConnection: vi.fn(),
    isRedisAvailable: mocks.redisAvailable,
    QUEUE_NAMES: {
        DOCUMENT_PROCESSING: 'document-processing',
        PREDICTION_CALCULATION: 'prediction-calculation',
        PDF_GENERATION: 'pdf-generation',
    },
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./documentWorker', () => ({ createDocumentWorker: mocks.createDocumentWorker }));
vi.mock('./predictionWorker', () => ({ createPredictionWorker: mocks.createPredictionWorker }));
vi.mock('./pdfWorker', () => ({ createPDFWorker: mocks.createPDFWorker }));

import { initializeWorkers } from './index';

describe('worker registry initialization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.redisAvailable.mockReturnValue(false);
    });

    it('fails closed without constructing workers when Redis is unavailable', async () => {
        await expect(initializeWorkers()).resolves.toBeUndefined();

        expect(mocks.logger.warn).toHaveBeenCalledWith(
            '⚠ Redis not available — BullMQ workers will NOT be started. Async PDF, document processing, and predictions are disabled. The API will still serve requests.',
        );
        expect(mocks.createDocumentWorker).not.toHaveBeenCalled();
        expect(mocks.createPredictionWorker).not.toHaveBeenCalled();
        expect(mocks.createPDFWorker).not.toHaveBeenCalled();
        expect(mocks.logger.info).not.toHaveBeenCalled();
    });
});
