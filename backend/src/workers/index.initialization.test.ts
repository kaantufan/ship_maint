import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';

const mocks = vi.hoisted(() => ({
    redisAvailable: vi.fn(),
    logger: {
        warn: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
    createDocumentWorker: vi.fn(),
    createDocumentMalwareScanWorker: vi.fn(),
    createPredictionWorker: vi.fn(),
    createPDFWorker: vi.fn(),
    startReconciliation: vi.fn(),
    stopReconciliation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../queues', () => ({
    checkRedisAvailability: vi.fn(),
    closeQueues: vi.fn(),
    initializeQueues: vi.fn(),
    initializeRedisConnection: vi.fn(),
    isRedisAvailable: mocks.redisAvailable,
    QUEUE_NAMES: {
        DOCUMENT_PROCESSING: 'document-processing',
        DOCUMENT_MALWARE_SCAN: 'document-malware-scan',
        PREDICTION_CALCULATION: 'prediction-calculation',
        PDF_GENERATION: 'pdf-generation',
    },
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./documentWorker', () => ({ createDocumentWorker: mocks.createDocumentWorker }));
vi.mock('./documentMalwareScanWorker', () => ({ createDocumentMalwareScanWorker: mocks.createDocumentMalwareScanWorker }));
vi.mock('./predictionWorker', () => ({ createPredictionWorker: mocks.createPredictionWorker }));
vi.mock('./pdfWorker', () => ({ createPDFWorker: mocks.createPDFWorker }));
vi.mock('./documentMalwareReconciliationRuntime', () => ({
    assertDocumentMalwareReconciliationHealthy: vi.fn(),
    startDocumentMalwareReconciliationRuntime: mocks.startReconciliation,
    stopDocumentMalwareReconciliationRuntime: mocks.stopReconciliation,
}));

import {
    ACTIVE_WORKER_QUEUE_NAMES,
    gracefulShutdown,
    initializeWorkers,
    markWorkerQuiescedReadiness,
    WORKER_READY_FILE,
} from './index';

describe('worker registry initialization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.redisAvailable.mockReturnValue(false);
    });

    it('fails closed without constructing workers when Redis is unavailable', async () => {
        await expect(initializeWorkers()).resolves.toBeUndefined();

        expect(mocks.logger.warn).toHaveBeenCalledWith(
            '⚠ Redis not available — BullMQ workers will NOT be started. Malware scanning, async PDF, document processing, and predictions are disabled. The API will still serve requests.',
        );
        expect(mocks.createDocumentWorker).not.toHaveBeenCalled();
        expect(mocks.createDocumentMalwareScanWorker).not.toHaveBeenCalled();
        expect(mocks.createPredictionWorker).not.toHaveBeenCalled();
        expect(mocks.createPDFWorker).not.toHaveBeenCalled();
        expect(mocks.logger.info).not.toHaveBeenCalled();
    });

    it('writes the quiesced readiness marker with an owner-only timestamp', () => {
        const writeReadyFile = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_725_000_000_000);

        try {
            markWorkerQuiescedReadiness();

            expect(writeReadyFile).toHaveBeenCalledOnce();
            expect(writeReadyFile).toHaveBeenCalledWith(
                WORKER_READY_FILE,
                '1725000000000',
                { mode: 0o600 },
            );
        } finally {
            writeReadyFile.mockRestore();
            now.mockRestore();
        }
    });

    it('starts and stops every active worker exactly once when Redis is available', async () => {
        const actualQueues = await vi.importActual<typeof import('../queues')>('../queues');
        const documentWorker = { run: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
        const malwareWorker = { run: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
        const predictionWorker = { run: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
        const pdfWorker = { run: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
        mocks.redisAvailable.mockReturnValue(true);
        mocks.createDocumentWorker.mockReturnValue(documentWorker);
        mocks.createDocumentMalwareScanWorker.mockReturnValue(malwareWorker);
        mocks.createPredictionWorker.mockReturnValue(predictionWorker);
        mocks.createPDFWorker.mockReturnValue(pdfWorker);

        await initializeWorkers();

        expect(ACTIVE_WORKER_QUEUE_NAMES).toEqual([
            actualQueues.QUEUE_NAMES.DOCUMENT_PROCESSING,
            actualQueues.QUEUE_NAMES.DOCUMENT_MALWARE_SCAN,
            actualQueues.QUEUE_NAMES.PREDICTION_CALCULATION,
            actualQueues.QUEUE_NAMES.PDF_GENERATION,
        ]);
        expect(mocks.createDocumentWorker).toHaveBeenCalledTimes(1);
        expect(mocks.createDocumentMalwareScanWorker).toHaveBeenCalledTimes(1);
        expect(mocks.createPredictionWorker).toHaveBeenCalledTimes(1);
        expect(mocks.createPDFWorker).toHaveBeenCalledTimes(1);
        expect(documentWorker.run).toHaveBeenCalledTimes(1);
        expect(malwareWorker.run).toHaveBeenCalledTimes(1);
        expect(predictionWorker.run).toHaveBeenCalledTimes(1);
        expect(pdfWorker.run).toHaveBeenCalledTimes(1);
        expect(mocks.startReconciliation).toHaveBeenCalledOnce();

        await gracefulShutdown(100);

        expect(mocks.stopReconciliation).toHaveBeenCalledOnce();
        expect(documentWorker.close).toHaveBeenCalledTimes(1);
        expect(malwareWorker.close).toHaveBeenCalledTimes(1);
        expect(predictionWorker.close).toHaveBeenCalledTimes(1);
        expect(pdfWorker.close).toHaveBeenCalledTimes(1);
    });
});
