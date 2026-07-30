import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    db: null as {
        part: { findFirst: ReturnType<typeof vi.fn> };
        workOrder: { findMany: ReturnType<typeof vi.fn> };
    } | null,
    workerArgs: [] as unknown[],
    handlers: {} as Record<string, (...args: unknown[]) => void>,
}));

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    workerOn: vi.fn(),
    logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

vi.mock('bullmq', () => ({
    Worker: vi.fn(function (...args: unknown[]) {
        state.workerArgs = args;
        return {
            on: mocks.workerOn,
        };
    }),
}));
vi.mock('../queues', () => ({
    queueConnection: { host: 'redis' },
    QUEUE_NAMES: { PREDICTION_CALCULATION: 'prediction-calculation' },
}));
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./workerConfig', () => ({
    getWorkerConcurrency: () => 3,
}));

import {
    ANOMALY_THRESHOLDS,
    WORKER_CONFIG,
    calculateMTBF,
    createPredictionWorker,
    detectAnomalies,
    processPredictionJob,
    weibullAnalysis,
} from './predictionWorker';

const DAY_MS = 24 * 60 * 60 * 1000;

function database() {
    return {
        part: {
            findFirst: vi.fn().mockResolvedValue({
                id: 'part-1',
                name: 'Fuel Pump',
                systemId: 'system-1',
            }),
        },
        workOrder: {
            findMany: vi.fn().mockResolvedValue([]),
        },
    };
}

function completedOrdersAscending(intervalDays: number[]) {
    const dates = [new Date('2025-01-01T00:00:00.000Z').getTime()];
    for (const interval of intervalDays) {
        dates.push(dates.at(-1)! + interval * DAY_MS);
    }
    return dates.map((timestamp, index) => ({
        completedDate: new Date(timestamp),
        totalCost: 100 + index,
        priority: 'MEDIUM',
    }));
}

function recentOrdersDescending(
    intervalDays: number[],
    overrides: (index: number) => Record<string, unknown> = () => ({}),
) {
    const dates = [new Date('2026-07-30T00:00:00.000Z').getTime()];
    for (const interval of intervalDays) {
        dates.push(dates.at(-1)! - interval * DAY_MS);
    }
    return dates.map((timestamp, index) => ({
        completedDate: new Date(timestamp),
        totalCost: 100,
        priority: 'MEDIUM',
        ...overrides(index),
    }));
}

function job(algorithm: string) {
    return {
        id: 'job-1',
        data: {
            partId: 'part-1',
            companyId: 'company-1',
            facilityId: 'facility-1',
            algorithm,
            triggeredBy: 'user-1',
        },
        updateProgress: vi.fn().mockResolvedValue(undefined),
    };
}

describe('prediction calculations', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        state.handlers = {};
        state.workerArgs = [];
        state.db = database();
        mocks.getTenantPrisma.mockImplementation(() => state.db);
        mocks.workerOn.mockImplementation((
            event: string,
            callback: (...args: unknown[]) => void,
        ) => {
            state.handlers[event] = callback;
        });
    });

    it('exposes bounded worker defaults and anomaly thresholds', () => {
        expect(WORKER_CONFIG).toEqual({
            concurrency: 3,
            limiter: { max: 5, duration: 60000 },
        });
        expect(ANOMALY_THRESHOLDS).toEqual({
            MIN_WORK_ORDERS: 10,
            MAX_FAILURE_INTERVAL_DAYS: 90,
            COST_VARIANCE_THRESHOLD: 2,
        });
    });

    it('returns no MTBF for insufficient or non-positive intervals', async () => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce([]);
        await expect(calculateMTBF(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toBeNull();

        db.workOrder.findMany.mockResolvedValueOnce([
            { completedDate: new Date('2026-01-02T00:00:00.000Z'), totalCost: 1 },
            { completedDate: new Date('2026-01-01T00:00:00.000Z'), totalCost: 1 },
        ]);
        await expect(calculateMTBF(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toBeNull();
    });

    it('calculates MTBF with upper and lower confidence bounds', async () => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce(
            completedOrdersAscending([30, 30, 30]),
        );
        await expect(calculateMTBF(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toEqual({
            mtbf: 30,
            confidence: 0.95,
            dataPoints: 4,
        });

        db.workOrder.findMany.mockResolvedValueOnce(
            completedOrdersAscending([1, 1, 100]),
        );
        const result = await calculateMTBF(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        );
        expect(result).toEqual(expect.objectContaining({
            mtbf: 34,
            confidence: 0.3,
            dataPoints: 4,
        }));
    });

    it('contains MTBF persistence errors', async () => {
        const db = database();
        db.workOrder.findMany.mockRejectedValueOnce(new Error('database down'));
        await expect(calculateMTBF(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toBeNull();
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'MTBF calculation failed',
            expect.objectContaining({
                companyId: 'company-1',
                partId: 'part-1',
            }),
        );
    });

    it('returns no anomalies with insufficient history', async () => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce(
            recentOrdersDescending([10, 10]),
        );
        await expect(detectAnomalies(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toEqual([]);
    });

    it.each([
        [[10, 10, 10, 10, 60, 60, 60, 60, 60], 'high'],
        [[40, 40, 40, 40, 60, 60, 60, 60, 60], 'medium'],
    ] as const)('detects newest-first increasing failure frequency %s as %s', async (
        intervals,
        severity,
    ) => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce(
            recentOrdersDescending([...intervals]),
        );
        const anomalies = await detectAnomalies(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        );
        expect(anomalies).toContainEqual(expect.objectContaining({
            type: 'INCREASING_FAILURE_RATE',
            severity,
        }));
    });

    it('detects cost spikes and medium and high critical ratios', async () => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce(
            recentOrdersDescending(
                Array(9).fill(30),
                (index) => ({
                    totalCost: index === 0 ? 1000 : index === 1 ? null : 100,
                    priority: index < 4 ? 'CRITICAL' : 'MEDIUM',
                }),
            ),
        );
        let anomalies = await detectAnomalies(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        );
        expect(anomalies).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'COST_SPIKE', severity: 'medium' }),
            expect.objectContaining({ type: 'HIGH_CRITICAL_RATIO', severity: 'medium' }),
        ]));

        db.workOrder.findMany.mockResolvedValueOnce(
            recentOrdersDescending(
                Array(9).fill(30),
                (index) => ({
                    totalCost: index < 4 ? 0 : 100,
                    priority: index < 6 ? 'CRITICAL' : 'MEDIUM',
                }),
            ),
        );
        anomalies = await detectAnomalies(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        );
        expect(anomalies).toContainEqual(expect.objectContaining({
            type: 'HIGH_CRITICAL_RATIO',
            severity: 'high',
        }));
    });

    it('returns no false positives for stable, non-critical history', async () => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce(
            recentOrdersDescending(
                Array(9).fill(30),
                () => ({ totalCost: null, priority: 'MEDIUM' }),
            ),
        );
        await expect(detectAnomalies(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toEqual([]);
    });

    it('contains anomaly query failures', async () => {
        const db = database();
        db.workOrder.findMany.mockRejectedValueOnce(new Error('database down'));
        await expect(detectAnomalies(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toEqual([]);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Anomaly detection failed',
            expect.objectContaining({ partId: 'part-1' }),
        );
    });

    it('returns no Weibull projection with insufficient rows or intervals', async () => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce(
            completedOrdersAscending([30, 30]),
        );
        await expect(weibullAnalysis(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toBeNull();

        const sameDate = new Date('2026-01-01T00:00:00.000Z');
        db.workOrder.findMany.mockResolvedValueOnce(
            Array.from({ length: 10 }, () => ({ completedDate: sameDate })),
        );
        await expect(weibullAnalysis(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toBeNull();
    });

    it('calculates Weibull projections with zero and non-zero variance', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(
            new Date('2026-07-30T00:00:00.000Z').getTime(),
        );
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce(
            completedOrdersAscending(Array(9).fill(30)),
        );
        let result = await weibullAnalysis(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        );
        expect(result).toEqual(expect.objectContaining({
            shape: expect.any(Number),
            scale: 30,
            failureProbability: expect.any(Number),
            remainingLife: 0,
        }));

        db.workOrder.findMany.mockResolvedValueOnce(
            completedOrdersAscending([10, 20, 30, 40, 50, 60, 70, 80, 90]),
        );
        result = await weibullAnalysis(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        );
        expect(result).toEqual(expect.objectContaining({
            shape: expect.any(Number),
            scale: 50,
            failureProbability: expect.any(Number),
        }));
    });

    it('contains Weibull query failures', async () => {
        const db = database();
        db.workOrder.findMany.mockRejectedValueOnce(new Error('database down'));
        await expect(weibullAnalysis(
            'company-1',
            'facility-1',
            'part-1',
            db as never,
        )).resolves.toBeNull();
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Weibull analysis failed',
            expect.objectContaining({ partId: 'part-1' }),
        );
    });
});

describe('prediction job and worker lifecycle', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        state.handlers = {};
        state.workerArgs = [];
        state.db = database();
        mocks.getTenantPrisma.mockImplementation(() => state.db);
        mocks.workerOn.mockImplementation((
            event: string,
            callback: (...args: unknown[]) => void,
        ) => {
            state.handlers[event] = callback;
        });
    });

    it('returns MTBF predictions and runs anomaly context', async () => {
        state.db!.workOrder.findMany
            .mockResolvedValueOnce(completedOrdersAscending([30, 30]))
            .mockResolvedValueOnce(recentOrdersDescending([10, 10]));
        const value = job('mtbf');
        const result = await processPredictionJob(value as never);
        expect(result.predictions).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: 'MTBF' }),
            expect.objectContaining({ type: 'DATA_POINTS' }),
        ]));
        expect(value.updateProgress.mock.calls.map((call) => call[0])).toEqual([
            10, 30, 70, 80, 100,
        ]);
    });

    it('returns an empty MTBF prediction when history is insufficient', async () => {
        state.db!.workOrder.findMany
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([]);
        const result = await processPredictionJob(job('mtbf') as never);
        expect(result.predictions).toEqual([]);
        expect(result.anomalies).toEqual([]);
    });

    it('returns Weibull predictions with shared anomaly context', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(
            new Date('2026-07-30T00:00:00.000Z').getTime(),
        );
        state.db!.workOrder.findMany
            .mockResolvedValueOnce(completedOrdersAscending(Array(9).fill(30)))
            .mockResolvedValueOnce(recentOrdersDescending([10, 10]));
        const result = await processPredictionJob(job('weibull') as never);
        expect(result.predictions.map((entry) => entry.type)).toEqual([
            'WEIBULL_SHAPE',
            'WEIBULL_SCALE',
            'FAILURE_PROBABILITY',
            'REMAINING_USEFUL_LIFE',
        ]);
    });

    it('returns anomaly results and optional MTBF context without duplicate detection', async () => {
        state.db!.workOrder.findMany
            .mockResolvedValueOnce(recentOrdersDescending(Array(9).fill(30)))
            .mockResolvedValueOnce(completedOrdersAscending([30, 30]));
        const result = await processPredictionJob(job('anomaly') as never);
        expect(result.predictions).toContainEqual(expect.objectContaining({
            type: 'MTBF',
        }));
        expect(state.db!.workOrder.findMany).toHaveBeenCalledTimes(2);

        state.db!.workOrder.findMany
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([]);
        const withoutMtbf = await processPredictionJob(job('anomaly') as never);
        expect(withoutMtbf.predictions).toEqual([]);
    });

    it.each([
        ['missing part', null, 'mtbf', /not found or access denied/],
        ['unknown algorithm', { id: 'part-1' }, 'unsupported', /Unknown algorithm/],
    ])('fails %s without persisting a misleading result', async (
        _label,
        part,
        algorithm,
        message,
    ) => {
        state.db!.part.findFirst.mockResolvedValueOnce(part);
        const value = job(algorithm);
        await expect(processPredictionJob(value as never)).rejects.toThrow(message);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Prediction calculation failed',
            expect.objectContaining({
                jobId: 'job-1',
                partId: 'part-1',
                algorithm,
            }),
        );
    });

    it('preserves opaque failures while logging a bounded message', async () => {
        mocks.getTenantPrisma.mockImplementationOnce(() => {
            throw 'opaque failure';
        });
        const value = job('mtbf');
        await expect(processPredictionJob(value as never)).rejects.toBe('opaque failure');
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Prediction calculation failed',
            expect.objectContaining({ error: 'Unknown error' }),
        );
    });

    it('creates a paused worker and reports every lifecycle event safely', () => {
        const worker = createPredictionWorker();
        expect(worker).toBeDefined();
        expect(state.workerArgs[0]).toBe('prediction-calculation');
        expect(state.workerArgs[1]).toBe(processPredictionJob);
        expect(state.workerArgs[2]).toEqual({
            connection: { host: 'redis' },
            concurrency: 3,
            limiter: { max: 5, duration: 60000 },
            autorun: false,
        });

        state.handlers.completed(
            { id: 'job-1', data: { partId: 'part-1', algorithm: 'mtbf' } },
            { predictions: [1, 2], anomalies: [1] },
        );
        state.handlers.failed(
            {
                id: 'job-2',
                data: { partId: 'part-2', algorithm: 'weibull' },
                attemptsMade: 2,
            },
            new Error('worker failure'),
        );
        state.handlers.failed(undefined, new Error('orphan failure'));
        state.handlers.error(new Error('redis failure'));
        state.handlers.stalled('job-3');

        expect(mocks.logger.info).toHaveBeenCalledWith(
            'Prediction worker job completed',
            expect.objectContaining({ predictions: 2, anomalies: 1 }),
        );
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Prediction worker job failed',
            expect.objectContaining({
                jobId: undefined,
                partId: undefined,
                algorithm: undefined,
                attempts: undefined,
            }),
        );
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Prediction worker error',
            { error: 'redis failure' },
        );
        expect(mocks.logger.warn).toHaveBeenCalledWith(
            'Prediction job stalled',
            { jobId: 'job-3' },
        );
    });
});
