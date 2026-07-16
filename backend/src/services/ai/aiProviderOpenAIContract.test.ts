import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { createEmbeddingModel } from './aiProviderService';

interface OpenAIEmbeddingInternals {
    clientConfig: { baseURL?: string };
}

describe('OpenAI embedding constructor integration contract', () => {
    beforeEach(() => {
        mockConfig.provider = 'openai';
        mockConfig.openai.apiKey = 'sk-contract-test';
        mockConfig.openai.baseUrl = 'https://direct-proxy.example/v1';
    });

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
});
