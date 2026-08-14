import { Worker } from 'bullmq';
import fs from 'fs';
import {
    checkRedisAvailability,
    closeQueues,
    initializeQueues,
    initializeRedisConnection,
    QUEUE_NAMES,
    isRedisAvailable,
    type QueueName,
} from '../queues';
import { createDocumentWorker } from './documentWorker';
import { createDocumentMalwareScanWorker } from './documentMalwareScanWorker';
import { createPredictionWorker } from './predictionWorker';
import { createPDFWorker } from './pdfWorker';
import logger from '../config/logger';
import { validateStorageStartup } from '../config/storage';
import {
    getDocumentMalwareStaleAfterMs,
    getMalwareScannerConfig,
} from '../config/malwareScanner';
import { isCutoverWriteBlocked } from '../config/cutover';
import {
    captureException as captureSentryException,
    flushSentry,
    initSentry,
} from '../config/sentry';
import {
    assertDocumentMalwareReconciliationHealthy,
    resolveDocumentMalwareReconciliationConfig,
    startDocumentMalwareReconciliationRuntime,
    stopDocumentMalwareReconciliationRuntime,
} from './documentMalwareReconciliationRuntime';

// Worker registry
const workers: Map<string, Worker<any>> = new Map();
export const WORKER_READY_FILE = '/tmp/neryth-worker-ready';

export function markWorkerQuiescedReadiness(
    writeReadyFile: (path: string, value: string, options: { mode: number }) => void =
        (path, value, options) => fs.writeFileSync(path, value, options),
    now: () => number = Date.now,
): void {
    writeReadyFile(WORKER_READY_FILE, String(now()), { mode: 0o600 });
}

interface ActiveWorkerDefinition {
    queueName: QueueName;
    createWorker: () => Worker<any>;
}

const ACTIVE_WORKER_DEFINITIONS: readonly ActiveWorkerDefinition[] = [
    {
        queueName: QUEUE_NAMES.DOCUMENT_PROCESSING,
        createWorker: createDocumentWorker,
    },
    {
        queueName: QUEUE_NAMES.DOCUMENT_MALWARE_SCAN,
        createWorker: createDocumentMalwareScanWorker,
    },
    {
        queueName: QUEUE_NAMES.PREDICTION_CALCULATION,
        createWorker: createPredictionWorker,
    },
    {
        queueName: QUEUE_NAMES.PDF_GENERATION,
        createWorker: createPDFWorker,
    },
];

export const ACTIVE_WORKER_QUEUE_NAMES: readonly QueueName[] = Object.freeze(
    ACTIVE_WORKER_DEFINITIONS.map(({ queueName }) => queueName),
);

export function clearWorkerReadiness(
    unlinkFile: (path: string) => void = (path) => fs.unlinkSync(path)
): void {
    try { unlinkFile(WORKER_READY_FILE); } catch { /* already absent */ }
}

/**
 * Initialize and start all BullMQ workers.
 * If Redis is not available, logs a warning and skips initialization.
 */
export async function initializeWorkers(): Promise<void> {
    if (!isRedisAvailable()) {
        logger.warn('⚠ Redis not available — BullMQ workers will NOT be started. Malware scanning, async PDF, document processing, and predictions are disabled. The API will still serve requests.');
        return;
    }

    logger.info('Initializing BullMQ workers...');

    try {
        for (const { queueName, createWorker } of ACTIVE_WORKER_DEFINITIONS) {
            workers.set(queueName, createWorker());
        }

        // Start all workers
        for (const [name, worker] of workers.entries()) {
            worker.run();
            logger.info(`Worker started: ${name}`);
        }

        logger.info('All BullMQ workers initialized successfully', {
            workerCount: workers.size,
            queues: Array.from(workers.keys()),
        });
        await startDocumentMalwareReconciliationRuntime();

    } catch (error) {
        logger.error('Failed to initialize workers', { error });
        throw error;
    }
}

/**
 * Setup graceful shutdown handlers for SIGTERM and SIGINT
 */
export function setupGracefulShutdown(): void {
    // This state belongs to the one handler set registered by the dedicated
    // worker entry point. Keeping it inside the registration prevents test or
    // accidental re-registration state from leaking across handler sets.
    let isShuttingDown = false;

    const shutdown = async (signal: string, exitCode: 0 | 1) => {
        if (isShuttingDown) {
            logger.warn('Shutdown already in progress, forcing exit...');
            return process.exit(1);
        }

        isShuttingDown = true;
        logger.info(`Received ${signal}, starting graceful shutdown...`);

        try {
            // Close all workers
            await gracefulShutdown();

            // Close all queues
            await closeQueues();

            // Flush telemetry only after queue and worker activity has stopped.
            await flushSentry();

            logger.info('Graceful shutdown completed');
            return process.exit(exitCode);
        } catch (error) {
            logger.error('Error during graceful shutdown', { error });
            return process.exit(1);
        }
    };

    process.on('SIGTERM', () => { void shutdown('SIGTERM', 0); });
    process.on('SIGINT', () => { void shutdown('SIGINT', 0); });

    // Also handle uncaught exceptions
    process.on('uncaughtException', (error) => {
        logger.error('Uncaught exception', { error });
        captureSentryException(error, { component: 'worker-process' });
        void shutdown('uncaughtException', 1);
    });

    process.on('unhandledRejection', (reason, promise) => {
        logger.error('Unhandled rejection', { reason, promise });
        captureSentryException(reason, { component: 'worker-process' });
        void shutdown('unhandledRejection', 1);
    });
}

/**
 * Gracefully shutdown all workers
 */
export async function gracefulShutdown(
    timeoutMs: number = 30000,
    clearReadiness: () => void = clearWorkerReadiness
): Promise<void> {
    clearReadiness();
    logger.info('Shutting down BullMQ workers...');

    await stopDocumentMalwareReconciliationRuntime();

    const shutdownPromises: Promise<void>[] = [];

    for (const [name, worker] of workers.entries()) {
        const shutdownPromise = (async () => {
            try {
                // Close worker with timeout
                await Promise.race([
                    worker.close(),
                    new Promise<void>((_, reject) =>
                        setTimeout(() => reject(new Error(`Worker ${name} close timeout`)), timeoutMs)
                    ),
                ]);
                logger.info(`Worker closed: ${name}`);
            } catch (error) {
                logger.error(`Failed to close worker ${name}`, { error });
                // Force close
                try {
                    await worker.close(true);
                } catch {
                    // Ignore force close errors
                }
            }
        })();

        shutdownPromises.push(shutdownPromise);
    }

    await Promise.allSettled(shutdownPromises);

    workers.clear();
    logger.info('All workers shut down');
}

/**
 * Get worker health status
 */
export interface WorkerHealth {
    name: string;
    isRunning: boolean;
    concurrency: number;
    processed: number;
    failed: number;
}

export async function getWorkersHealth(): Promise<WorkerHealth[]> {
    const health: WorkerHealth[] = [];

    for (const [name, worker] of workers.entries()) {
        try {
            const isRunning = worker.isRunning();

            health.push({
                name,
                isRunning,
                concurrency: worker.opts?.concurrency || 1,
                processed: 0, // BullMQ doesn't expose this directly, would need to track manually
                failed: 0,
            });
        } catch (error) {
            logger.error(`Failed to get health for worker ${name}`, { error });
            health.push({
                name,
                isRunning: false,
                concurrency: 0,
                processed: 0,
                failed: 0,
            });
        }
    }

    return health;
}

/**
 * Pause all workers (useful for maintenance)
 */
export async function pauseAllWorkers(): Promise<void> {
    logger.info('Pausing all workers...');

    for (const [name, worker] of workers.entries()) {
        try {
            await worker.pause();
            logger.info(`Worker paused: ${name}`);
        } catch (error) {
            logger.error(`Failed to pause worker ${name}`, { error });
        }
    }
}

/**
 * Resume all workers
 */
export async function resumeAllWorkers(): Promise<void> {
    logger.info('Resuming all workers...');

    for (const [name, worker] of workers.entries()) {
        try {
            await worker.resume();
            logger.info(`Worker resumed: ${name}`);
        } catch (error) {
            logger.error(`Failed to resume worker ${name}`, { error });
        }
    }
}

/**
 * Get a specific worker by name
 */
export function getWorker(name: string): Worker<any> | undefined {
    return workers.get(name);
}

/**
 * Check if workers are initialized
 */
export function areWorkersInitialized(): boolean {
    return workers.size > 0;
}

export interface WorkerBootstrapDependencies {
    checkRedisAvailability: () => Promise<boolean>;
    initializeRedisConnection: () => void;
    initializeQueues: () => void;
    initializeWorkers: () => Promise<void>;
    areWorkersInitialized: () => boolean;
    getWorkersHealth: () => Promise<WorkerHealth[]>;
}

const defaultBootstrapDependencies: WorkerBootstrapDependencies = {
    checkRedisAvailability,
    initializeRedisConnection,
    initializeQueues,
    initializeWorkers,
    areWorkersInitialized,
    getWorkersHealth,
};

/**
 * Start the dedicated worker process only after Redis is reachable, and fail
 * closed unless every declared BullMQ worker is actually running.
 */
export async function bootstrapWorkerContainer(
    dependencies: WorkerBootstrapDependencies = defaultBootstrapDependencies
): Promise<void> {
    if (!(await dependencies.checkRedisAvailability())) {
        throw new Error('Redis is unavailable; refusing to start an idle worker container');
    }

    dependencies.initializeRedisConnection();
    dependencies.initializeQueues();
    await dependencies.initializeWorkers();

    const health = await dependencies.getWorkersHealth();
    const expectedWorkerCount = Object.keys(QUEUE_NAMES).length;
    if (
        !dependencies.areWorkersInitialized() ||
        health.length !== expectedWorkerCount ||
        health.some((worker) => !worker.isRunning)
    ) {
        throw new Error(
            `Worker readiness failed: ${health.filter((worker) => worker.isRunning).length}/${expectedWorkerCount} running`
        );
    }
}

export interface WorkerReadinessDependencies {
    getWorkersHealth: () => Promise<WorkerHealth[]>;
    areWorkersInitialized: () => boolean;
    assertReconciliationHealthy: () => void;
    clearReadiness: () => void;
    writeReadyFile: (path: string, value: string, options: { mode: number }) => void;
    now: () => number;
}

const defaultReadinessDependencies: WorkerReadinessDependencies = {
    getWorkersHealth,
    areWorkersInitialized,
    assertReconciliationHealthy: assertDocumentMalwareReconciliationHealthy,
    clearReadiness: clearWorkerReadiness,
    writeReadyFile: (path, value, options) => fs.writeFileSync(path, value, options),
    now: Date.now,
};

export async function refreshWorkerReadiness(
    dependencies: WorkerReadinessDependencies = defaultReadinessDependencies
): Promise<void> {
    try {
        dependencies.assertReconciliationHealthy();
    } catch (error) {
        dependencies.clearReadiness();
        throw error;
    }
    const health = await dependencies.getWorkersHealth();
    const expectedWorkerCount = Object.keys(QUEUE_NAMES).length;
    if (
        !dependencies.areWorkersInitialized() ||
        health.length !== expectedWorkerCount ||
        health.some((worker) => !worker.isRunning)
    ) {
        dependencies.clearReadiness();
        throw new Error(
            `Worker heartbeat failed: ${health.filter((worker) => worker.isRunning).length}/${expectedWorkerCount} running`
        );
    }
    dependencies.writeReadyFile(WORKER_READY_FILE, String(dependencies.now()), { mode: 0o600 });
}

export interface WorkerProcessDependencies {
    initializeTelemetry: () => void;
    captureTelemetryException: (error: unknown, context: Record<string, unknown>) => void;
    flushTelemetry: () => Promise<void>;
    validateStartup: () => void;
    isWriteBlocked: () => boolean;
    bootstrap: () => Promise<void>;
    refreshReadiness: () => Promise<void>;
    markQuiescedReadiness: () => void;
    clearReadiness: () => void;
    registerShutdownHandlers: () => void;
    scheduleHeartbeat: (callback: () => Promise<void>, intervalMs: number) => unknown;
    logInfo: (message: string) => void;
    logDebug: (message: string, metadata: Record<string, unknown>) => void;
    logError: (message: string, metadata: Record<string, unknown>) => void;
    exit: (code: number) => never;
}

const defaultProcessDependencies: WorkerProcessDependencies = {
    initializeTelemetry: initSentry,
    captureTelemetryException: captureSentryException,
    flushTelemetry: flushSentry,
    validateStartup: () => {
        validateStorageStartup(process.env);
        getMalwareScannerConfig(process.env);
        getDocumentMalwareStaleAfterMs(process.env);
        resolveDocumentMalwareReconciliationConfig(process.env);
    },
    isWriteBlocked: isCutoverWriteBlocked,
    bootstrap: bootstrapWorkerContainer,
    refreshReadiness: refreshWorkerReadiness,
    markQuiescedReadiness: markWorkerQuiescedReadiness,
    clearReadiness: clearWorkerReadiness,
    registerShutdownHandlers: setupGracefulShutdown,
    scheduleHeartbeat: (callback, intervalMs) => setInterval(() => { void callback(); }, intervalMs),
    logInfo: (message) => logger.info(message),
    logDebug: (message, metadata) => logger.debug(message, metadata),
    logError: (message, metadata) => logger.error(message, metadata),
    exit: (code) => process.exit(code),
};

export async function runWorkerHeartbeat(dependencies: WorkerProcessDependencies): Promise<void> {
    try {
        await dependencies.refreshReadiness();
        dependencies.logDebug('Worker heartbeat', { initialized: true });
    } catch (error) {
        dependencies.clearReadiness();
        dependencies.captureTelemetryException(error, { component: 'worker-heartbeat' });
        dependencies.logError('Worker heartbeat failed', { error });
        try {
            await dependencies.flushTelemetry();
        } catch (telemetryError) {
            dependencies.logError('Worker telemetry flush failed', { error: telemetryError });
        }
        dependencies.exit(1);
    }
}

export async function startWorkerContainerProcess(
    dependencies: WorkerProcessDependencies = defaultProcessDependencies
): Promise<void> {
    // Docker can restart a process inside the same writable container layer.
    // Remove any heartbeat left by the previous process before probing Redis.
    dependencies.clearReadiness();
    // Process-level signal ownership belongs only to the dedicated worker entry
    // point. The API process has its own coordinated shutdown sequence.
    dependencies.registerShutdownHandlers();

    try {
        dependencies.initializeTelemetry();
        dependencies.validateStartup();
        if (dependencies.isWriteBlocked()) {
            dependencies.markQuiescedReadiness();
            dependencies.logInfo('Worker container is healthy and quiesced for cutover');
            dependencies.scheduleHeartbeat(async () => {
                dependencies.markQuiescedReadiness();
            }, 30 * 1000);
            return;
        }
        await dependencies.bootstrap();
        await dependencies.refreshReadiness();
        dependencies.logInfo('🔧 Worker container bootstrapped — listening on BullMQ queues');
        dependencies.scheduleHeartbeat(() => runWorkerHeartbeat(dependencies), 30 * 1000);
    } catch (error) {
        dependencies.clearReadiness();
        dependencies.captureTelemetryException(error, { component: 'worker-bootstrap' });
        dependencies.logError('💥 Worker bootstrap failed', { error });
        try {
            await dependencies.flushTelemetry();
        } catch (telemetryError) {
            dependencies.logError('Worker telemetry flush failed', { error: telemetryError });
        }
        dependencies.exit(1);
    }
}

// Export all worker creators for individual use
export {
    createDocumentWorker,
    createDocumentMalwareScanWorker,
    createPredictionWorker,
    createPDFWorker,
};

// Re-export queue names for convenience
export { QUEUE_NAMES } from '../queues';

// ───────────────────────────────────────────────────────────────────────────
// Self-bootstrap when this file is the main entry point (worker container).
//
// docker-compose.prod.yml runs the worker service with `node dist/workers/index.js`.
// Without this block the file only EXPORTS helpers and never actually starts a
// BullMQ Worker, so the process completes its top-level imports and exits with
// code 0 — Docker then restart-loops the container indefinitely (we observed
// 17 restarts before catching this). The Express API container has its own
// `initializeWorkers()` call from index.ts, so this block is dead code there.
// ───────────────────────────────────────────────────────────────────────────
if (require.main === module) {
    // Failures exit non-zero so Docker surfaces and restarts an unhealthy worker.
    void startWorkerContainerProcess();
}
