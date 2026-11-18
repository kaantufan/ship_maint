/**
 * AI Provider Service
 *
 * Factory pattern for creating chat and embedding models from
 * multiple providers: OpenAI, Anthropic, and Ollama.
 *
 * Uses LangChain.js abstractions for consistent interfaces.
 */

import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import { Ollama } from '@langchain/ollama';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Embeddings } from '@langchain/core/embeddings';
import { getAIConfig, AIProvider, ChatbotType, CHATBOT_SYSTEM_PROMPTS } from '../../config/aiConfig';
import { ErrorCode } from '../../utils/errors';
import logger from '../../config/logger';
import { AI_PROMPT_MAX_INPUT_TOKENS } from './promptBudget';

export const AI_PROVIDER_RUNTIME_LIMITS = Object.freeze({
    requestTimeoutMs: 30_000,
    maxAttempts: 3,
    maxInputTokens: AI_PROMPT_MAX_INPUT_TOKENS,
    maxOutputTokens: 1_000,
    streamChunkTimeoutMs: 30_000,
    streamTotalTimeoutMs: 90_000,
});

const RETRYABLE_HTTP_STATUS = new Set([408, 409, 425, 429]);

function providerErrorRecord(error: unknown): Record<string, unknown> {
    return typeof error === 'object' && error !== null
        ? error as Record<string, unknown>
        : {};
}

function providerHttpStatus(error: unknown): number | null {
    const record = providerErrorRecord(error);
    const response = providerErrorRecord(record.response);
    const cause = providerErrorRecord(record.cause);
    const causeResponse = providerErrorRecord(cause.response);
    for (const candidate of [
        record.status,
        record.statusCode,
        response.status,
        cause.status,
        cause.statusCode,
        causeResponse.status,
    ]) {
        const numeric = typeof candidate === 'string' ? Number(candidate) : candidate;
        if (typeof numeric === 'number' && Number.isInteger(numeric)) return numeric;
    }
    return null;
}

/**
 * Retry only transient provider failures. Permanent 4xx responses fail on the
 * first attempt; 408/409/425/429 and 5xx/network failures use LangChain's
 * bounded exponential backoff.
 */
export function isRetryableProviderError(error: unknown): boolean {
    const record = providerErrorRecord(error);
    const cause = providerErrorRecord(record.cause);
    const name = String(record.name ?? cause.name ?? '');
    const message = String(record.message ?? cause.message ?? '');
    if (
        name === 'AbortError'
        || message.startsWith('AbortError')
        || message.startsWith('Cancel')
    ) {
        return false;
    }

    const status = providerHttpStatus(error);
    if (status === null) return true;
    if (status >= 500) return true;
    if (status >= 400 && status < 500) return RETRYABLE_HTTP_STATUS.has(status);
    return false;
}

function assertRetryableProviderError(error: unknown): void {
    if (!isRetryableProviderError(error)) throw error;
}

function boundedProviderFetch(
    input: string | URL | Request,
    init: RequestInit = {},
): Promise<Response> {
    const timeoutSignal = AbortSignal.timeout(
        AI_PROVIDER_RUNTIME_LIMITS.requestTimeoutMs,
    );
    const signal = init.signal
        ? AbortSignal.any([init.signal, timeoutSignal])
        : timeoutSignal;
    return fetch(input, { ...init, signal });
}

const PROVIDER_RETRY_OPTIONS = Object.freeze({
    maxRetries: AI_PROVIDER_RUNTIME_LIMITS.maxAttempts - 1,
    onFailedAttempt: assertRetryableProviderError,
});

/** Custom error class for AI provider failures */
export class AIProviderError extends Error {
    constructor(
        message: string,
        public readonly provider: AIProvider,
        public readonly code: string = ErrorCode.SERVICE_UNAVAILABLE
    ) {
        super(message);
        this.name = 'AIProviderError';
    }
}

type QueuedRequestState = 'queued' | 'admitted' | 'timed_out' | 'aborted';

interface QueuedRequest {
    resolve: () => void;
    reject: (error: AIProviderError) => void;
    deadlineMs: number;
    provider: AIProvider;
    state: QueuedRequestState;
    abortSignal?: AbortSignal;
    abortHandler?: () => void;
}

interface DailyTokenReservation {
    windowId: number;
    tokens: number;
    state: 'reserved' | 'committed' | 'released';
}

interface RateLimitLease {
    commit(): void;
    release(): void;
}

/** Rate limit tracking for admission and token usage. */
interface RateLimitState {
    activeRequests: number;
    requestsThisMinute: number;
    tokensToday: number;
    reservedTokensToday: number;
    dayWindowId: number;
    lastMinuteReset: Date;
    lastDayReset: Date;
    queue: QueuedRequest[];
    wakeTimer: ReturnType<typeof setTimeout> | null;
}

const rateLimitState: RateLimitState = {
    activeRequests: 0,
    requestsThisMinute: 0,
    tokensToday: 0,
    reservedTokensToday: 0,
    dayWindowId: 0,
    lastMinuteReset: new Date(),
    lastDayReset: new Date(),
    queue: [],
    wakeTimer: null,
};

const MINUTE_WINDOW_MS = 60000;
const DAY_WINDOW_MS = 86400000;
const PROVIDER_HEALTH_CACHE_TTL_MS = 5000;
const PROVIDER_HEALTH_TOKEN_ESTIMATE = 3;

interface ProviderHealthStatus {
    healthy: boolean;
    provider: AIProvider;
    embeddingModel: string;
    chatModel: string;
    error?: string;
}

interface ProviderHealthCacheEntry {
    key: string;
    expiresAtMs: number;
    value: ProviderHealthStatus;
}

let providerHealthCache: ProviderHealthCacheEntry | null = null;
let providerHealthInFlight: {
    key: string;
    promise: Promise<ProviderHealthStatus>;
} | null = null;

/**
 * Reset rate limit counters if needed based on time windows.
 */
function resetRateLimitsIfNeeded(nowMs: number = Date.now()): void {
    // Reset minute counter
    const minuteDiff = nowMs - rateLimitState.lastMinuteReset.getTime();
    if (minuteDiff >= MINUTE_WINDOW_MS) {
        rateLimitState.requestsThisMinute = 0;
        rateLimitState.lastMinuteReset = new Date(nowMs);
    }

    // Reset day counter
    const dayDiff = nowMs - rateLimitState.lastDayReset.getTime();
    if (dayDiff >= DAY_WINDOW_MS) {
        rateLimitState.tokensToday = 0;
        rateLimitState.reservedTokensToday = 0;
        rateLimitState.dayWindowId += 1;
        rateLimitState.lastDayReset = new Date(nowMs);
    }
}

function reserveDailyTokenBudget(
    tokenEstimate: number,
    config: ReturnType<typeof getAIConfig>
): DailyTokenReservation | null {
    resetRateLimitsIfNeeded();
    if (tokenEstimate <= 0) return null;
    if (!Number.isFinite(tokenEstimate) || tokenEstimate > Number.MAX_SAFE_INTEGER) {
        throw new AIProviderError(
            'AI provider token estimate is invalid',
            config.provider,
            ErrorCode.RATE_LIMITED,
        );
    }
    const perAttemptTokens = Math.ceil(tokenEstimate);
    if (perAttemptTokens > Math.floor(
        Number.MAX_SAFE_INTEGER / AI_PROVIDER_RUNTIME_LIMITS.maxAttempts,
    )) {
        throw new AIProviderError(
            'AI provider retry token reservation is unsafe',
            config.provider,
            ErrorCode.RATE_LIMITED,
        );
    }
    // The SDK can make three total attempts. Reserve and commit the complete
    // worst-case exposure so retries can never bypass the prepaid daily cap.
    const retryAdjustedTokens = perAttemptTokens
        * AI_PROVIDER_RUNTIME_LIMITS.maxAttempts;

    const projectedUsage = rateLimitState.tokensToday +
        rateLimitState.reservedTokensToday +
        retryAdjustedTokens;
    if (projectedUsage > config.rateLimit.tokenBudgetPerDay) {
        throw new AIProviderError(
            'Daily token budget exceeded',
            config.provider,
            ErrorCode.RATE_LIMITED
        );
    }

    rateLimitState.reservedTokensToday += retryAdjustedTokens;
    return {
        windowId: rateLimitState.dayWindowId,
        tokens: retryAdjustedTokens,
        state: 'reserved',
    };
}

function releaseDailyTokenReservation(reservation: DailyTokenReservation | null): void {
    if (!reservation || reservation.state !== 'reserved') return;

    resetRateLimitsIfNeeded();
    if (reservation.windowId === rateLimitState.dayWindowId) {
        rateLimitState.reservedTokensToday = Math.max(
            0,
            rateLimitState.reservedTokensToday - reservation.tokens
        );
    }
    reservation.state = 'released';
}

function commitDailyTokenReservation(reservation: DailyTokenReservation | null): void {
    if (!reservation || reservation.state !== 'reserved') return;

    resetRateLimitsIfNeeded();
    if (reservation.windowId === rateLimitState.dayWindowId) {
        rateLimitState.reservedTokensToday = Math.max(
            0,
            rateLimitState.reservedTokensToday - reservation.tokens
        );
        rateLimitState.tokensToday += reservation.tokens;
    }
    reservation.state = 'committed';
}

function hasAdmissionCapacity(config: ReturnType<typeof getAIConfig>): boolean {
    return rateLimitState.activeRequests < config.rateLimit.maxConcurrent &&
        rateLimitState.requestsThisMinute < config.rateLimit.maxRequestsPerMinute;
}

function reserveAdmissionSlot(): void {
    rateLimitState.activeRequests += 1;
    rateLimitState.requestsThisMinute += 1;
}

function clearWakeTimer(): void {
    if (rateLimitState.wakeTimer) {
        clearTimeout(rateLimitState.wakeTimer);
        rateLimitState.wakeTimer = null;
    }
}

function createAdmissionAbortError(provider: AIProvider): AIProviderError {
    return new AIProviderError(
        'AI provider request aborted',
        provider,
        ErrorCode.SERVICE_UNAVAILABLE
    );
}

function detachQueuedAbortHandler(waiter: QueuedRequest): void {
    if (waiter.abortSignal && waiter.abortHandler) {
        waiter.abortSignal.removeEventListener('abort', waiter.abortHandler);
    }
    waiter.abortHandler = undefined;
}

function expireQueuedRequests(nowMs: number): void {
    for (let index = 0; index < rateLimitState.queue.length;) {
        const waiter = rateLimitState.queue[index];
        if (waiter.state !== 'queued') {
            rateLimitState.queue.splice(index, 1);
            continue;
        }
        if (waiter.deadlineMs > nowMs) {
            index += 1;
            continue;
        }

        rateLimitState.queue.splice(index, 1);
        waiter.state = 'timed_out';
        detachQueuedAbortHandler(waiter);
        waiter.reject(new AIProviderError(
            'AI provider queue wait timed out',
            waiter.provider,
            ErrorCode.RATE_LIMITED
        ));
    }
}

function scheduleNextWake(nowMs: number): void {
    clearWakeTimer();
    if (rateLimitState.queue.length === 0) return;

    const config = getAIConfig();
    let nextWakeMs = rateLimitState.queue[0].deadlineMs;
    for (let index = 1; index < rateLimitState.queue.length; index += 1) {
        nextWakeMs = Math.min(nextWakeMs, rateLimitState.queue[index].deadlineMs);
    }

    if (rateLimitState.requestsThisMinute >= config.rateLimit.maxRequestsPerMinute) {
        nextWakeMs = Math.min(
            nextWakeMs,
            rateLimitState.lastMinuteReset.getTime() + MINUTE_WINDOW_MS
        );
    }

    rateLimitState.wakeTimer = setTimeout(() => {
        rateLimitState.wakeTimer = null;
        runAdmissionScheduler();
    }, Math.max(1, nextWakeMs - nowMs));
    rateLimitState.wakeTimer.unref();
}

/**
 * The single queue wake-up scheduler. Releases call it synchronously and the
 * timer calls it for queue deadlines or minute-window rollover.
 */
function runAdmissionScheduler(): void {
    clearWakeTimer();
    const nowMs = Date.now();
    const config = getAIConfig();

    resetRateLimitsIfNeeded(nowMs);
    expireQueuedRequests(nowMs);

    while (rateLimitState.queue.length > 0 && hasAdmissionCapacity(config)) {
        const waiter = rateLimitState.queue.shift();
        if (!waiter || waiter.state !== 'queued') continue;

        waiter.state = 'admitted';
        detachQueuedAbortHandler(waiter);
        reserveAdmissionSlot();
        waiter.resolve();
    }

    scheduleNextWake(nowMs);
}

/** Acquire one rate-limit slot or join the bounded FIFO queue. */
function acquireRateLimitSlot(signal?: AbortSignal): Promise<void> {
    const config = getAIConfig();

    if (signal?.aborted) {
        throw createAdmissionAbortError(config.provider);
    }

    runAdmissionScheduler();

    // Never bypass existing waiters, even if capacity became available between
    // scheduler runs.
    if (rateLimitState.queue.length === 0 && hasAdmissionCapacity(config)) {
        reserveAdmissionSlot();
        return Promise.resolve();
    }

    if (rateLimitState.queue.length >= config.rateLimit.maxQueuedRequests) {
        throw new AIProviderError(
            'AI provider request queue is full',
            config.provider,
            ErrorCode.RATE_LIMITED
        );
    }

    return new Promise<void>((resolve, reject) => {
        const waiter: QueuedRequest = {
            resolve,
            reject,
            deadlineMs: Date.now() + config.rateLimit.maxQueueWaitMs,
            provider: config.provider,
            state: 'queued',
            abortSignal: signal,
        };
        waiter.abortHandler = () => {
            if (waiter.state !== 'queued') return;
            const queueIndex = rateLimitState.queue.indexOf(waiter);
            if (queueIndex >= 0) rateLimitState.queue.splice(queueIndex, 1);
            waiter.state = 'aborted';
            detachQueuedAbortHandler(waiter);
            reject(createAdmissionAbortError(waiter.provider));
            runAdmissionScheduler();
        };

        rateLimitState.queue.push(waiter);
        if (signal) {
            signal.addEventListener('abort', waiter.abortHandler, { once: true });
            // Close the narrow race between the initial check and listener setup.
            if (signal.aborted) waiter.abortHandler();
        }
        runAdmissionScheduler();
    });
}

/**
 * Release rate limit slot and process queue.
 */
function releaseRateLimitSlot(): void {
    if (rateLimitState.activeRequests > 0) {
        rateLimitState.activeRequests -= 1;
    }
    runAdmissionScheduler();
}

async function acquireRateLimitLease(
    estimatedTokens?: number,
    signal?: AbortSignal
): Promise<RateLimitLease> {
    const config = getAIConfig();
    const tokenEstimate = estimatedTokens ?? 0;
    const tokenReservation = reserveDailyTokenBudget(tokenEstimate, config);
    let slotAcquired = false;

    try {
        await acquireRateLimitSlot(signal);
        slotAcquired = true;
        if (signal?.aborted) throw createAdmissionAbortError(config.provider);
    } catch (error) {
        if (slotAcquired) releaseRateLimitSlot();
        releaseDailyTokenReservation(tokenReservation);
        throw error;
    }

    let settled = false;
    const settle = (successful: boolean): void => {
        if (settled) return;
        settled = true;
        try {
            if (successful) commitDailyTokenReservation(tokenReservation);
            else releaseDailyTokenReservation(tokenReservation);
        } finally {
            releaseRateLimitSlot();
        }
    };

    return {
        commit: () => settle(true),
        release: () => settle(false),
    };
}

/**
 * Execute a function with rate limiting.
 */
export async function withRateLimit<T>(
    fn: () => Promise<T>,
    estimatedTokens?: number,
    options: { signal?: AbortSignal } = {},
): Promise<T> {
    // The signal only bounds queue admission; fn must honour it once dispatched.
    const lease = await acquireRateLimitLease(estimatedTokens, options.signal);

    try {
        // Invocation is the last boundary we can prove before an SDK may send
        // a billable request. A rejection carries no per-attempt receipt, so
        // keep the complete retry reservation instead of assuming zero usage.
        return await fn();
    } finally {
        lease.commit();
    }
}

function nextIteratorWithAbort<T>(
    iterator: AsyncIterator<T>,
    signal: AbortSignal,
    provider: AIProvider,
): Promise<IteratorResult<T>> {
    return new Promise<IteratorResult<T>>((resolve, reject) => {
        let settled = false;
        const cleanup = () => signal.removeEventListener('abort', handleAbort);
        const handleAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(createAdmissionAbortError(provider));
        };
        const resolveNext = (result: IteratorResult<T>) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(result);
        };
        const rejectNext = (error: unknown) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        };

        signal.addEventListener('abort', handleAbort, { once: true });
        if (signal.aborted) {
            handleAbort();
            return;
        }

        // Both branches are attached directly to the provider promise. A late
        // rejection after abort remains observed and cannot become unhandled.
        let nextPromise: Promise<IteratorResult<T>>;
        try {
            nextPromise = Promise.resolve(iterator.next());
        } catch (error) {
            rejectNext(error);
            return;
        }
        void nextPromise.then(resolveNext, rejectNext);
    });
}

async function closeProviderIterator<T>(
    iterator: AsyncIterator<T>,
    signal?: AbortSignal,
): Promise<void> {
    if (!iterator.return) return;

    try {
        const returnPromise = Promise.resolve(iterator.return());
        if (signal?.aborted) {
            // The provider already received the same abort signal. Observe a
            // late return rejection, but do not let a broken transport keep the
            // application lease and quota reservation pending forever.
            void returnPromise.catch(() => undefined);
            return;
        }
        await returnPromise;
    } catch (error) {
        if (!signal?.aborted) throw error;
    }
}

function observeLateSetupCleanup<T>(
    value: T,
    cleanup?: (lateValue: T) => void | Promise<void>,
): void {
    if (!cleanup) return;

    try {
        void Promise.resolve(cleanup(value)).catch(() => undefined);
    } catch {
        // Setup has already been aborted and its lease released. Cleanup is
        // best-effort here, but every synchronous/asynchronous failure remains
        // contained so it cannot surface as an unhandled rejection.
    }
}

function raceProviderSetupWithAbort<T>(
    setup: () => T | Promise<T>,
    signal: AbortSignal,
    provider: AIProvider,
    cleanupLateResolve?: (lateValue: T) => void | Promise<void>,
): Promise<T> {
    if (signal.aborted) {
        return Promise.reject(createAdmissionAbortError(provider));
    }

    return new Promise<T>((resolve, reject) => {
        let state: 'pending' | 'aborted' | 'settled' = 'pending';
        const detachAbortHandler = () => signal.removeEventListener('abort', handleAbort);
        const handleAbort = () => {
            if (state !== 'pending') return;
            state = 'aborted';
            detachAbortHandler();
            reject(createAdmissionAbortError(provider));
        };

        signal.addEventListener('abort', handleAbort, { once: true });
        if (signal.aborted) {
            handleAbort();
            return;
        }

        let setupPromise: Promise<T>;
        try {
            setupPromise = Promise.resolve(setup());
        } catch (error) {
            state = 'settled';
            detachAbortHandler();
            reject(error);
            return;
        }

        // Attach both handlers directly. If abort wins, a late rejection is
        // still observed and a late value receives detached cleanup without
        // keeping the application admission lease alive.
        void setupPromise.then(
            value => {
                if (state === 'aborted') {
                    observeLateSetupCleanup(value, cleanupLateResolve);
                    return;
                }
                if (state !== 'pending') return;
                state = 'settled';
                detachAbortHandler();
                resolve(value);
            },
            error => {
                if (state !== 'pending') return;
                state = 'settled';
                detachAbortHandler();
                reject(error);
            },
        );
    });
}

function closeLateProviderIterable<T>(
    iterable: AsyncIterable<T>,
    signal: AbortSignal,
): void {
    try {
        const iterator = iterable[Symbol.asyncIterator]();
        void closeProviderIterator(iterator, signal).catch(() => undefined);
    } catch {
        // The owning request has already settled. A malformed late iterable
        // cannot be allowed to re-open or reject that completed request.
    }
}

/**
 * Execute and consume a provider stream while holding one admission slot.
 * Returning only the provider's AsyncIterable would release the slot before
 * network iteration begins, so this wrapper owns the complete iteration.
 */
export async function* withRateLimitAsyncIterable<T>(
    createIterable: (signal: AbortSignal) => AsyncIterable<T> | Promise<AsyncIterable<T>>,
    estimatedTokens?: number,
    options: { signal?: AbortSignal } = {},
): AsyncGenerator<T> {
    const callerSignal = options.signal;
    const lease = await acquireRateLimitLease(estimatedTokens, callerSignal);
    const provider = getAIConfig().provider;
    const providerController = new AbortController();
    const providerSignal = providerController.signal;
    const abortProvider = () => {
        if (!providerSignal.aborted) providerController.abort();
    };
    const totalTimer = setTimeout(
        abortProvider,
        AI_PROVIDER_RUNTIME_LIMITS.streamTotalTimeoutMs,
    );
    totalTimer.unref();
    callerSignal?.addEventListener('abort', abortProvider, { once: true });
    if (callerSignal?.aborted) abortProvider();
    let completed = false;
    let providerExposureStarted = false;
    let iterator: AsyncIterator<T> | undefined;

    try {
        if (providerSignal.aborted) {
            throw createAdmissionAbortError(provider);
        }
        const iterable = await raceProviderSetupWithAbort(
            () => {
                // Once the provider factory is entered, an SDK may have sent
                // bytes even if setup/iteration later aborts without a usage
                // receipt. Conservatively commit the prepaid retry exposure.
                providerExposureStarted = true;
                return createIterable(providerSignal);
            },
            providerSignal,
            provider,
            lateIterable => closeLateProviderIterable(lateIterable, providerSignal),
        );
        iterator = iterable[Symbol.asyncIterator]();

        while (true) {
            const chunkTimer = setTimeout(
                abortProvider,
                AI_PROVIDER_RUNTIME_LIMITS.streamChunkTimeoutMs,
            );
            chunkTimer.unref();
            let result: IteratorResult<T>;
            try {
                result = await nextIteratorWithAbort(
                    iterator,
                    providerSignal,
                    provider,
                );
            } finally {
                clearTimeout(chunkTimer);
            }

            if (result.done) break;
            yield result.value;
        }
        completed = true;
    } finally {
        try {
            if (!completed && iterator) {
                abortProvider();
                await closeProviderIterator(iterator, providerSignal);
            }
        } finally {
            clearTimeout(totalTimer);
            callerSignal?.removeEventListener('abort', abortProvider);
            try {
                if (completed || providerExposureStarted) lease.commit();
                else lease.release();
            } finally {
                if (!completed) abortProvider();
            }
        }
    }
}

/** Reset module state between deterministic unit tests. */
export function resetRateLimitStateForTesting(): void {
    clearWakeTimer();
    const pendingWaiters = rateLimitState.queue.splice(0);
    for (const waiter of pendingWaiters) {
        if (waiter.state !== 'queued') continue;
        waiter.state = 'timed_out';
        detachQueuedAbortHandler(waiter);
        waiter.reject(new AIProviderError(
            'AI provider rate limit state reset',
            waiter.provider,
            ErrorCode.RATE_LIMITED
        ));
    }

    const now = new Date();
    rateLimitState.activeRequests = 0;
    rateLimitState.requestsThisMinute = 0;
    rateLimitState.tokensToday = 0;
    rateLimitState.reservedTokensToday = 0;
    rateLimitState.dayWindowId += 1;
    rateLimitState.lastMinuteReset = now;
    rateLimitState.lastDayReset = now;
    providerHealthCache = null;
    providerHealthInFlight = null;
}

/**
 * Create a chat model based on configured provider.
 *
 * @param streaming - Whether to enable streaming responses
 * @param temperature - Sampling temperature (0-2, default 0.3)
 * @param maxOutputTokens - Output cap; may only tighten the runtime limit
 * @param maxAttempts - Total SDK attempts; may only tighten the runtime limit
 * @returns Configured chat model instance
 */
export function createChatModel(
    streaming: boolean = true,
    temperature: number = 0.3,
    maxOutputTokens: number = AI_PROVIDER_RUNTIME_LIMITS.maxOutputTokens,
    maxAttempts: number = AI_PROVIDER_RUNTIME_LIMITS.maxAttempts,
): BaseChatModel {
    const config = getAIConfig();
    // A caller may only tighten the output cap, never raise it.
    const outputTokenLimit = Math.min(
        AI_PROVIDER_RUNTIME_LIMITS.maxOutputTokens,
        Math.max(1, Math.floor(maxOutputTokens)),
    );
    // Likewise attempts can only shrink; 1 means a single dispatch with no SDK retry.
    const retryOptions = {
        ...PROVIDER_RETRY_OPTIONS,
        maxRetries: Math.min(
            AI_PROVIDER_RUNTIME_LIMITS.maxAttempts,
            Math.max(1, Math.floor(maxAttempts)),
        ) - 1,
    };

    try {
        switch (config.provider) {
            case 'openai': {
                return new ChatOpenAI({
                    modelName: config.openai.chatModel,
                    temperature,
                    streaming,
                    apiKey: config.openai.apiKey,
                    timeout: AI_PROVIDER_RUNTIME_LIMITS.requestTimeoutMs,
                    maxTokens: outputTokenLimit,
                    ...retryOptions,
                    ...(config.openai.baseUrl && {
                        configuration: { baseURL: config.openai.baseUrl },
                    }),
                });
            }

            case 'anthropic': {
                return new ChatAnthropic({
                    modelName: config.anthropic.chatModel,
                    temperature,
                    streaming,
                    apiKey: config.anthropic.apiKey,
                    maxTokens: outputTokenLimit,
                    clientOptions: {
                        timeout: AI_PROVIDER_RUNTIME_LIMITS.requestTimeoutMs,
                    },
                    ...retryOptions,
                    ...(config.anthropic.baseUrl && {
                        anthropicApiUrl: config.anthropic.baseUrl,
                    }),
                });
            }

            case 'ollama': {
                return new Ollama({
                    model: config.ollama.chatModel,
                    temperature,
                    baseUrl: config.ollama.baseUrl,
                    numPredict: outputTokenLimit,
                    fetch: boundedProviderFetch,
                    ...retryOptions,
                }) as unknown as BaseChatModel;
            }

            default:
                throw new AIProviderError(
                    `Unsupported provider: ${config.provider}`,
                    config.provider
                );
        }
    } catch (error) {
        logger.error('Failed to create chat model', {
            provider: config.provider,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new AIProviderError(
            `Failed to initialize ${config.provider} chat model: ${error instanceof Error ? error.message : String(error)}`,
            config.provider
        );
    }
}

/**
 * Create an embedding model based on configured provider.
 *
 * Note: Anthropic doesn't provide embeddings, so we fall back to OpenAI
 * or Ollama based on availability.
 *
 * @returns Configured embedding model instance
 */
export function createEmbeddingModel(): Embeddings {
    const config = getAIConfig();

    try {
        switch (config.provider) {
            case 'openai': {
                return new OpenAIEmbeddings({
                    modelName: config.openai.embeddingModel,
                    apiKey: config.openai.apiKey,
                    dimensions: config.embeddings.dimensions,
                    timeout: AI_PROVIDER_RUNTIME_LIMITS.requestTimeoutMs,
                    ...PROVIDER_RETRY_OPTIONS,
                    ...(config.openai.baseUrl && {
                        configuration: { baseURL: config.openai.baseUrl },
                    }),
                });
            }

            case 'anthropic': {
                // Anthropic doesn't expose embeddings. Prefer the configured OpenAI
                // embedding provider, then use the validated Ollama fallback.
                if (config.openai.apiKey) {
                    logger.info('Using OpenAI embeddings for Anthropic provider (Anthropic has no embedding API)');
                    return new OpenAIEmbeddings({
                        modelName: config.openai.embeddingModel,
                        apiKey: config.openai.apiKey,
                        dimensions: config.embeddings.dimensions,
                        timeout: AI_PROVIDER_RUNTIME_LIMITS.requestTimeoutMs,
                        ...PROVIDER_RETRY_OPTIONS,
                        ...(config.openai.baseUrl && {
                            configuration: { baseURL: config.openai.baseUrl },
                        }),
                    });
                }
                logger.info('Using Ollama embeddings for Anthropic provider (Anthropic has no embedding API)');
                return new Ollama({
                    model: config.ollama.embeddingModel,
                    baseUrl: config.ollama.baseUrl,
                    fetch: boundedProviderFetch,
                    ...PROVIDER_RETRY_OPTIONS,
                }) as unknown as Embeddings;
            }

            case 'ollama': {
                return new Ollama({
                    model: config.ollama.embeddingModel,
                    baseUrl: config.ollama.baseUrl,
                    fetch: boundedProviderFetch,
                    ...PROVIDER_RETRY_OPTIONS,
                }) as unknown as Embeddings;
            }

            default:
                throw new AIProviderError(
                    `Unsupported provider: ${config.provider}`,
                    config.provider
                );
        }
    } catch (error) {
        logger.error('Failed to create embedding model', {
            provider: config.provider,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new AIProviderError(
            `Failed to initialize ${config.provider} embedding model: ${error instanceof Error ? error.message : String(error)}`,
            config.provider
        );
    }
}

/**
 * Get system prompt for a specific chatbot type.
 */
export function getSystemPrompt(chatbotType: ChatbotType): string {
    return CHATBOT_SYSTEM_PROMPTS[chatbotType];
}

/**
 * Check if the current provider supports streaming.
 */
export function supportsStreaming(): boolean {
    // All current providers support streaming
    return true;
}

/**
 * Get current rate limit status for monitoring.
 */
export function getRateLimitStatus(): {
    activeRequests: number;
    requestsThisMinute: number;
    tokensToday: number;
    reservedTokensToday: number;
    queuedRequests: number;
    limits: {
        maxConcurrent: number;
        maxRequestsPerMinute: number;
        tokenBudgetPerDay: number;
        maxQueuedRequests: number;
        maxQueueWaitMs: number;
    };
} {
    runAdmissionScheduler();
    const config = getAIConfig();

    return {
        activeRequests: rateLimitState.activeRequests,
        requestsThisMinute: rateLimitState.requestsThisMinute,
        tokensToday: rateLimitState.tokensToday,
        reservedTokensToday: rateLimitState.reservedTokensToday,
        queuedRequests: rateLimitState.queue.length,
        limits: {
            maxConcurrent: config.rateLimit.maxConcurrent,
            maxRequestsPerMinute: config.rateLimit.maxRequestsPerMinute,
            tokenBudgetPerDay: config.rateLimit.tokenBudgetPerDay,
            maxQueuedRequests: config.rateLimit.maxQueuedRequests,
            maxQueueWaitMs: config.rateLimit.maxQueueWaitMs,
        },
    };
}

/**
 * Health check for AI provider connectivity.
 */
function getProviderHealthMetadata(
    config: ReturnType<typeof getAIConfig>
): Omit<ProviderHealthStatus, 'healthy' | 'error'> {
    const embeddingModel = config.provider === 'openai' ||
        (config.provider === 'anthropic' && Boolean(config.openai.apiKey))
        ? config.openai.embeddingModel
        : config.ollama.embeddingModel;
    const chatModel = config.provider === 'openai'
        ? config.openai.chatModel
        : config.provider === 'anthropic'
            ? config.anthropic.chatModel
            : config.ollama.chatModel;

    return {
        provider: config.provider,
        embeddingModel,
        chatModel,
    };
}

function getProviderHealthCacheKey(config: ReturnType<typeof getAIConfig>): string {
    return JSON.stringify({
        provider: config.provider,
        openAIEmbeddingModel: config.openai.embeddingModel,
        openAIChatModel: config.openai.chatModel,
        openAIBaseUrl: config.openai.baseUrl,
        hasOpenAICredentials: Boolean(config.openai.apiKey),
        anthropicChatModel: config.anthropic.chatModel,
        ollamaEmbeddingModel: config.ollama.embeddingModel,
        ollamaChatModel: config.ollama.chatModel,
        ollamaBaseUrl: config.ollama.baseUrl,
    });
}

async function probeProviderHealth(
    config: ReturnType<typeof getAIConfig>
): Promise<ProviderHealthStatus> {
    const metadata = getProviderHealthMetadata(config);

    try {
        const embeddingModel = createEmbeddingModel();
        const probeEmbedding = await withRateLimit(
            () => embeddingModel.embedQuery('health check'),
            PROVIDER_HEALTH_TOKEN_ESTIMATE
        );
        if (
            !Array.isArray(probeEmbedding)
            || probeEmbedding.length !== 1536
            || !probeEmbedding.every(value => (
                typeof value === 'number' && Number.isFinite(value)
            ))
        ) {
            throw new Error('AI provider health embedding contract failed');
        }

        return {
            healthy: true,
            ...metadata,
        };
    } catch {
        return {
            healthy: false,
            ...metadata,
            error: 'AI provider health check failed',
        };
    }
}

export async function checkProviderHealth(): Promise<ProviderHealthStatus> {
    const config = getAIConfig();
    const cacheKey = getProviderHealthCacheKey(config);
    const nowMs = Date.now();

    if (providerHealthCache?.key === cacheKey && providerHealthCache.expiresAtMs > nowMs) {
        return providerHealthCache.value;
    }
    if (providerHealthInFlight?.key === cacheKey) {
        return providerHealthInFlight.promise;
    }

    const probePromise: Promise<ProviderHealthStatus> = probeProviderHealth(config)
        .then(value => {
            providerHealthCache = {
                key: cacheKey,
                expiresAtMs: Date.now() + PROVIDER_HEALTH_CACHE_TTL_MS,
                value,
            };
            return value;
        })
        .finally(() => {
            if (providerHealthInFlight?.promise === probePromise) {
                providerHealthInFlight = null;
            }
        });

    providerHealthInFlight = { key: cacheKey, promise: probePromise };
    return probePromise;
}
