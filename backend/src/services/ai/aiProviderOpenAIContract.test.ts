import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockConfig } = vi.hoisted(() => ({
    mockConfig: {
        provider: 'openai' as 'openai' | 'anthropic' | 'ollama',
        openai: {
            apiKey: 'sk-contract-test',
            baseUrl: 'https://direct-proxy.example/v1' as string | undefined,
            chatModel: 'gpt-4o-mini',
            embeddingModel: 'text-embedding-3-small',
        },
        anthropic: {
            apiKey: 'sk-ant-contract-test',
            baseUrl: undefined as string | undefined,
            chatModel: 'claude-3-5-sonnet-20241022',
        },
        ollama: {
            baseUrl: 'http://localhost:11434',
            chatModel: 'llama3.2',
            embeddingModel: 'nomic-embed-text',
        },
        embeddings: {
            dimensions: 1536,
            chunkSize: 1000,
            chunkOverlap: 200,
            batchSize: 100,
        },
        rateLimit: {
            maxConcurrent: 3,
            maxRequestsPerMinute: 60,
            tokenBudgetPerDay: 1_000_000,
            maxQueuedRequests: 10,
            maxQueueWaitMs: 30_000,
        },
    },
}));

vi.mock('../../config/aiConfig', () => ({
    getAIConfig: vi.fn(() => mockConfig),
    AIProvider: {
        OPENAI: 'openai',
        ANTHROPIC: 'anthropic',
        OLLAMA: 'ollama',
    },
    ChatbotType: {
        HELP: 'HELP',
        MANUAL: 'MANUAL',
        MAINTENANCE: 'MAINTENANCE',
    },
    CHATBOT_SYSTEM_PROMPTS: {
        HELP: 'help',
        MANUAL: 'manual',
        MAINTENANCE: 'maintenance',
    },
}));
vi.mock('../../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import {
    AI_PROVIDER_RUNTIME_LIMITS,
    createChatModel,
    createEmbeddingModel,
    isRetryableProviderError,
} from './aiProviderService';

interface OpenAIEmbeddingInternals {
    clientConfig: { baseURL?: string };
}

interface OpenAIChatInternals {
    clientConfig: { baseURL?: string };
    maxTokens?: number;
    timeout?: number;
    caller: {
        maxRetries: number;
        onFailedAttempt: (error: unknown) => void;
    };
}

interface OpenAIEmbeddingRuntimeInternals extends OpenAIEmbeddingInternals {
    timeout?: number;
    caller: { maxRetries: number };
}

interface AnthropicChatInternals {
    apiUrl?: string;
}

describe('AI provider constructor integration contracts', () => {
    beforeEach(() => {
        mockConfig.provider = 'openai';
        mockConfig.openai.apiKey = 'sk-contract-test';
        mockConfig.openai.baseUrl = 'https://direct-proxy.example/v1';
        mockConfig.anthropic.baseUrl = undefined;
    });

    afterEach(() => vi.unstubAllEnvs());

    it('applies the configured base URL to the real direct OpenAI client', () => {
        const model = createEmbeddingModel() as unknown as OpenAIEmbeddingInternals;

        expect(model.clientConfig.baseURL).toBe('https://direct-proxy.example/v1');
    });

    it('applies the configured base URL to the real Anthropic embedding fallback', () => {
        mockConfig.provider = 'anthropic';
        mockConfig.openai.baseUrl = 'https://fallback-proxy.example/v1';

        const model = createEmbeddingModel() as unknown as OpenAIEmbeddingInternals;

        expect(model.clientConfig.baseURL).toBe('https://fallback-proxy.example/v1');
    });

    it('applies the explicit OpenAI chat base URL independently of vendor environment fallback', () => {
        vi.stubEnv('OPENAI_BASE_URL', 'https://wrong-openai-env.example/v1');
        mockConfig.openai.baseUrl = 'https://configured-openai-chat.example/v1';

        const model = createChatModel() as unknown as OpenAIChatInternals;

        expect(model.clientConfig.baseURL).toBe('https://configured-openai-chat.example/v1');
    });

    it('applies the typed Anthropic chat API URL independently of vendor environment fallback', () => {
        vi.stubEnv('ANTHROPIC_BASE_URL', 'https://wrong-anthropic-env.example');
        mockConfig.provider = 'anthropic';
        mockConfig.anthropic.baseUrl = 'https://configured-anthropic-chat.example';

        const model = createChatModel() as unknown as AnthropicChatInternals;

        expect(model.apiUrl).toBe('https://configured-anthropic-chat.example');
    });

    it('lets a caller reduce but never raise the SDK attempt count', () => {
        const attempts = (value: number) => (
            (createChatModel(false, 0, 256, value) as unknown as OpenAIChatInternals).caller.maxRetries
        );
        expect(attempts(1)).toBe(0);
        expect(attempts(2)).toBe(1);
        expect(attempts(10)).toBe(2);
    });

    it('lets a caller tighten but never raise the chat output cap', () => {
        expect((createChatModel(false, 0, 256) as unknown as OpenAIChatInternals).maxTokens).toBe(256);
        expect((createChatModel(false, 0, 50_000) as unknown as OpenAIChatInternals).maxTokens).toBe(1_000);
    });

    it('pins the OpenAI request timeout, total attempts, output cap, and embedding timeout', () => {
        const chat = createChatModel() as unknown as OpenAIChatInternals;
        const embeddings = createEmbeddingModel() as unknown as OpenAIEmbeddingRuntimeInternals;

        expect(AI_PROVIDER_RUNTIME_LIMITS).toEqual({
            requestTimeoutMs: 30_000,
            maxAttempts: 3,
            maxInputTokens: 16_000,
            maxOutputTokens: 1_000,
            streamChunkTimeoutMs: 30_000,
            streamTotalTimeoutMs: 90_000,
        });
        expect(chat.timeout).toBe(30_000);
        expect(chat.maxTokens).toBe(1_000);
        expect(chat.caller.maxRetries).toBe(2);
        expect(() => chat.caller.onFailedAttempt({ status: 422 }))
            .toThrow();
        expect(() => chat.caller.onFailedAttempt({ status: 503 }))
            .not.toThrow();
        expect(embeddings.timeout).toBe(30_000);
        expect(embeddings.caller.maxRetries).toBe(2);
    });

    it.each([400, 401, 403, 404, 422])(
        'does not retry permanent provider HTTP %s responses',
        status => {
            expect(isRetryableProviderError({ status })).toBe(false);
        },
    );

    it.each([408, 409, 425, 429, 500, 503])(
        'retries only bounded transient provider HTTP %s responses',
        status => {
            expect(isRetryableProviderError({ status })).toBe(true);
        },
    );
});
