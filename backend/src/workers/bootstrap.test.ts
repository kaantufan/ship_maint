import { describe, expect, it, vi } from 'vitest';

const telemetryMocks = vi.hoisted(() => ({
    captureException: vi.fn(),
    flushSentry: vi.fn().mockResolvedValue(undefined),
    initSentry: vi.fn(),
}));

vi.mock('../config/sentry', () => telemetryMocks);

import {
    bootstrapWorkerContainer,
    clearWorkerReadiness,
    gracefulShutdown,
    refreshWorkerReadiness,
    setupGracefulShutdown,
    startWorkerContainerProcess,
    WORKER_READY_FILE,
    type WorkerBootstrapDependencies,
    type WorkerHealth,
    type WorkerProcessDependencies,
    type WorkerReadinessDependencies,
} from './index';

function health(isRunning = true): WorkerHealth[] {
    return ['document-processing', 'document-malware-scan', 'prediction-calculation', 'pdf-generation']
        .map((name) => ({ name, isRunning, concurrency: 1, processed: 0, failed: 0 }));
}

function dependencies(overrides: Partial<WorkerBootstrapDependencies> = {}): WorkerBootstrapDependencies {
    return {
        checkRedisAvailability: vi.fn().mockResolvedValue(true),
        initializeRedisConnection: vi.fn(),
        initializeQueues: vi.fn(),
        initializeWorkers: vi.fn().mockResolvedValue(undefined),
        areWorkersInitialized: vi.fn().mockReturnValue(true),
        getWorkersHealth: vi.fn().mockResolvedValue(health()),
        ...overrides,
    };
}

function readinessDependencies(
    overrides: Partial<WorkerReadinessDependencies> = {}
): WorkerReadinessDependencies {
    return {
        getWorkersHealth: vi.fn().mockResolvedValue(health()),
        areWorkersInitialized: vi.fn().mockReturnValue(true),
        assertReconciliationHealthy: vi.fn(),
        clearReadiness: vi.fn(),
        writeReadyFile: vi.fn(),
        now: vi.fn().mockReturnValue(1_725_000_000_000),
        ...overrides,
    };
}

function processDependencies(
    overrides: Partial<WorkerProcessDependencies> = {}
): WorkerProcessDependencies {
    return {
        initializeTelemetry: vi.fn(),
        captureTelemetryException: vi.fn(),
        flushTelemetry: vi.fn().mockResolvedValue(undefined),
        validateStartup: vi.fn(),
        isWriteBlocked: vi.fn().mockReturnValue(false),
        bootstrap: vi.fn().mockResolvedValue(undefined),
        refreshReadiness: vi.fn().mockResolvedValue(undefined),
        markQuiescedReadiness: vi.fn(),
        clearReadiness: vi.fn(),
        registerShutdownHandlers: vi.fn(),
        scheduleHeartbeat: vi.fn(),
        logInfo: vi.fn(),
        logDebug: vi.fn(),
        logError: vi.fn(),
        exit: vi.fn((code: number): never => {
            throw new Error(`process-exit:${code}`);
        }),
        ...overrides,
    };
}

describe('dedicated worker bootstrap', () => {
    it('initializes queues and all workers only after Redis is reachable', async () => {
        const deps = dependencies();

        await expect(bootstrapWorkerContainer(deps)).resolves.toBeUndefined();

        expect(deps.checkRedisAvailability).toHaveBeenCalledOnce();
        expect(deps.initializeRedisConnection).toHaveBeenCalledOnce();
        expect(deps.initializeQueues).toHaveBeenCalledOnce();
        expect(deps.initializeWorkers).toHaveBeenCalledOnce();
        expect(deps.getWorkersHealth).toHaveBeenCalledOnce();
        expect(deps.checkRedisAvailability).toHaveBeenCalledBefore(
            deps.initializeRedisConnection as ReturnType<typeof vi.fn>
        );
        expect(deps.initializeQueues).toHaveBeenCalledBefore(
            deps.initializeWorkers as ReturnType<typeof vi.fn>
        );
    });

    it('fails closed without creating an idle container when Redis is unavailable', async () => {
        const deps = dependencies({
            checkRedisAvailability: vi.fn().mockResolvedValue(false),
        });

        await expect(bootstrapWorkerContainer(deps)).rejects.toThrow('Redis is unavailable');
        expect(deps.initializeRedisConnection).not.toHaveBeenCalled();
        expect(deps.initializeQueues).not.toHaveBeenCalled();
        expect(deps.initializeWorkers).not.toHaveBeenCalled();
    });

    it('fails closed unless every declared worker is running', async () => {
        const partialHealth = health();
        partialHealth[3].isRunning = false;
        const deps = dependencies({
            getWorkersHealth: vi.fn().mockResolvedValue(partialHealth),
        });

        await expect(bootstrapWorkerContainer(deps)).rejects.toThrow('3/4 running');
    });

    it('fails closed when the worker registry was not initialized', async () => {
        const deps = dependencies({
            areWorkersInitialized: vi.fn().mockReturnValue(false),
        });

        await expect(bootstrapWorkerContainer(deps)).rejects.toThrow('Worker readiness failed');
    });

    it('fails closed when a declared worker is missing from health results', async () => {
        const deps = dependencies({
            getWorkersHealth: vi.fn().mockResolvedValue(health().slice(0, 3)),
        });

        await expect(bootstrapWorkerContainer(deps)).rejects.toThrow('3/4 running');
    });
});

describe('worker readiness heartbeat', () => {
    it('removes the exact readiness file and tolerates an already-missing file', () => {
        const unlinkFile = vi.fn();
        clearWorkerReadiness(unlinkFile);

        expect(unlinkFile).toHaveBeenCalledWith(WORKER_READY_FILE);
        expect(() => clearWorkerReadiness(() => {
            throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        })).not.toThrow();
    });

    it('removes readiness before graceful shutdown completes', async () => {
        const clearReadiness = vi.fn();

        await gracefulShutdown(10, clearReadiness);

        expect(clearReadiness).toHaveBeenCalledOnce();
    });

    it('writes a mode-0600 timestamp only when all four active workers are running', async () => {
        const deps = readinessDependencies();

        await expect(refreshWorkerReadiness(deps)).resolves.toBeUndefined();

        expect(deps.clearReadiness).not.toHaveBeenCalled();
        expect(deps.writeReadyFile).toHaveBeenCalledWith(
            WORKER_READY_FILE,
            '1725000000000',
            { mode: 0o600 }
        );
    });

    it.each([
        {
            name: 'registry is empty',
            overrides: { areWorkersInitialized: vi.fn().mockReturnValue(false) },
            message: '4/4 running',
        },
        {
            name: 'one worker is absent',
            overrides: { getWorkersHealth: vi.fn().mockResolvedValue(health().slice(0, 3)) },
            message: '3/4 running',
        },
        {
            name: 'one worker stopped',
            overrides: {
                getWorkersHealth: vi.fn().mockResolvedValue(
                    health().map((worker, index) => ({ ...worker, isRunning: index !== 1 }))
                ),
            },
            message: '3/4 running',
        },
    ])('clears readiness and fails closed when $name', async ({ overrides, message }) => {
        const deps = readinessDependencies(overrides);

        await expect(refreshWorkerReadiness(deps)).rejects.toThrow(message);

        expect(deps.clearReadiness).toHaveBeenCalledOnce();
        expect(deps.writeReadyFile).not.toHaveBeenCalled();
    });

    it('fails readiness before publication when reconciliation is unhealthy', async () => {
        const deps = readinessDependencies({
            assertReconciliationHealthy: vi.fn(() => {
                throw new Error('DOCUMENT_MALWARE_RECONCILIATION_UNHEALTHY');
            }),
        });

        await expect(refreshWorkerReadiness(deps)).rejects.toThrow(
            'DOCUMENT_MALWARE_RECONCILIATION_UNHEALTHY',
        );
        expect(deps.clearReadiness).toHaveBeenCalledOnce();
        expect(deps.getWorkersHealth).not.toHaveBeenCalled();
        expect(deps.writeReadyFile).not.toHaveBeenCalled();
    });
});

describe('dedicated worker process lifecycle', () => {
    it('drains on a normal shutdown signal and exits zero', async () => {
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        telemetryMocks.captureException.mockClear();
        telemetryMocks.flushSentry.mockClear();
        const processOn = vi.spyOn(process, 'on').mockImplementation((event, listener) => {
            handlers.set(String(event), listener as (...args: unknown[]) => unknown);
            return process;
        });
        const processExit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        setupGracefulShutdown();
        handlers.get('SIGTERM')?.();
        await vi.waitFor(() => expect(processExit).toHaveBeenCalledWith(0));

        expect(telemetryMocks.captureException).not.toHaveBeenCalled();
        expect(telemetryMocks.flushSentry).toHaveBeenCalledOnce();
        processExit.mockRestore();
        processOn.mockRestore();
    });

    it('exits non-zero when telemetry flush fails during normal shutdown', async () => {
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        telemetryMocks.flushSentry.mockReset().mockRejectedValueOnce(new Error('flush failed'));
        const processOn = vi.spyOn(process, 'on').mockImplementation((event, listener) => {
            handlers.set(String(event), listener as (...args: unknown[]) => unknown);
            return process;
        });
        const processExit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

        setupGracefulShutdown();
        handlers.get('SIGINT')?.();
        await vi.waitFor(() => expect(processExit).toHaveBeenCalledWith(1));

        expect(processExit).not.toHaveBeenCalledWith(0);
        processExit.mockRestore();
        processOn.mockRestore();
        telemetryMocks.flushSentry.mockReset().mockResolvedValue(undefined);
    });

    it('captures an unhandled rejection, drains dependencies, and exits non-zero', async () => {
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        telemetryMocks.captureException.mockClear();
        telemetryMocks.flushSentry.mockClear();
        const processOn = vi.spyOn(process, 'on').mockImplementation((event, listener) => {
            handlers.set(String(event), listener as (...args: unknown[]) => unknown);
            return process;
        });
        const processExit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
        setupGracefulShutdown();
        const rejection = new Error('background task rejected');
        const promise = Promise.resolve();

        handlers.get('unhandledRejection')?.(rejection, promise);
        await vi.waitFor(() => expect(processExit).toHaveBeenCalledWith(1));

        expect(telemetryMocks.captureException).toHaveBeenCalledWith(rejection, {
            component: 'worker-process',
        });
        expect(telemetryMocks.flushSentry).toHaveBeenCalledOnce();
        processExit.mockRestore();
        processOn.mockRestore();
    });

    it('captures uncaught exceptions, drains dependencies, and forces a duplicate shutdown signal', async () => {
        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        telemetryMocks.captureException.mockClear();
        telemetryMocks.flushSentry.mockClear();
        const processOn = vi.spyOn(process, 'on').mockImplementation((event, listener) => {
            handlers.set(String(event), listener as (...args: unknown[]) => unknown);
            return process;
        });
        const processExit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
        const failure = new Error('uncaught worker failure');

        setupGracefulShutdown();
        handlers.get('uncaughtException')?.(failure);
        await vi.waitFor(() => expect(processExit).toHaveBeenCalledWith(1));
        handlers.get('SIGTERM')?.();
        await vi.waitFor(() => expect(processExit).toHaveBeenCalledTimes(2));

        expect(telemetryMocks.captureException).toHaveBeenCalledWith(failure, {
            component: 'worker-process',
        });
        expect(telemetryMocks.flushSentry).toHaveBeenCalledOnce();
        expect(processExit).toHaveBeenNthCalledWith(1, 1);
        expect(processExit).toHaveBeenNthCalledWith(2, 1);

        processExit.mockRestore();
        processOn.mockRestore();
    });

    it('stays healthy without connecting to Redis or claiming work while cutover writes are blocked', async () => {
        let heartbeat: (() => Promise<void>) | undefined;
        const deps = processDependencies({
            isWriteBlocked: vi.fn().mockReturnValue(true),
            scheduleHeartbeat: vi.fn((callback: () => Promise<void>) => {
                heartbeat = callback;
                return 1;
            }),
        });

        await expect(startWorkerContainerProcess(deps)).resolves.toBeUndefined();

        expect(deps.validateStartup).toHaveBeenCalledOnce();
        expect(deps.bootstrap).not.toHaveBeenCalled();
        expect(deps.refreshReadiness).not.toHaveBeenCalled();
        expect(deps.markQuiescedReadiness).toHaveBeenCalledOnce();
        expect(deps.logInfo).toHaveBeenCalledWith('Worker container is healthy and quiesced for cutover');
        await expect(heartbeat?.()).resolves.toBeUndefined();
        expect(deps.markQuiescedReadiness).toHaveBeenCalledTimes(2);
    });

    it('clears stale readiness, bootstraps, and schedules a successful heartbeat', async () => {
        let heartbeat: (() => Promise<void>) | undefined;
        const deps = processDependencies({
            scheduleHeartbeat: vi.fn((callback: () => Promise<void>) => {
                heartbeat = callback;
                return 1;
            }),
        });

        await expect(startWorkerContainerProcess(deps)).resolves.toBeUndefined();

        expect(deps.clearReadiness).toHaveBeenCalledOnce();
        expect(deps.registerShutdownHandlers).toHaveBeenCalledOnce();
        expect(deps.initializeTelemetry).toHaveBeenCalledOnce();
        expect(deps.initializeTelemetry).toHaveBeenCalledBefore(
            deps.validateStartup as ReturnType<typeof vi.fn>
        );
        expect(deps.validateStartup).toHaveBeenCalledOnce();
        expect(deps.bootstrap).toHaveBeenCalledOnce();
        expect(deps.validateStartup).toHaveBeenCalledBefore(
            deps.bootstrap as ReturnType<typeof vi.fn>
        );
        expect(deps.refreshReadiness).toHaveBeenCalledOnce();
        expect(deps.logInfo).toHaveBeenCalledWith(
            '🔧 Worker container bootstrapped — listening on BullMQ queues'
        );
        expect(deps.scheduleHeartbeat).toHaveBeenCalledWith(expect.any(Function), 30_000);
        expect(deps.exit).not.toHaveBeenCalled();

        await expect(heartbeat?.()).resolves.toBeUndefined();
        expect(deps.refreshReadiness).toHaveBeenCalledTimes(2);
        expect(deps.logDebug).toHaveBeenCalledWith('Worker heartbeat', { initialized: true });
    });

    it('fails before queue bootstrap when production storage validation rejects startup', async () => {
        const storageError = new Error('Production storage requires STORAGE_PROVIDER=s3');
        const exit = vi.fn((code: number): never => {
            throw new Error(`process-exit:${code}`);
        });
        const deps = processDependencies({
            validateStartup: vi.fn(() => { throw storageError; }),
            exit,
        });

        await expect(startWorkerContainerProcess(deps)).rejects.toThrow('process-exit:1');

        expect(deps.bootstrap).not.toHaveBeenCalled();
        expect(deps.refreshReadiness).not.toHaveBeenCalled();
        expect(deps.clearReadiness).toHaveBeenCalledTimes(2);
        expect(deps.logError).toHaveBeenCalledWith('💥 Worker bootstrap failed', {
            error: storageError,
        });
        expect(deps.captureTelemetryException).toHaveBeenCalledWith(storageError, {
            component: 'worker-bootstrap',
        });
        expect(deps.flushTelemetry).toHaveBeenCalledOnce();
        expect(deps.flushTelemetry).toHaveBeenCalledBefore(exit);
    });

    it('clears readiness and exits non-zero when initial bootstrap fails', async () => {
        const bootstrapError = new Error('redis unavailable');
        const deps = processDependencies({
            bootstrap: vi.fn().mockRejectedValue(bootstrapError),
        });

        await expect(startWorkerContainerProcess(deps)).rejects.toThrow('process-exit:1');

        expect(deps.clearReadiness).toHaveBeenCalledTimes(2);
        expect(deps.refreshReadiness).not.toHaveBeenCalled();
        expect(deps.logError).toHaveBeenCalledWith('💥 Worker bootstrap failed', {
            error: bootstrapError,
        });
        expect(deps.exit).toHaveBeenCalledWith(1);
    });

    it('still exits fail-closed when telemetry flush rejects during bootstrap failure reporting', async () => {
        const bootstrapError = new Error('redis unavailable');
        const flushError = new Error('telemetry transport unavailable');
        const deps = processDependencies({
            bootstrap: vi.fn().mockRejectedValue(bootstrapError),
            flushTelemetry: vi.fn().mockRejectedValue(flushError),
        });

        await expect(startWorkerContainerProcess(deps)).rejects.toThrow('process-exit:1');

        expect(deps.captureTelemetryException).toHaveBeenCalledWith(bootstrapError, {
            component: 'worker-bootstrap',
        });
        expect(deps.logError).toHaveBeenCalledWith('Worker telemetry flush failed', {
            error: flushError,
        });
        expect(deps.exit).toHaveBeenCalledWith(1);
    });

    it('clears readiness and exits non-zero when a scheduled heartbeat fails', async () => {
        let heartbeat: (() => Promise<void>) | undefined;
        const heartbeatError = new Error('worker stopped');
        const exit = vi.fn((code: number): never => {
            throw new Error(`process-exit:${code}`);
        });
        const refreshReadiness = vi.fn()
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(heartbeatError);
        const deps = processDependencies({
            refreshReadiness,
            exit,
            scheduleHeartbeat: vi.fn((callback: () => Promise<void>) => {
                heartbeat = callback;
                return 1;
            }),
        });

        await startWorkerContainerProcess(deps);
        await expect(heartbeat?.()).rejects.toThrow('process-exit:1');

        expect(deps.clearReadiness).toHaveBeenCalledTimes(2);
        expect(deps.logError).toHaveBeenCalledWith('Worker heartbeat failed', {
            error: heartbeatError,
        });
        expect(deps.captureTelemetryException).toHaveBeenCalledWith(heartbeatError, {
            component: 'worker-heartbeat',
        });
        expect(deps.flushTelemetry).toHaveBeenCalledOnce();
        expect(deps.flushTelemetry).toHaveBeenCalledBefore(exit);
        expect(deps.exit).toHaveBeenCalledWith(1);
    });

    it('still exits fail-closed when telemetry flush rejects after a heartbeat failure', async () => {
        let heartbeat: (() => Promise<void>) | undefined;
        const heartbeatError = new Error('worker stopped');
        const flushError = new Error('telemetry transport unavailable');
        const deps = processDependencies({
            refreshReadiness: vi.fn()
                .mockResolvedValueOnce(undefined)
                .mockRejectedValueOnce(heartbeatError),
            flushTelemetry: vi.fn().mockRejectedValue(flushError),
            scheduleHeartbeat: vi.fn((callback: () => Promise<void>) => {
                heartbeat = callback;
                return 1;
            }),
        });

        await startWorkerContainerProcess(deps);
        await expect(heartbeat?.()).rejects.toThrow('process-exit:1');

        expect(deps.captureTelemetryException).toHaveBeenCalledWith(heartbeatError, {
            component: 'worker-heartbeat',
        });
        expect(deps.logError).toHaveBeenCalledWith('Worker telemetry flush failed', {
            error: flushError,
        });
        expect(deps.exit).toHaveBeenCalledWith(1);
    });
});
