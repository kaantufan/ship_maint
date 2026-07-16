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
            maxQueuedRequests: 10,
            maxQueueWaitMs: 30000,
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
    resetRateLimitStateForTesting,
    checkProviderHealth,
    AIProviderError,
    getSystemPrompt,
    supportsStreaming,
} from './aiProviderService';
import {
    chatCompletion as ollamaChatCompletion,
    generateEmbedding as generateOllamaEmbedding,
} from './ollamaService';

describe('AI Provider Service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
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

        it('should fallback to Ollama embeddings for Anthropic without an OpenAI key', () => {
            mockConfig.provider = 'anthropic';
            mockConfig.openai.apiKey = undefined as unknown as string;
            const model = createEmbeddingModel();

            expect(mockOllama).toHaveBeenCalledWith(expect.objectContaining({
                model: 'nomic-embed-text',
                baseUrl: 'http://localhost:11434',
            }));
            expect(model).toBeDefined();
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
        const TEST_START = new Date('2026-07-16T12:00:00.000Z');

        function createDeferred<T = void>(): {
            promise: Promise<T>;
            resolve: (value: T | PromiseLike<T>) => void;
            reject: (reason?: unknown) => void;
        } {
            let resolve!: (value: T | PromiseLike<T>) => void;
            let reject!: (reason?: unknown) => void;
            const promise = new Promise<T>((resolvePromise, rejectPromise) => {
                resolve = resolvePromise;
                reject = rejectPromise;
            });
            return { promise, resolve, reject };
        }

        beforeEach(() => {
            vi.useFakeTimers();
            vi.setSystemTime(TEST_START);
            mockConfig.provider = 'openai';
            mockConfig.openai.apiKey = 'sk-test-key';
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 3,
                maxRequestsPerMinute: 60,
                tokenBudgetPerDay: 1000000,
                maxQueuedRequests: 10,
                maxQueueWaitMs: 30000,
            });
            resetRateLimitStateForTesting();
        });

        afterEach(() => {
            resetRateLimitStateForTesting();
            vi.clearAllTimers();
            vi.unstubAllGlobals();
            vi.useRealTimers();
        });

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

        it('reserves daily tokens atomically across parallel requests', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 2,
                tokenBudgetPerDay: 100,
            });
            const firstGate = createDeferred<void>();
            const firstRequest = withRateLimit(() => firstGate.promise, 60);
            await Promise.resolve();

            const secondFn = vi.fn().mockResolvedValue('over budget');
            await expect(withRateLimit(secondFn, 60)).rejects.toMatchObject({
                code: 'RATE_LIMITED',
            });
            expect(secondFn).not.toHaveBeenCalled();

            firstGate.resolve();
            await firstRequest;
            expect(getRateLimitStatus().tokensToday).toBe(60);
        });

        it('counts queued token reservations against the daily budget', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 100,
                maxQueueWaitMs: 120000,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise, 60);
            await Promise.resolve();

            const queued = withRateLimit(vi.fn().mockResolvedValue('queued'), 40);
            await Promise.resolve();
            expect(getRateLimitStatus().queuedRequests).toBe(1);

            await expect(withRateLimit(vi.fn(), 1)).rejects.toMatchObject({
                code: 'RATE_LIMITED',
            });

            activeGate.resolve();
            await Promise.all([active, queued]);
            expect(getRateLimitStatus().tokensToday).toBe(100);
        });

        it('releases a daily reservation when a queued request times out', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 100,
                maxQueueWaitMs: 1000,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise);
            await Promise.resolve();

            const timedOut = withRateLimit(vi.fn().mockResolvedValue('late'), 100);
            const timeoutAssertion = expect(timedOut).rejects.toMatchObject({ code: 'RATE_LIMITED' });
            await vi.advanceTimersByTimeAsync(1000);
            await timeoutAssertion;

            mockConfig.rateLimit.maxQueueWaitMs = 120000;
            const retry = withRateLimit(vi.fn().mockResolvedValue('retry'), 100);
            await Promise.resolve();
            expect(getRateLimitStatus().queuedRequests).toBe(1);

            activeGate.resolve();
            await active;
            await expect(retry).resolves.toBe('retry');
            expect(getRateLimitStatus().tokensToday).toBe(100);
        });

        it('releases a daily reservation when queue admission overflows', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxQueuedRequests: 1,
                maxQueueWaitMs: 120000,
                tokenBudgetPerDay: 200,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise);
            await Promise.resolve();

            const queued = withRateLimit(vi.fn().mockResolvedValue('queued'), 100);
            await Promise.resolve();
            await expect(withRateLimit(vi.fn(), 100)).rejects.toMatchObject({
                code: 'RATE_LIMITED',
            });

            activeGate.resolve();
            await Promise.all([active, queued]);
            await expect(withRateLimit(vi.fn().mockResolvedValue('after overflow'), 100))
                .resolves.toBe('after overflow');
            expect(getRateLimitStatus().tokensToday).toBe(200);
        });

        it('releases a daily reservation when the provider function rejects', async () => {
            mockConfig.rateLimit.tokenBudgetPerDay = 100;

            await expect(withRateLimit(
                vi.fn().mockRejectedValue(new Error('provider failed')),
                100,
            )).rejects.toThrow('provider failed');

            await expect(withRateLimit(vi.fn().mockResolvedValue('retry'), 100))
                .resolves.toBe('retry');
            expect(getRateLimitStatus().tokensToday).toBe(100);
        });

        it('does not charge an old-window queued reservation into the new day', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 100,
                maxQueueWaitMs: 2 * 86400000,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise);
            await Promise.resolve();

            const queuedFn = vi.fn().mockResolvedValue('old window');
            const queued = withRateLimit(queuedFn, 100);
            await Promise.resolve();
            expect(getRateLimitStatus().queuedRequests).toBe(1);

            await vi.advanceTimersByTimeAsync(86400000);
            activeGate.resolve();
            await Promise.all([active, queued]);

            expect(queuedFn).toHaveBeenCalledOnce();
            expect(getRateLimitStatus().tokensToday).toBe(0);
            await expect(withRateLimit(vi.fn().mockResolvedValue('new window'), 100))
                .resolves.toBe('new window');
            expect(getRateLimitStatus().tokensToday).toBe(100);
        });

        it('wakes a queued request when the saturated minute window rolls over', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxRequestsPerMinute: 1,
                maxQueueWaitMs: 120000,
            });
            await withRateLimit(vi.fn().mockResolvedValue('first'));

            const queuedFn = vi.fn().mockResolvedValue('second');
            const queuedRequest = withRateLimit(queuedFn);
            await Promise.resolve();

            expect(getRateLimitStatus().queuedRequests).toBe(1);
            expect(queuedFn).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(59999);
            expect(queuedFn).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            await expect(queuedRequest).resolves.toBe('second');
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                requestsThisMinute: 1,
                queuedRequests: 0,
            });
        });

        it('admits queued requests in FIFO order', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxRequestsPerMinute: 10,
                maxQueueWaitMs: 120000,
            });
            const firstGate = createDeferred<void>();
            const order: number[] = [];
            const first = withRateLimit(async () => {
                order.push(1);
                await firstGate.promise;
            });
            await Promise.resolve();

            const second = withRateLimit(async () => { order.push(2); });
            const third = withRateLimit(async () => { order.push(3); });
            const fourth = withRateLimit(async () => { order.push(4); });
            await Promise.resolve();

            expect(getRateLimitStatus().queuedRequests).toBe(3);
            firstGate.resolve();
            await Promise.all([first, second, third, fourth]);

            expect(order).toEqual([1, 2, 3, 4]);
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
            });
        });

        it('rejects immediately with RATE_LIMITED when the queue is full', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxQueuedRequests: 2,
                maxQueueWaitMs: 120000,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise);
            await Promise.resolve();

            const queuedOne = withRateLimit(vi.fn().mockResolvedValue('one'));
            const queuedTwo = withRateLimit(vi.fn().mockResolvedValue('two'));
            await Promise.resolve();

            const overflowFn = vi.fn().mockResolvedValue('overflow');
            await expect(withRateLimit(overflowFn)).rejects.toMatchObject({
                name: 'AIProviderError',
                code: 'RATE_LIMITED',
                provider: 'openai',
            });
            expect(overflowFn).not.toHaveBeenCalled();
            expect(getRateLimitStatus().queuedRequests).toBe(2);

            activeGate.resolve();
            await Promise.all([active, queuedOne, queuedTwo]);
        });

        it('removes timed-out waiters exactly once and never admits them later', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxQueueWaitMs: 1000,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise);
            await Promise.resolve();

            const timedOutFn = vi.fn().mockResolvedValue('too late');
            const timedOutRequest = withRateLimit(timedOutFn);
            const timeoutAssertion = expect(timedOutRequest).rejects.toMatchObject({
                name: 'AIProviderError',
                code: 'RATE_LIMITED',
                provider: 'openai',
            });
            await Promise.resolve();

            await vi.advanceTimersByTimeAsync(1000);
            await timeoutAssertion;
            expect(getRateLimitStatus().queuedRequests).toBe(0);
            expect(timedOutFn).not.toHaveBeenCalled();

            activeGate.resolve();
            await active;
            await vi.runAllTimersAsync();
            expect(timedOutFn).not.toHaveBeenCalled();
            expect(getRateLimitStatus().activeRequests).toBe(0);
        });

        it('releases a slot when the admitted function rejects', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxQueueWaitMs: 120000,
            });
            const failureGate = createDeferred<void>();
            const failingRequest = withRateLimit(() => failureGate.promise);
            const failureAssertion = expect(failingRequest).rejects.toThrow('provider failure');
            await Promise.resolve();

            const queuedFn = vi.fn().mockResolvedValue('recovered');
            const queuedRequest = withRateLimit(queuedFn);
            await Promise.resolve();
            expect(getRateLimitStatus().queuedRequests).toBe(1);

            failureGate.reject(new Error('provider failure'));
            await failureAssertion;
            await expect(queuedRequest).resolves.toBe('recovered');
            expect(queuedFn).toHaveBeenCalledOnce();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
            });
        });

        it('fills all available capacity after simultaneous releases without exceeding the limit', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 3,
                maxRequestsPerMinute: 20,
                maxQueueWaitMs: 120000,
            });
            const activeGates = [createDeferred<void>(), createDeferred<void>(), createDeferred<void>()];
            const activeRequests = activeGates.map(gate => withRateLimit(() => gate.promise));
            await Promise.resolve();

            const admittedOrder: number[] = [];
            const queuedRequests = [1, 2, 3].map(position => withRateLimit(async () => {
                admittedOrder.push(position);
                expect(getRateLimitStatus().activeRequests).toBeLessThanOrEqual(3);
            }));
            await Promise.resolve();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 3,
                queuedRequests: 3,
            });

            activeGates.forEach(gate => gate.resolve());
            await Promise.all([...activeRequests, ...queuedRequests]);

            expect(admittedOrder).toEqual([1, 2, 3]);
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
            });
        });

        it('resets the daily token counter before evaluating the next request', async () => {
            mockConfig.rateLimit.tokenBudgetPerDay = 100;
            await withRateLimit(vi.fn().mockResolvedValue('first'), 100);
            await expect(withRateLimit(vi.fn(), 1)).rejects.toMatchObject({
                code: 'RATE_LIMITED',
            });

            await vi.advanceTimersByTimeAsync(86400000);

            await expect(withRateLimit(vi.fn().mockResolvedValue('next day'), 1))
                .resolves.toBe('next day');
            expect(getRateLimitStatus().tokensToday).toBe(1);
        });

        it('starts from clean state after the test reset hook runs', () => {
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                requestsThisMinute: 0,
                tokensToday: 0,
                queuedRequests: 0,
            });
        });

        it('routes legacy Ollama embedding and chat calls through the shared controller', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxRequestsPerMinute: 10,
                maxQueueWaitMs: 120000,
            });
            mockConfig.provider = 'ollama';
            const embeddingGate = createDeferred<Response>();
            const fetchMock = vi.fn()
                .mockImplementationOnce(() => embeddingGate.promise)
                .mockResolvedValueOnce({
                    ok: true,
                    json: vi.fn().mockResolvedValue({
                        message: { content: 'chat response' },
                        eval_count: 2,
                        prompt_eval_count: 3,
                    }),
                });
            vi.stubGlobal('fetch', fetchMock);

            const embedding = generateOllamaEmbedding('pump manual');
            await Promise.resolve();
            const chat = ollamaChatCompletion([{ role: 'user', content: 'pump status' }]);
            await Promise.resolve();

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 1,
                queuedRequests: 1,
            });

            embeddingGate.resolve({
                ok: true,
                json: vi.fn().mockResolvedValue({ embeddings: [[0.1, 0.2]] }),
            } as unknown as Response);

            await expect(embedding).resolves.toEqual([0.1, 0.2]);
            await expect(chat).resolves.toEqual({ content: 'chat response', totalTokens: 5 });
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
            });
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
            expect(status.limits).toHaveProperty('maxQueuedRequests');
            expect(status.limits).toHaveProperty('maxQueueWaitMs');
        });
    });

    describe('AI queue configuration', () => {
        const originalProvider = process.env.AI_PROVIDER;
        const originalMaxQueuedRequests = process.env.AI_MAX_QUEUED_REQUESTS;
        const originalMaxQueueWaitMs = process.env.AI_MAX_QUEUE_WAIT_MS;

        afterEach(() => {
            if (originalProvider === undefined) delete process.env.AI_PROVIDER;
            else process.env.AI_PROVIDER = originalProvider;
            if (originalMaxQueuedRequests === undefined) delete process.env.AI_MAX_QUEUED_REQUESTS;
            else process.env.AI_MAX_QUEUED_REQUESTS = originalMaxQueuedRequests;
            if (originalMaxQueueWaitMs === undefined) delete process.env.AI_MAX_QUEUE_WAIT_MS;
            else process.env.AI_MAX_QUEUE_WAIT_MS = originalMaxQueueWaitMs;
        });

        it('loads bounded queue defaults through the real configuration module', async () => {
            process.env.AI_PROVIDER = 'ollama';
            delete process.env.AI_MAX_QUEUED_REQUESTS;
            delete process.env.AI_MAX_QUEUE_WAIT_MS;
            const { loadAIConfig } = await vi.importActual<typeof import('../../config/aiConfig')>(
                '../../config/aiConfig'
            );

            expect(loadAIConfig().rateLimit).toMatchObject({
                maxQueuedRequests: 100,
                maxQueueWaitMs: 30000,
            });
        });

        it.each(['0', '-1', 'not-a-number', '1.5', '10001'])(
            'rejects invalid AI_MAX_QUEUED_REQUESTS=%s during configuration load',
            async value => {
                process.env.AI_PROVIDER = 'ollama';
                process.env.AI_MAX_QUEUED_REQUESTS = value;
                process.env.AI_MAX_QUEUE_WAIT_MS = '30000';
                const { loadAIConfig } = await vi.importActual<typeof import('../../config/aiConfig')>(
                    '../../config/aiConfig'
                );

                expect(() => loadAIConfig()).toThrow('AI_MAX_QUEUED_REQUESTS');
            }
        );

        it.each(['0', '-1', 'not-a-number', '1.5', '2147483648'])(
            'rejects invalid AI_MAX_QUEUE_WAIT_MS=%s during configuration load',
            async value => {
                process.env.AI_PROVIDER = 'ollama';
                process.env.AI_MAX_QUEUED_REQUESTS = '10';
                process.env.AI_MAX_QUEUE_WAIT_MS = value;
                const { loadAIConfig } = await vi.importActual<typeof import('../../config/aiConfig')>(
                    '../../config/aiConfig'
                );

                expect(() => loadAIConfig()).toThrow('AI_MAX_QUEUE_WAIT_MS');
            }
        );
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
