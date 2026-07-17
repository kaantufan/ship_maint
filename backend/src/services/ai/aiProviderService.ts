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

/** Rate limit tracking for token usage */
interface RateLimitState {
    activeRequests: number;
    requestsThisMinute: number;
    tokensToday: number;
    reservedTokens: number;
    lastMinuteReset: Date;
    lastDayReset: Date;
    queue: ProviderWaiter[];
    drainTimer: ReturnType<typeof setTimeout> | null;
}

interface ProviderWaiter {
    resolve: () => void;
    reject: (error: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
    signal?: AbortSignal;
    abortHandler?: () => void;
}

export interface ProviderAdmissionOptions {
    signal?: AbortSignal;
    queueTimeoutMs?: number;
}

export interface ProviderLease {
    release: (consumedTokens?: number) => void;
}

const rateLimitState: RateLimitState = {
    activeRequests: 0,
    requestsThisMinute: 0,
    tokensToday: 0,
    reservedTokens: 0,
    lastMinuteReset: new Date(),
    lastDayReset: new Date(),
    queue: [],
    drainTimer: null,
};

/**
 * Reset rate limit counters if needed based on time windows.
 */
function resetRateLimitsIfNeeded(): void {
    const now = new Date();
    // Reset minute counter
    const minuteDiff = now.getTime() - rateLimitState.lastMinuteReset.getTime();
    if (minuteDiff >= 60000) {
        rateLimitState.requestsThisMinute = 0;
        rateLimitState.lastMinuteReset = now;
    }

    // Reset day counter
    const dayDiff = now.getTime() - rateLimitState.lastDayReset.getTime();
    if (dayDiff >= 86400000) {
        rateLimitState.tokensToday = 0;
        rateLimitState.lastDayReset = now;
    }
}

/**
 * Acquire rate limit slot with queuing.
 */
function canAcquireSlot(): boolean {
    const config = getAIConfig();
    resetRateLimitsIfNeeded();
    return rateLimitState.activeRequests < config.rateLimit.maxConcurrent
        && rateLimitState.requestsThisMinute < config.rateLimit.maxRequestsPerMinute;
}

function removeWaiter(waiter: ProviderWaiter): void {
    const index = rateLimitState.queue.indexOf(waiter);
    if (index >= 0) rateLimitState.queue.splice(index, 1);
    clearTimeout(waiter.timeout);
    if (waiter.signal && waiter.abortHandler) {
        waiter.signal.removeEventListener('abort', waiter.abortHandler);
    }
}

function scheduleMinuteDrain(): void {
    if (rateLimitState.drainTimer || rateLimitState.queue.length === 0) return;
    const elapsed = Date.now() - rateLimitState.lastMinuteReset.getTime();
    const delay = Math.max(1, 60000 - elapsed);
    rateLimitState.drainTimer = setTimeout(() => {
        rateLimitState.drainTimer = null;
        drainProviderQueue();
    }, delay);
    rateLimitState.drainTimer.unref?.();
}

function drainProviderQueue(): void {
    while (rateLimitState.queue.length > 0 && canAcquireSlot()) {
        const waiter = rateLimitState.queue.shift();
        if (!waiter) break;
        clearTimeout(waiter.timeout);
        if (waiter.signal && waiter.abortHandler) {
            waiter.signal.removeEventListener('abort', waiter.abortHandler);
        }
        rateLimitState.activeRequests++;
        rateLimitState.requestsThisMinute++;
        waiter.resolve();
    }

    if (rateLimitState.queue.length > 0) {
        const config = getAIConfig();
        if (rateLimitState.requestsThisMinute >= config.rateLimit.maxRequestsPerMinute) {
            scheduleMinuteDrain();
        }
    } else if (rateLimitState.drainTimer) {
        clearTimeout(rateLimitState.drainTimer);
        rateLimitState.drainTimer = null;
    }
}

/** Acquire a bounded provider slot without recursive/unbounded waiters. */
async function acquireRateLimitSlot(options: ProviderAdmissionOptions = {}): Promise<void> {
    const config = getAIConfig();

    if (options.signal?.aborted) {
        throw new AIProviderError('AI provider request was cancelled', config.provider);
    }

    if (rateLimitState.queue.length === 0 && canAcquireSlot()) {
        rateLimitState.activeRequests++;
        rateLimitState.requestsThisMinute++;
        return;
    }

    const maxQueueDepth = Math.max(0, config.rateLimit.maxQueueDepth ?? 100);
    if (rateLimitState.queue.length >= maxQueueDepth) {
        throw new AIProviderError('AI provider queue is full', config.provider, ErrorCode.RATE_LIMITED);
    }

    const queueTimeoutMs = Math.max(1, options.queueTimeoutMs ?? config.rateLimit.queueTimeoutMs ?? 15000);
    await new Promise<void>((resolve, reject) => {
        const waiter = {} as ProviderWaiter;
        waiter.resolve = resolve;
        waiter.reject = reject;
        waiter.signal = options.signal;
        waiter.timeout = setTimeout(() => {
            removeWaiter(waiter);
            reject(new AIProviderError('AI provider queue timed out', config.provider, ErrorCode.RATE_LIMITED));
        }, queueTimeoutMs);
        waiter.timeout.unref?.();
        if (options.signal) {
            waiter.abortHandler = () => {
                removeWaiter(waiter);
                reject(new AIProviderError('AI provider request was cancelled', config.provider));
            };
            options.signal.addEventListener('abort', waiter.abortHandler, { once: true });
        }
        rateLimitState.queue.push(waiter);
        drainProviderQueue();
    });
}

/**
 * Release rate limit slot and process queue.
 */
function releaseRateLimitSlot(): void {
    rateLimitState.activeRequests = Math.max(0, rateLimitState.activeRequests - 1);
    drainProviderQueue();
}

/**
 * Execute a function with rate limiting.
 */
export async function withRateLimit<T>(
    fn: (signal?: AbortSignal) => Promise<T>,
    estimatedTokens?: number,
    options: ProviderAdmissionOptions = {},
): Promise<T> {
    const lease = await acquireProviderLease(estimatedTokens, options);

    try {
        if (options.signal?.aborted) {
            throw new AIProviderError('AI provider request was cancelled', getAIConfig().provider);
        }
        const result = await fn(options.signal);
        lease.release(estimatedTokens);
        return result;
    } finally {
        lease.release();
    }
}

/**
 * Acquire an idempotent lease for streaming provider calls. Callers must hold
 * the lease until iteration completes; obtaining only the AsyncIterable is not
 * enough because the network request continues while chunks are consumed.
 */
export async function acquireProviderLease(
    estimatedTokens?: number,
    options: ProviderAdmissionOptions = {},
): Promise<ProviderLease> {
    const config = getAIConfig();
    const reservation = Math.max(0, estimatedTokens ?? 0);
    if (rateLimitState.tokensToday + rateLimitState.reservedTokens + reservation > config.rateLimit.tokenBudgetPerDay) {
        throw new AIProviderError(
            'Daily token budget exceeded',
            config.provider,
            ErrorCode.RATE_LIMITED,
        );
    }

    // Reserve synchronously before the first await so concurrent admissions
    // cannot each observe the same remaining daily budget.
    rateLimitState.reservedTokens += reservation;
    try {
        await acquireRateLimitSlot(options);
    } catch (error) {
        rateLimitState.reservedTokens = Math.max(0, rateLimitState.reservedTokens - reservation);
        throw error;
    }
    let released = false;
    return {
        release(consumedTokens?: number) {
            if (released) return;
            released = true;
            rateLimitState.reservedTokens = Math.max(0, rateLimitState.reservedTokens - reservation);
            if (consumedTokens && consumedTokens > 0) {
                rateLimitState.tokensToday += consumedTokens;
            }
            releaseRateLimitSlot();
        },
    };
}

/** Test-only deterministic reset for module-level admission state. */
export function __resetProviderAdmissionForTests(): void {
    for (const waiter of [...rateLimitState.queue]) {
        removeWaiter(waiter);
        waiter.reject(new AIProviderError('AI provider admission reset', getAIConfig().provider));
    }
    if (rateLimitState.drainTimer) clearTimeout(rateLimitState.drainTimer);
    rateLimitState.activeRequests = 0;
    rateLimitState.requestsThisMinute = 0;
    rateLimitState.tokensToday = 0;
    rateLimitState.reservedTokens = 0;
    rateLimitState.lastMinuteReset = new Date();
    rateLimitState.lastDayReset = new Date();
    rateLimitState.queue = [];
    rateLimitState.drainTimer = null;
}

/**
 * Create a chat model based on configured provider.
 *
 * @param streaming - Whether to enable streaming responses
 * @param temperature - Sampling temperature (0-2, default 0.3)
 * @returns Configured chat model instance
 */
export function createChatModel(
    streaming: boolean = true,
    temperature: number = 0.3
): BaseChatModel {
    const config = getAIConfig();

    try {
        switch (config.provider) {
            case 'openai': {
                return new ChatOpenAI({
                    modelName: config.openai.chatModel,
                    temperature,
                    streaming,
                    apiKey: config.openai.apiKey,
                    ...(config.openai.baseUrl && { baseURL: config.openai.baseUrl }),
                });
            }

            case 'anthropic': {
                return new ChatAnthropic({
                    modelName: config.anthropic.chatModel,
                    temperature,
                    streaming,
                    apiKey: config.anthropic.apiKey,
                    ...(config.anthropic.baseUrl && { baseURL: config.anthropic.baseUrl }),
                });
            }

            case 'ollama': {
                return new Ollama({
                    model: config.ollama.chatModel,
                    temperature,
                    baseUrl: config.ollama.baseUrl,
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
                    ...(config.openai.baseUrl && { baseURL: config.openai.baseUrl }),
                });
            }

            case 'anthropic': {
                // Anthropic doesn't have embeddings API, fallback to OpenAI if available
                if (config.openai.apiKey) {
                    logger.info('Using OpenAI embeddings for Anthropic provider (Anthropic has no embedding API)');
                    return new OpenAIEmbeddings({
                        modelName: config.openai.embeddingModel,
                        apiKey: config.openai.apiKey,
                        dimensions: config.embeddings.dimensions,
                    });
                }
                throw new AIProviderError(
                    'Anthropic provider requires OPENAI_API_KEY for embeddings (Anthropic has no embedding API)',
                    'anthropic'
                );
            }

            case 'ollama': {
                return new Ollama({
                    model: config.ollama.embeddingModel,
                    baseUrl: config.ollama.baseUrl,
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
    queuedRequests: number;
    limits: {
        maxConcurrent: number;
        maxRequestsPerMinute: number;
        tokenBudgetPerDay: number;
    };
} {
    resetRateLimitsIfNeeded();
    const config = getAIConfig();

    return {
        activeRequests: rateLimitState.activeRequests,
        requestsThisMinute: rateLimitState.requestsThisMinute,
        tokensToday: rateLimitState.tokensToday,
        queuedRequests: rateLimitState.queue.length,
        limits: {
            maxConcurrent: config.rateLimit.maxConcurrent,
            maxRequestsPerMinute: config.rateLimit.maxRequestsPerMinute,
            tokenBudgetPerDay: config.rateLimit.tokenBudgetPerDay,
        },
    };
}

/**
 * Health check for AI provider connectivity.
 */
export async function checkProviderHealth(): Promise<{
    healthy: boolean;
    provider: AIProvider;
    embeddingModel: string;
    chatModel: string;
    error?: string;
}> {
    const config = getAIConfig();

    try {
        // Test embedding model
        const embeddingModel = createEmbeddingModel();
        await withRateLimit(
            () => embeddingModel.embedQuery('health check'),
            Math.ceil('health check'.length / 4),
        );

        return {
            healthy: true,
            provider: config.provider,
            embeddingModel: config.provider === 'openai'
                ? config.openai.embeddingModel
                : config.ollama.embeddingModel,
            chatModel: config.provider === 'openai'
                ? config.openai.chatModel
                : config.provider === 'anthropic'
                    ? config.anthropic.chatModel
                    : config.ollama.chatModel,
        };
    } catch (error) {
        return {
            healthy: false,
            provider: config.provider,
            embeddingModel: config.provider === 'openai'
                ? config.openai.embeddingModel
                : config.ollama.embeddingModel,
            chatModel: config.provider === 'openai'
                ? config.openai.chatModel
                : config.provider === 'anthropic'
                    ? config.anthropic.chatModel
                    : config.ollama.chatModel,
            error: error instanceof Error ? error.message : String(error),
        };
    }
}
