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
import { getAIConfig, AIProvider, aiConfig, ChatbotType, CHATBOT_SYSTEM_PROMPTS } from '../../config/aiConfig';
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
    lastMinuteReset: Date;
    lastDayReset: Date;
    queue: Array<() => void>;
}

const rateLimitState: RateLimitState = {
    activeRequests: 0,
    requestsThisMinute: 0,
    tokensToday: 0,
    lastMinuteReset: new Date(),
    lastDayReset: new Date(),
    queue: [],
};

/**
 * Reset rate limit counters if needed based on time windows.
 */
function resetRateLimitsIfNeeded(): void {
    const now = new Date();
    const config = getAIConfig();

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
async function acquireRateLimitSlot(): Promise<void> {
    const config = getAIConfig();

    resetRateLimitsIfNeeded();

    // Check if we're at capacity
    if (rateLimitState.activeRequests >= config.rateLimit.maxConcurrent ||
        rateLimitState.requestsThisMinute >= config.rateLimit.maxRequestsPerMinute) {
        // Queue this request
        await new Promise<void>(resolve => {
            rateLimitState.queue.push(resolve);
        });
        // Recursively check again after being dequeued
        return acquireRateLimitSlot();
    }

    rateLimitState.activeRequests++;
    rateLimitState.requestsThisMinute++;
}

/**
 * Release rate limit slot and process queue.
 */
function releaseRateLimitSlot(): void {
    rateLimitState.activeRequests--;

    // Process queued requests
    if (rateLimitState.queue.length > 0) {
        const next = rateLimitState.queue.shift();
        if (next) next();
    }
}

/**
 * Execute a function with rate limiting.
 */
export async function withRateLimit<T>(fn: () => Promise<T>, estimatedTokens?: number): Promise<T> {
    const config = getAIConfig();

    // Check daily token budget
    if (estimatedTokens && rateLimitState.tokensToday + estimatedTokens > config.rateLimit.tokenBudgetPerDay) {
        throw new AIProviderError(
            'Daily token budget exceeded',
            config.provider,
            ErrorCode.RATE_LIMITED
        );
    }

    await acquireRateLimitSlot();

    try {
        const result = await fn();
        if (estimatedTokens) {
            rateLimitState.tokensToday += estimatedTokens;
        }
        return result;
    } finally {
        releaseRateLimitSlot();
    }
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
    const config = getAIConfig();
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
        await embeddingModel.embedQuery('health check');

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
