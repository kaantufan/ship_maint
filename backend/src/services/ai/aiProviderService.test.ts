import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================
// Hoisted mocks
// ============================================
const { mockConfig, mockLogger, mockChatOpenAI, mockOpenAIEmbeddings, mockChatAnthropic, mockOllama } = vi.hoisted(() => {
    const mockConfig = {
        provider: 'openai',
        openai: {
            apiKey: 'sk-test-key',
            baseUrl: undefined,
            chatModel: 'gpt-4o-mini',
            embeddingModel: 'text-embedding-3-small',
        },
        anthropic: {
            apiKey: 'sk-ant-test-key',
            baseUrl: undefined,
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
            tokenBudgetPerDay: 1000000,
            maxQueueDepth: 100,
            queueTimeoutMs: 15000,
        },
    };

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    };

    const mockChatOpenAI = vi.fn().mockImplementation(({ modelName }: { modelName: string }) => ({
        modelName,
        invoke: vi.fn().mockResolvedValue({ content: 'Test response' }),
        stream: vi.fn().mockResolvedValue(
            (async function* () {
                yield { content: 'Test' };
                yield { content: ' response' };
            })()
        ),
    }));

    const mockOpenAIEmbeddings = vi.fn().mockImplementation(({ modelName }: { modelName: string }) => ({
        modelName,
        embedQuery: vi.fn().mockResolvedValue(Array(1536).fill(0.1)),
        embedDocuments: vi.fn().mockResolvedValue([Array(1536).fill(0.1), Array(1536).fill(0.2)]),
    }));

    const mockChatAnthropic = vi.fn().mockImplementation(({ modelName }: { modelName: string }) => ({
        modelName,
        invoke: vi.fn().mockResolvedValue({ content: 'Test response' }),
    }));

    const mockOllama = vi.fn().mockImplementation(({ model }: { model: string }) => ({
        model,
        invoke: vi.fn().mockResolvedValue({ content: 'Test response' }),
    }));

    return {
        mockConfig,
        mockLogger,
        mockChatOpenAI,
        mockOpenAIEmbeddings,
        mockChatAnthropic,
        mockOllama,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../../config/aiConfig', () => ({
    getAIConfig: vi.fn(() => mockConfig),
    aiConfig: mockConfig,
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
        HELP: 'You are a helpful assistant.',
        MANUAL: 'You are a technical manual assistant.',
        MAINTENANCE: 'You are a maintenance assistant.',
    },
}));

vi.mock('../../config/logger', () => ({
    default: mockLogger,
}));

vi.mock('@langchain/openai', () => ({
    ChatOpenAI: mockChatOpenAI,
    OpenAIEmbeddings: mockOpenAIEmbeddings,
}));

vi.mock('@langchain/anthropic', () => ({
    ChatAnthropic: mockChatAnthropic,
}));

vi.mock('@langchain/ollama', () => ({
    Ollama: mockOllama,
}));

// ============================================
// Import service after mocks
// ============================================
import {
    createChatModel,
    createEmbeddingModel,
    withRateLimit,
    getRateLimitStatus,
    checkProviderHealth,
    AIProviderError,
    getSystemPrompt,
    supportsStreaming,
    __resetProviderAdmissionForTests,
} from './aiProviderService';

describe('AI Provider Service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        __resetProviderAdmissionForTests();
        mockConfig.rateLimit.maxConcurrent = 3;
        mockConfig.rateLimit.maxRequestsPerMinute = 60;
        mockConfig.rateLimit.maxQueueDepth = 100;
        mockConfig.rateLimit.queueTimeoutMs = 15000;
        mockConfig.rateLimit.tokenBudgetPerDay = 1000000;
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // Chat Model Creation Tests
    // ==========================================
    describe('createChatModel', () => {
        it('should create OpenAI chat model', () => {
            mockConfig.provider = 'openai';
            const model = createChatModel(true, 0.5);

            expect(mockChatOpenAI).toHaveBeenCalledWith(expect.objectContaining({
                modelName: 'gpt-4o-mini',
                temperature: 0.5,
                streaming: true,
                apiKey: 'sk-test-key',
            }));
            expect(model).toBeDefined();
        });

        it('should create Anthropic chat model', () => {
            mockConfig.provider = 'anthropic';
            const model = createChatModel(false, 0.7);

            expect(mockChatAnthropic).toHaveBeenCalledWith(expect.objectContaining({
                modelName: 'claude-3-5-sonnet-20241022',
                temperature: 0.7,
                streaming: false,
                apiKey: 'sk-ant-test-key',
            }));
            expect(model).toBeDefined();
        });

        it('should create Ollama chat model', () => {
            mockConfig.provider = 'ollama';
            const model = createChatModel(true, 0.3);

            expect(mockOllama).toHaveBeenCalledWith(expect.objectContaining({
                model: 'llama3.2',
                temperature: 0.3,
                baseUrl: 'http://localhost:11434',
            }));
            expect(model).toBeDefined();
        });

        it('should throw error for unsupported provider', () => {
            mockConfig.provider = 'unsupported';

            expect(() => createChatModel()).toThrow(AIProviderError);
            expect(() => createChatModel()).toThrow('Unsupported provider');
        });
    });

    // ==========================================
    // Embedding Model Creation Tests
    // ==========================================
    describe('createEmbeddingModel', () => {
        it('should create OpenAI embedding model', () => {
            mockConfig.provider = 'openai';
            const model = createEmbeddingModel();

            expect(mockOpenAIEmbeddings).toHaveBeenCalledWith(expect.objectContaining({
                modelName: 'text-embedding-3-small',
                apiKey: 'sk-test-key',
                dimensions: 1536,
            }));
            expect(model).toBeDefined();
        });

        it('should fallback to OpenAI embeddings for Anthropic provider', () => {
            mockConfig.provider = 'anthropic';
            mockConfig.openai.apiKey = 'sk-test-key';
            const model = createEmbeddingModel();

            expect(mockOpenAIEmbeddings).toHaveBeenCalled();
            expect(model).toBeDefined();
        });

        it('should throw error for Anthropic without OpenAI fallback', () => {
            mockConfig.provider = 'anthropic';
            mockConfig.openai.apiKey = undefined as unknown as string;

            expect(() => createEmbeddingModel()).toThrow(AIProviderError);
            expect(() => createEmbeddingModel()).toThrow('Anthropic provider requires OPENAI_API_KEY');
        });

        it('should create Ollama embedding model', () => {
            mockConfig.provider = 'ollama';
            const model = createEmbeddingModel();

            expect(mockOllama).toHaveBeenCalledWith(expect.objectContaining({
                model: 'nomic-embed-text',
                baseUrl: 'http://localhost:11434',
            }));
            expect(model).toBeDefined();
        });
    });

    // ==========================================
    // Rate Limiting Tests
    // ==========================================
    describe('withRateLimit', () => {
        it('should execute function within rate limits', async () => {
            const fn = vi.fn().mockResolvedValue('result');

            const result = await withRateLimit(fn, 100);

            expect(fn).toHaveBeenCalled();
            expect(result).toBe('result');
        });

        it('should throw error when daily token budget exceeded', async () => {
            const fn = vi.fn();

            // Test specific budget check - 2M tokens exceeds the 1M daily budget
            await expect(
                withRateLimit(fn, 2000000)
            ).rejects.toThrow(AIProviderError);
        });

        it('reserves daily budget across concurrent provider admissions', async () => {
            mockConfig.rateLimit.tokenBudgetPerDay = 100;
            let releaseFirst!: () => void;
            const first = withRateLimit(
                () => new Promise<void>((resolve) => { releaseFirst = resolve; }),
                80,
            );
            await vi.waitFor(() => expect(getRateLimitStatus().activeRequests).toBe(1));

            await expect(withRateLimit(async () => 'over budget', 30)).rejects.toMatchObject({
                code: 'RATE_LIMITED',
            });

            releaseFirst();
            await first;
            mockConfig.rateLimit.tokenBudgetPerDay = 1000000;
        });

        it('rejects admission when the bounded queue is full', async () => {
            mockConfig.rateLimit.maxConcurrent = 1;
            mockConfig.rateLimit.maxQueueDepth = 1;
            let releaseFirst!: () => void;
            const first = withRateLimit(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));
            await vi.waitFor(() => expect(getRateLimitStatus().activeRequests).toBe(1));
            const queued = withRateLimit(async () => 'queued');

            await expect(withRateLimit(async () => 'overflow')).rejects.toMatchObject({
                code: 'RATE_LIMITED',
            });

            releaseFirst();
            await first;
            await expect(queued).resolves.toBe('queued');
        });

        it('times out a queued request and removes its waiter', async () => {
            vi.useFakeTimers();
            mockConfig.rateLimit.maxConcurrent = 1;
            let releaseFirst!: () => void;
            const first = withRateLimit(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));
            await Promise.resolve();
            const queued = withRateLimit(async () => 'never', undefined, { queueTimeoutMs: 50 });
            const rejection = expect(queued).rejects.toMatchObject({ code: 'RATE_LIMITED' });

            await vi.advanceTimersByTimeAsync(51);
            await rejection;
            expect(getRateLimitStatus().queuedRequests).toBe(0);
            releaseFirst();
            await first;
            vi.useRealTimers();
        });

        it('removes an aborted queued request without invoking it', async () => {
            mockConfig.rateLimit.maxConcurrent = 1;
            let releaseFirst!: () => void;
            const first = withRateLimit(() => new Promise<void>((resolve) => { releaseFirst = resolve; }));
            await vi.waitFor(() => expect(getRateLimitStatus().activeRequests).toBe(1));
            const controller = new AbortController();
            const fn = vi.fn().mockResolvedValue('never');
            const queued = withRateLimit(fn, undefined, { signal: controller.signal });
            controller.abort();

            await expect(queued).rejects.toBeInstanceOf(AIProviderError);
            expect(fn).not.toHaveBeenCalled();
            expect(getRateLimitStatus().queuedRequests).toBe(0);
            releaseFirst();
            await first;
        });
    });

    // ==========================================
    // Rate Limit Status Tests
    // ==========================================
    describe('getRateLimitStatus', () => {
        it('should return current rate limit status', () => {
            const status = getRateLimitStatus();

            expect(status).toHaveProperty('activeRequests');
            expect(status).toHaveProperty('requestsThisMinute');
            expect(status).toHaveProperty('tokensToday');
            expect(status).toHaveProperty('queuedRequests');
            expect(status).toHaveProperty('limits');
            expect(status.limits).toHaveProperty('maxConcurrent');
            expect(status.limits).toHaveProperty('maxRequestsPerMinute');
            expect(status.limits).toHaveProperty('tokenBudgetPerDay');
        });
    });

    // ==========================================
    // Health Check Tests
    // ==========================================
    describe('checkProviderHealth', () => {
        it('should return status for provider', async () => {
            mockConfig.provider = 'openai';
            const health = await checkProviderHealth();

            expect(health.provider).toBe('openai');
            expect(health.embeddingModel).toBeDefined();
            expect(health.chatModel).toBeDefined();
            expect(getRateLimitStatus().requestsThisMinute).toBe(1);
        });

        it('should handle provider errors gracefully', async () => {
            // Make the embedQuery reject for the next call
            mockOpenAIEmbeddings.mockImplementationOnce(() => ({
                embedQuery: vi.fn().mockRejectedValue(new Error('Connection failed')),
                embedDocuments: vi.fn().mockResolvedValue([Array(1536).fill(0.1)]),
            }));

            const health = await checkProviderHealth();

            // Health check should complete without throwing
            expect(health).toHaveProperty('healthy');
            expect(health).toHaveProperty('error');
        });
    });

    // ==========================================
    // System Prompt Tests
    // ==========================================
    describe('getSystemPrompt', () => {
        it('should return HELP system prompt', () => {
            const prompt = getSystemPrompt('HELP');
            expect(prompt).toBeDefined();
            expect(typeof prompt).toBe('string');
            expect(prompt.length).toBeGreaterThan(0);
        });

        it('should return MANUAL system prompt', () => {
            const prompt = getSystemPrompt('MANUAL');
            expect(prompt).toBeDefined();
            expect(typeof prompt).toBe('string');
            expect(prompt.length).toBeGreaterThan(0);
        });

        it('should return MAINTENANCE system prompt', () => {
            const prompt = getSystemPrompt('MAINTENANCE');
            expect(prompt).toBeDefined();
            expect(typeof prompt).toBe('string');
            expect(prompt.length).toBeGreaterThan(0);
        });
    });

    // ==========================================
    // Streaming Support Tests
    // ==========================================
    describe('supportsStreaming', () => {
        it('should return true for all providers', () => {
            mockConfig.provider = 'openai';
            expect(supportsStreaming()).toBe(true);

            mockConfig.provider = 'anthropic';
            expect(supportsStreaming()).toBe(true);

            mockConfig.provider = 'ollama';
            expect(supportsStreaming()).toBe(true);
        });
    });

    // ==========================================
    // Error Handling Tests
    // ==========================================
    describe('AIProviderError', () => {
        it('should create error with correct properties', () => {
            const error = new AIProviderError('Test error', 'openai', 'ERROR_CODE');

            expect(error.message).toBe('Test error');
            expect(error.provider).toBe('openai');
            expect(error.code).toBe('ERROR_CODE');
            expect(error.name).toBe('AIProviderError');
        });

        it('should create error with default code', () => {
            const error = new AIProviderError('Test error', 'openai');

            expect(error.message).toBe('Test error');
            expect(error.provider).toBe('openai');
            expect(error.code).toBe('SERVICE_UNAVAILABLE');
        });
    });
});
