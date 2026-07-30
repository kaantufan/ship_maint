import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    queues: null as Record<string, {
        getFailed: ReturnType<typeof vi.fn>;
        clean: ReturnType<typeof vi.fn>;
        pause: ReturnType<typeof vi.fn>;
        resume: ReturnType<typeof vi.fn>;
        getJob: ReturnType<typeof vi.fn>;
    }> | null,
    redisAvailable: true,
}));

const mocks = vi.hoisted(() => ({
    createBullBoard: vi.fn(),
    expressAdapterConstructor: vi.fn(),
    setBasePath: vi.fn(),
    getRouter: vi.fn(() => 'bull-board-router'),
    bullMqAdapter: vi.fn((queue: unknown) => ({ queue })),
    getQueueHealth: vi.fn(),
    getWorkersHealth: vi.fn(),
    requireRole: vi.fn((role: string) => `role:${role}`),
    logger: {
        info: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('@bull-board/express', () => ({
    ExpressAdapter: class {
        constructor() {
            mocks.expressAdapterConstructor();
        }

        setBasePath = mocks.setBasePath;
        getRouter = mocks.getRouter;
    },
}));
vi.mock('@bull-board/api', () => ({ createBullBoard: mocks.createBullBoard }));
vi.mock('@bull-board/api/bullMQAdapter', () => ({
    BullMQAdapter: class {
        constructor(queue: unknown) {
            return mocks.bullMqAdapter(queue);
        }
    },
}));
vi.mock('../queues', () => ({
    get queues() {
        return state.queues;
    },
    getQueueHealth: mocks.getQueueHealth,
    isRedisAvailable: () => state.redisAvailable,
}));
vi.mock('../workers', () => ({ getWorkersHealth: mocks.getWorkersHealth }));
vi.mock('../middleware/requireRole', () => ({ requireRole: mocks.requireRole }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import {
    cleanCompletedJobs,
    determineOverallStatus,
    getJobDetails,
    getQueueHealthEndpoint,
    mountBullBoardRoutes,
    pauseQueue,
    resumeQueue,
    retryFailedJobs,
    setupBullBoard,
} from './bullboard';

type TestResponse = {
    statusCode: number;
    body: unknown;
    status: (code: number) => TestResponse;
    json: (body: unknown) => TestResponse;
};

function response(): TestResponse {
    return {
        statusCode: 200,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

function request(
    params: Record<string, string> = {},
    query: Record<string, string> = {},
    includeUser = true,
) {
    return {
        params,
        query,
        user: includeUser ? { id: 'admin-1' } : undefined,
    };
}

function queue() {
    return {
        getFailed: vi.fn().mockResolvedValue([]),
        clean: vi.fn().mockResolvedValue([]),
        pause: vi.fn().mockResolvedValue(undefined),
        resume: vi.fn().mockResolvedValue(undefined),
        getJob: vi.fn().mockResolvedValue(null),
    };
}

function endpointArgs(
    req: ReturnType<typeof request>,
    res: TestResponse,
): [never, never] {
    return [req as never, res as never];
}

describe('Bull Board queue administration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.redisAvailable = true;
        state.queues = { email: queue() };
        mocks.getQueueHealth.mockResolvedValue([]);
        mocks.getWorkersHealth.mockResolvedValue([]);
    });

    it('skips setup when Redis or the queue registry is unavailable', () => {
        const app = { use: vi.fn() };
        state.redisAvailable = false;
        setupBullBoard(app as never);
        expect(app.use).not.toHaveBeenCalled();

        state.redisAvailable = true;
        state.queues = null;
        setupBullBoard(app as never);
        expect(app.use).not.toHaveBeenCalled();
        expect(mocks.logger.info).toHaveBeenCalledTimes(2);
    });

    it('mounts every available queue and contains setup failures', () => {
        const app = { use: vi.fn() };
        const email = queue();
        const document = queue();
        state.queues = { email, document };

        setupBullBoard(app as never);

        expect(mocks.bullMqAdapter).toHaveBeenCalledWith(email);
        expect(mocks.bullMqAdapter).toHaveBeenCalledWith(document);
        expect(mocks.setBasePath).toHaveBeenCalledWith('/admin/queues');
        expect(mocks.createBullBoard).toHaveBeenCalledWith(expect.objectContaining({
            queues: [{ queue: email }, { queue: document }],
            options: expect.objectContaining({
                uiConfig: expect.objectContaining({ boardTitle: 'Neryth CMMS Job Queue' }),
            }),
        }));
        expect(app.use).toHaveBeenCalledWith(
            '/admin/queues',
            'role:ADMIN',
            'bull-board-router',
        );

        mocks.createBullBoard.mockImplementationOnce(() => {
            throw new Error('board assets missing');
        });
        expect(() => setupBullBoard(app as never)).not.toThrow();
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Failed to setup Bull Board',
            expect.objectContaining({ error: expect.any(Error) }),
        );
    });

    it('reports disabled, healthy, degraded, unhealthy, and failed health states', async () => {
        state.redisAvailable = false;
        let res = response();
        await getQueueHealthEndpoint(...endpointArgs(request(), res));
        expect(res.body).toEqual(expect.objectContaining({
            status: 'disabled',
            queues: [],
            workers: [],
        }));

        state.redisAvailable = true;
        mocks.getQueueHealth.mockResolvedValueOnce([
            { jobCounts: { failed: 1, waiting: 2 } },
        ]);
        mocks.getWorkersHealth.mockResolvedValueOnce([{ isRunning: true }]);
        res = response();
        await getQueueHealthEndpoint(...endpointArgs(request(), res));
        expect(res.body).toEqual(expect.objectContaining({ status: 'healthy' }));

        expect(determineOverallStatus(
            [{ jobCounts: { failed: 11, waiting: 0 } }] as never,
            [{ isRunning: true }] as never,
        )).toBe('degraded');
        expect(determineOverallStatus(
            [{ jobCounts: { failed: 0, waiting: 1001 } }] as never,
            [{ isRunning: true }] as never,
        )).toBe('degraded');
        expect(determineOverallStatus(
            [{ jobCounts: { failed: 101, waiting: 0 } }] as never,
            [{ isRunning: true }] as never,
        )).toBe('unhealthy');
        expect(determineOverallStatus(
            [{ jobCounts: { failed: 0, waiting: 0 } }] as never,
            [{ isRunning: false }] as never,
        )).toBe('unhealthy');

        mocks.getQueueHealth.mockRejectedValueOnce('health unavailable');
        res = response();
        await getQueueHealthEndpoint(...endpointArgs(request(), res));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual(expect.objectContaining({ status: 'error' }));
    });

    it('fails closed for missing queue registries and unknown queue names', async () => {
        state.queues = null;
        let res = response();
        await retryFailedJobs(...endpointArgs(
            request({ queueName: 'email' }),
            res,
        ));
        expect(res.statusCode).toBe(503);

        state.queues = { email: queue() };
        res = response();
        await pauseQueue(...endpointArgs(
            request({ queueName: 'missing' }),
            res,
        ));
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ error: 'Queue missing not found' });
    });

    it('retries failed jobs with bounded defaults and mixed outcomes', async () => {
        const email = queue();
        state.queues = { email };
        let res = response();

        await retryFailedJobs(...endpointArgs(
            request({ queueName: 'email' }, { count: 'invalid' }),
            res,
        ));
        expect(email.getFailed).toHaveBeenCalledWith(0, 10);
        expect(res.body).toEqual({
            success: true,
            message: 'No failed jobs to retry',
            retried: 0,
        });

        const firstRetry = vi.fn().mockResolvedValue(undefined);
        const secondRetry = vi.fn().mockRejectedValue(new Error('still failing'));
        email.getFailed.mockResolvedValueOnce([
            { retry: firstRetry },
            { retry: secondRetry },
        ]);
        res = response();
        await retryFailedJobs(...endpointArgs(
            request({ queueName: 'email' }, { count: '4' }, false),
            res,
        ));
        expect(email.getFailed).toHaveBeenLastCalledWith(0, 4);
        expect(res.body).toEqual({
            success: true,
            retried: 1,
            failedToRetry: 1,
            totalFailed: 2,
        });

        email.getFailed.mockRejectedValueOnce(new Error('Redis timeout'));
        res = response();
        await retryFailedJobs(...endpointArgs(
            request({ queueName: 'email' }),
            res,
        ));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: 'Failed to retry jobs',
            details: 'Redis timeout',
        });

        email.getFailed.mockRejectedValueOnce('opaque failure');
        res = response();
        await retryFailedJobs(...endpointArgs(
            request({ queueName: 'email' }),
            res,
        ));
        expect(res.body).toEqual({
            error: 'Failed to retry jobs',
            details: 'Unknown error',
        });
    });

    it('cleans completed jobs with explicit and default retention values', async () => {
        const email = queue();
        state.queues = { email };
        email.clean.mockResolvedValueOnce(['job-1', 'job-2']);
        let res = response();

        await cleanCompletedJobs(...endpointArgs(
            request({ queueName: 'email' }, { olderThan: '12' }),
            res,
        ));
        expect(email.clean).toHaveBeenCalledWith(12 * 60 * 60 * 1000, 1000, 'completed');
        expect(res.body).toEqual({
            success: true,
            cleaned: 2,
            olderThanHours: 12,
        });

        email.clean.mockRejectedValueOnce('cleanup rejected');
        res = response();
        await cleanCompletedJobs(...endpointArgs(
            request({ queueName: 'email' }, { olderThan: 'nope' }, false),
            res,
        ));
        expect(email.clean).toHaveBeenLastCalledWith(24 * 60 * 60 * 1000, 1000, 'completed');
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: 'Failed to clean jobs',
            details: 'Unknown error',
        });
    });

    it.each([
        ['pause', pauseQueue, 'pause', 'paused'],
        ['resume', resumeQueue, 'resume', 'resumed'],
    ] as const)('%s succeeds and contains queue failures', async (
        _label,
        handler,
        method,
        pastTense,
    ) => {
        const email = queue();
        state.queues = { email };
        let res = response();
        await handler(...endpointArgs(
            request({ queueName: 'email' }, {}, false),
            res,
        ));
        expect(email[method]).toHaveBeenCalled();
        expect(res.body).toEqual({
            success: true,
            message: `Queue email ${pastTense}`,
        });

        email[method].mockRejectedValueOnce(new Error(`${method} failed`));
        res = response();
        await handler(...endpointArgs(
            request({ queueName: 'email' }),
            res,
        ));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: `Failed to ${method} queue`,
            details: `${method} failed`,
        });
    });

    it('returns missing, complete, and failed job detail responses', async () => {
        const email = queue();
        state.queues = { email };
        let res = response();
        await getJobDetails(...endpointArgs(
            request({ queueName: 'email', jobId: 'missing' }),
            res,
        ));
        expect(res.statusCode).toBe(404);

        const job = {
            id: 'job-1',
            name: 'send',
            data: { recipient: 'crew@example.test' },
            opts: { attempts: 3 },
            progress: 100,
            attemptsMade: 1,
            failedReason: undefined,
            stacktrace: [],
            returnvalue: { delivered: true },
            timestamp: 1,
            processedOn: 2,
            finishedOn: 3,
            getState: vi.fn().mockResolvedValue('completed'),
        };
        email.getJob.mockResolvedValueOnce(job);
        res = response();
        await getJobDetails(...endpointArgs(
            request({ queueName: 'email', jobId: 'job-1' }),
            res,
        ));
        expect(res.body).toEqual(expect.objectContaining({
            id: 'job-1',
            state: 'completed',
            returnvalue: { delivered: true },
        }));

        email.getJob.mockRejectedValueOnce('job storage failed');
        res = response();
        await getJobDetails(...endpointArgs(
            request({ queueName: 'email', jobId: 'job-1' }),
            res,
        ));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: 'Failed to get job details',
            details: 'Unknown error',
        });
    });

    it('mounts the UI, health, and all queue management routes', () => {
        const app = {
            use: vi.fn(),
            get: vi.fn(),
            post: vi.fn(),
        };

        mountBullBoardRoutes(app as never);

        expect(app.get).toHaveBeenCalledTimes(2);
        expect(app.post).toHaveBeenCalledTimes(4);
        expect(app.get).toHaveBeenCalledWith(
            '/api/health/queues',
            'role:MANAGER',
            getQueueHealthEndpoint,
        );
        expect(app.post).toHaveBeenCalledWith(
            '/api/admin/queues/:queueName/retry-failed',
            'role:ADMIN',
            retryFailedJobs,
        );
        expect(mocks.logger.info).toHaveBeenCalledWith('Bull Board API routes mounted');
    });
});
