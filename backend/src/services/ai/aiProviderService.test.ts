import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================
// Hoisted mocks
// ============================================
const { mockConfig, mockLogger, mockChatOpenAI, mockOpenAIEmbeddings, mockChatAnthropic, mockOllama } = vi.hoisted(() => {
    const mockConfig = {
        provider: 'openai',
        openai: {
            apiKey: 'sk-test-key',
            baseUrl: undefined as string | undefined,
            chatModel: 'gpt-4o-mini',
            embeddingModel: 'text-embedding-3-small',
        },
        anthropic: {
            apiKey: 'sk-ant-test-key',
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

    const mockChatOpenAI = vi.fn().mockImplementation(function ({ modelName }: { modelName: string }) {
        return ({
        modelName,
        invoke: vi.fn().mockResolvedValue({ content: 'Test response' }),
        stream: vi.fn().mockResolvedValue(
            (async function* () {
                yield { content: 'Test' };
                yield { content: ' response' };
            })()
        ),
    });
    });

    const mockOpenAIEmbeddings = vi.fn().mockImplementation(function ({ modelName }: { modelName: string }) {
        return ({
        modelName,
        embedQuery: vi.fn().mockResolvedValue(Array(1536).fill(0.1)),
        embedDocuments: vi.fn().mockResolvedValue([Array(1536).fill(0.1), Array(1536).fill(0.2)]),
    });
    });

    const mockChatAnthropic = vi.fn().mockImplementation(function ({ modelName }: { modelName: string }) {
        return ({
        modelName,
        invoke: vi.fn().mockResolvedValue({ content: 'Test response' }),
    });
    });

    const mockOllama = vi.fn().mockImplementation(function ({ model }: { model: string }) {
        return ({
        model,
        invoke: vi.fn().mockResolvedValue({ content: 'Test response' }),
    });
    });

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
    withRateLimitAsyncIterable,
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
        mockConfig.provider = 'openai';
        mockConfig.openai.apiKey = 'sk-test-key';
        mockConfig.openai.baseUrl = undefined;
        mockConfig.anthropic.apiKey = 'sk-ant-test-key';
        mockConfig.anthropic.baseUrl = undefined;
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
        vi.clearAllMocks();
    });

    // ==========================================
    // Chat Model Creation Tests
    // ==========================================
    describe('createChatModel', () => {
        it('should create OpenAI chat model', () => {
            mockConfig.provider = 'openai';
            mockConfig.openai.baseUrl = 'https://openai-chat-proxy.example/v1';
            const model = createChatModel(true, 0.5);

            expect(mockChatOpenAI).toHaveBeenCalledWith(expect.objectContaining({
                modelName: 'gpt-4o-mini',
                temperature: 0.5,
                streaming: true,
                apiKey: 'sk-test-key',
                configuration: {
                    baseURL: 'https://openai-chat-proxy.example/v1',
                },
            }));
            expect(model).toBeDefined();
        });

        it('should create Anthropic chat model', () => {
            mockConfig.provider = 'anthropic';
            mockConfig.anthropic.baseUrl = 'https://anthropic-chat-proxy.example';
            const model = createChatModel(false, 0.7);

            expect(mockChatAnthropic).toHaveBeenCalledWith(expect.objectContaining({
                modelName: 'claude-3-5-sonnet-20241022',
                temperature: 0.7,
                streaming: false,
                apiKey: 'sk-ant-test-key',
                anthropicApiUrl: 'https://anthropic-chat-proxy.example',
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
            mockConfig.openai.baseUrl = 'https://openai-proxy.example/v1';
            const model = createEmbeddingModel();

            expect(mockOpenAIEmbeddings).toHaveBeenCalledWith(expect.objectContaining({
                configuration: {
                    baseURL: 'https://openai-proxy.example/v1',
                },
            }));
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

        it('abandons a queued request without dispatch or token charge when its signal aborts', async () => {
            Object.assign(mockConfig.rateLimit, { maxConcurrent: 1, maxQueueWaitMs: 120000 });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise, 60);
            await Promise.resolve();

            const controller = new AbortController();
            const queuedFn = vi.fn().mockResolvedValue('late');
            const queued = withRateLimit(queuedFn, 40, { signal: controller.signal });
            await Promise.resolve();
            expect(getRateLimitStatus().queuedRequests).toBe(1);

            controller.abort();
            await expect(queued).rejects.toThrow('AI provider request aborted');
            activeGate.resolve();
            await active;

            expect(queuedFn).not.toHaveBeenCalled();
            expect(getRateLimitStatus()).toMatchObject({
                queuedRequests: 0,
                tokensToday: 180,
                reservedTokensToday: 0,
            });
        });

        it('charges the rounded worst-case token exposure for all three attempts', async () => {
            await withRateLimit(vi.fn().mockResolvedValue('result'), 1.2);

            expect(getRateLimitStatus()).toMatchObject({
                tokensToday: 6,
                reservedTokensToday: 0,
            });
        });

        it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE])(
            'rejects unsafe provider token estimate %s before admission',
            async estimate => {
                const fn = vi.fn();
                await expect(withRateLimit(fn, estimate)).rejects.toMatchObject({
                    code: 'RATE_LIMITED',
                });
                expect(fn).not.toHaveBeenCalled();
            },
        );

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
                tokenBudgetPerDay: 300,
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
            expect(getRateLimitStatus().tokensToday).toBe(180);
        });

        it('counts queued token reservations against the daily budget', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 300,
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
            expect(getRateLimitStatus().tokensToday).toBe(300);
        });

        it('releases a daily reservation when a queued request times out', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 300,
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
            expect(getRateLimitStatus().tokensToday).toBe(300);
        });

        it('releases a daily reservation when queue admission overflows', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxQueuedRequests: 1,
                maxQueueWaitMs: 120000,
                tokenBudgetPerDay: 600,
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
            expect(getRateLimitStatus().tokensToday).toBe(600);
        });

        it('retains ambiguous daily exposure when the provider function rejects after invocation', async () => {
            mockConfig.rateLimit.tokenBudgetPerDay = 300;

            await expect(withRateLimit(
                vi.fn().mockRejectedValue(new Error('provider failed')),
                100,
            )).rejects.toThrow('provider failed');

            await expect(withRateLimit(vi.fn().mockResolvedValue('retry'), 100))
                .rejects.toMatchObject({ code: 'RATE_LIMITED' });
            expect(getRateLimitStatus().tokensToday).toBe(300);
        });

        it('does not charge an old-window queued reservation into the new day', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 300,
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
            expect(getRateLimitStatus().tokensToday).toBe(300);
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
            mockConfig.rateLimit.tokenBudgetPerDay = 300;
            await withRateLimit(vi.fn().mockResolvedValue('first'), 100);
            await expect(withRateLimit(vi.fn(), 1)).rejects.toMatchObject({
                code: 'RATE_LIMITED',
            });

            await vi.advanceTimersByTimeAsync(86400000);

            await expect(withRateLimit(vi.fn().mockResolvedValue('next day'), 1))
                .resolves.toBe('next day');
            expect(getRateLimitStatus().tokensToday).toBe(3);
        });

        it('starts from clean state after the test reset hook runs', () => {
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                requestsThisMinute: 0,
                tokensToday: 0,
                queuedRequests: 0,
            });
        });

        it('holds one admission slot until a provider stream is fully consumed', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxRequestsPerMinute: 10,
                tokenBudgetPerDay: 150,
                maxQueueWaitMs: 120000,
            });
            const streamGate = createDeferred<void>();
            const stream = withRateLimitAsyncIterable(async () => (async function* () {
                yield 'first';
                await streamGate.promise;
                yield 'second';
            })(), 40);

            await expect(stream.next()).resolves.toEqual({ value: 'first', done: false });

            const queuedFn = vi.fn().mockResolvedValue('queued');
            const queuedRequest = withRateLimit(queuedFn, 10);
            await Promise.resolve();
            expect(queuedFn).not.toHaveBeenCalled();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 1,
                queuedRequests: 1,
                tokensToday: 0,
            });

            streamGate.resolve();
            await expect(stream.next()).resolves.toEqual({ value: 'second', done: false });
            expect(queuedFn).not.toHaveBeenCalled();
            await expect(stream.next()).resolves.toEqual({ value: undefined, done: true });
            await expect(queuedRequest).resolves.toBe('queued');

            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 150,
            });
        });

        it('closes a provider stream when the consumer returns early and retains ambiguous exposure', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 300,
            });
            const providerClosed = vi.fn();
            const stream = withRateLimitAsyncIterable(async () => (async function* () {
                try {
                    yield 'first';
                    yield 'unused';
                } finally {
                    providerClosed();
                }
            })(), 50);

            await expect(stream.next()).resolves.toEqual({ value: 'first', done: false });
            await expect(stream.return(undefined)).resolves.toEqual({ value: undefined, done: true });

            expect(providerClosed).toHaveBeenCalledOnce();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 150,
            });
            await expect(withRateLimit(vi.fn().mockResolvedValue('retry'), 50))
                .resolves.toBe('retry');
            expect(getRateLimitStatus().tokensToday).toBe(300);
        });

        it('releases a stream slot and retains ambiguous usage when the provider throws during iteration', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 75,
            });
            const stream = withRateLimitAsyncIterable(async () => (async function* () {
                yield 'first';
                throw new Error('provider stream failed');
            })(), 25);

            await expect(stream.next()).resolves.toEqual({ value: 'first', done: false });
            await expect(stream.next()).rejects.toThrow('provider stream failed');
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 75,
            });
            await expect(withRateLimit(vi.fn().mockResolvedValue('recovered'), 25))
                .rejects.toMatchObject({ code: 'RATE_LIMITED' });
        });

        it('bounds and times out queued streams without leaving pending waiters', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxQueuedRequests: 1,
                maxQueueWaitMs: 1000,
                tokenBudgetPerDay: 300,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise);
            await Promise.resolve();

            const queuedFactory = vi.fn(async () => (async function* () { yield 'late'; })());
            const queuedStream = withRateLimitAsyncIterable(queuedFactory, 50);
            const queuedNext = queuedStream.next();
            const timeoutAssertion = expect(queuedNext).rejects.toMatchObject({ code: 'RATE_LIMITED' });
            await Promise.resolve();

            const overflowFactory = vi.fn(async () => (async function* () { yield 'overflow'; })());
            const overflowStream = withRateLimitAsyncIterable(overflowFactory, 50);
            await expect(overflowStream.next()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
            expect(overflowFactory).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1000);
            await timeoutAssertion;
            expect(queuedFactory).not.toHaveBeenCalled();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 1,
                queuedRequests: 0,
                tokensToday: 0,
            });

            activeGate.resolve();
            await active;
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
            });
        });

        it('removes an aborted queued stream without disturbing FIFO admission', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                maxQueuedRequests: 2,
                maxQueueWaitMs: 120000,
                tokenBudgetPerDay: 300,
            });
            const activeGate = createDeferred<void>();
            const active = withRateLimit(() => activeGate.promise);
            await Promise.resolve();

            const controller = new AbortController();
            const abortedFactory = vi.fn(async () => (async function* () { yield 'unused'; })());
            const abortedStream = withRateLimitAsyncIterable(
                abortedFactory,
                50,
                { signal: controller.signal },
            );
            const abortedNext = abortedStream.next();
            const abortAssertion = expect(abortedNext).rejects.toMatchObject({
                message: 'AI provider request aborted',
                code: 'SERVICE_UNAVAILABLE',
            });

            const admittedFn = vi.fn().mockResolvedValue('next');
            const admitted = withRateLimit(admittedFn, 50);
            await Promise.resolve();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 1,
                queuedRequests: 2,
                tokensToday: 0,
            });

            controller.abort();
            await abortAssertion;
            expect(abortedFactory).not.toHaveBeenCalled();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 1,
                queuedRequests: 1,
                tokensToday: 0,
            });

            activeGate.resolve();
            await active;
            await expect(admitted).resolves.toBe('next');
            expect(admittedFn).toHaveBeenCalledOnce();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 150,
            });
        });

        it('aborts active stream iteration, closes the provider, and retains ambiguous usage', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 75,
            });
            const controller = new AbortController();
            const providerClosed = vi.fn();
            const stream = withRateLimitAsyncIterable(async () => (async function* () {
                try {
                    yield 'first';
                    await new Promise<void>(resolve => {
                        controller.signal.addEventListener('abort', () => resolve(), { once: true });
                    });
                    yield 'after abort';
                } finally {
                    providerClosed();
                }
            })(), 25, { signal: controller.signal });

            await expect(stream.next()).resolves.toEqual({ value: 'first', done: false });
            const pendingNext = stream.next();
            const abortAssertion = expect(pendingNext).rejects.toMatchObject({
                message: 'AI provider request aborted',
            });
            await Promise.resolve();
            controller.abort();
            await abortAssertion;

            expect(providerClosed).toHaveBeenCalledOnce();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 75,
            });
            await expect(withRateLimit(vi.fn().mockResolvedValue('recovered'), 25))
                .rejects.toMatchObject({ code: 'RATE_LIMITED' });
        });

        it('releases setup admission promptly and closes a provider iterable that resolves after abort', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 75,
            });
            const controller = new AbortController();
            const setup = createDeferred<AsyncIterable<string>>();
            const setupStarted = createDeferred<void>();
            const setupFactory = vi.fn(() => {
                setupStarted.resolve();
                return setup.promise;
            });
            const closeResult = createDeferred<IteratorResult<string>>();
            const iterator: AsyncIterator<string> = {
                next: vi.fn(),
                return: vi.fn().mockReturnValue(closeResult.promise),
            };
            const lateIterable: AsyncIterable<string> = {
                [Symbol.asyncIterator]: () => iterator,
            };
            const unhandled = vi.fn();
            process.on('unhandledRejection', unhandled);

            try {
                const stream = withRateLimitAsyncIterable(
                    setupFactory,
                    25,
                    { signal: controller.signal },
                );
                const pendingNext = stream.next();
                const abortAssertion = expect(pendingNext).rejects.toMatchObject({
                    message: 'AI provider request aborted',
                });
                await setupStarted.promise;
                expect(setupFactory).toHaveBeenCalledOnce();
                expect(getRateLimitStatus()).toMatchObject({
                    activeRequests: 1,
                    reservedTokensToday: 75,
                    tokensToday: 0,
                });

                controller.abort();
                await abortAssertion;
                expect(getRateLimitStatus()).toMatchObject({
                    activeRequests: 0,
                    reservedTokensToday: 0,
                    tokensToday: 75,
                });

                setup.resolve(lateIterable);
                await Promise.resolve();
                await Promise.resolve();
                expect(iterator.return).toHaveBeenCalledOnce();
                expect(iterator.next).not.toHaveBeenCalled();

                closeResult.reject(new Error('late provider close failure'));
                await Promise.resolve();
                await Promise.resolve();
                expect(unhandled).not.toHaveBeenCalled();
            } finally {
                process.off('unhandledRejection', unhandled);
            }
        });

        it('releases setup admission promptly and observes a provider factory rejection after abort', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 75,
            });
            const controller = new AbortController();
            const setup = createDeferred<AsyncIterable<string>>();
            const setupStarted = createDeferred<void>();
            const setupFactory = vi.fn(() => {
                setupStarted.resolve();
                return setup.promise;
            });
            const unhandled = vi.fn();
            process.on('unhandledRejection', unhandled);

            try {
                const stream = withRateLimitAsyncIterable(
                    setupFactory,
                    25,
                    { signal: controller.signal },
                );
                const pendingNext = stream.next();
                const abortAssertion = expect(pendingNext).rejects.toMatchObject({
                    message: 'AI provider request aborted',
                });
                await setupStarted.promise;
                expect(setupFactory).toHaveBeenCalledOnce();
                expect(getRateLimitStatus()).toMatchObject({
                    activeRequests: 1,
                    reservedTokensToday: 75,
                });

                controller.abort();
                await abortAssertion;
                expect(getRateLimitStatus()).toMatchObject({
                    activeRequests: 0,
                    reservedTokensToday: 0,
                    tokensToday: 75,
                });

                setup.reject(new Error('late provider setup rejection'));
                await Promise.resolve();
                await Promise.resolve();
                expect(unhandled).not.toHaveBeenCalled();
            } finally {
                process.off('unhandledRejection', unhandled);
            }
        });

        it('settles promptly on abort when provider return hangs and observes late next rejection', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 1,
                tokenBudgetPerDay: 75,
            });
            const controller = new AbortController();
            const lateNext = createDeferred<IteratorResult<string>>();
            const neverReturns = new Promise<IteratorResult<string>>(() => undefined);
            const iterator = {
                next: vi.fn()
                    .mockResolvedValueOnce({ value: 'first', done: false })
                    .mockReturnValueOnce(lateNext.promise),
                return: vi.fn().mockReturnValue(neverReturns),
            };
            const iterable = { [Symbol.asyncIterator]: () => iterator };
            const unhandled = vi.fn();
            process.on('unhandledRejection', unhandled);

            try {
                const stream = withRateLimitAsyncIterable(
                    async () => iterable,
                    25,
                    { signal: controller.signal },
                );
                await expect(stream.next()).resolves.toEqual({ value: 'first', done: false });
                const pendingNext = stream.next();
                const abortAssertion = expect(pendingNext).rejects.toMatchObject({
                    message: 'AI provider request aborted',
                });
                await Promise.resolve();

                controller.abort();
                await abortAssertion;
                expect(iterator.return).toHaveBeenCalledOnce();
                expect(getRateLimitStatus()).toMatchObject({
                    activeRequests: 0,
                    queuedRequests: 0,
                    tokensToday: 75,
                });

                lateNext.reject(new Error('late provider rejection'));
                await Promise.resolve();
                await Promise.resolve();
                expect(unhandled).not.toHaveBeenCalled();
            } finally {
                process.off('unhandledRejection', unhandled);
            }
        });

        it('times out provider stream setup and releases the admission lease', async () => {
            const neverSetsUp = new Promise<AsyncIterable<string>>(() => undefined);
            const stream = withRateLimitAsyncIterable(() => neverSetsUp, 25);
            const outcome = stream.next().then(
                () => 'resolved',
                error => error as AIProviderError,
            );

            await vi.advanceTimersByTimeAsync(90_000);
            await expect(outcome).resolves.toMatchObject({
                message: 'AI provider request aborted',
                code: 'SERVICE_UNAVAILABLE',
            });
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                reservedTokensToday: 0,
            });
        });

        it('times out a provider that never emits its first chunk', async () => {
            let providerSignal: AbortSignal | undefined;
            const iterator = {
                next: vi.fn(() => new Promise<IteratorResult<string>>(() => undefined)),
                return: vi.fn(() => new Promise<IteratorResult<string>>(() => undefined)),
            };
            const stream = withRateLimitAsyncIterable(signal => {
                providerSignal = signal;
                return { [Symbol.asyncIterator]: () => iterator };
            }, 25);
            const outcome = stream.next().then(
                () => 'resolved',
                error => error as AIProviderError,
            );

            await vi.advanceTimersByTimeAsync(30_000);
            await expect(outcome).resolves.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
            expect(providerSignal?.aborted).toBe(true);
            expect(iterator.return).toHaveBeenCalledOnce();
            expect(getRateLimitStatus().activeRequests).toBe(0);
        });

        it('times out when a provider stalls after its first chunk', async () => {
            const iterator = {
                next: vi.fn()
                    .mockResolvedValueOnce({ value: 'first', done: false })
                    .mockReturnValueOnce(new Promise<IteratorResult<string>>(() => undefined)),
                return: vi.fn(() => new Promise<IteratorResult<string>>(() => undefined)),
            };
            const stream = withRateLimitAsyncIterable(
                () => ({ [Symbol.asyncIterator]: () => iterator }),
                25,
            );
            await expect(stream.next()).resolves.toEqual({ value: 'first', done: false });
            const outcome = stream.next().then(
                () => 'resolved',
                error => error as AIProviderError,
            );

            await vi.advanceTimersByTimeAsync(30_000);
            await expect(outcome).resolves.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                reservedTokensToday: 0,
            });
        });

        it('enforces the absolute stream deadline even when each chunk is timely', async () => {
            const iterator = {
                next: vi.fn(() => new Promise<IteratorResult<string>>(resolve => {
                    setTimeout(() => resolve({ value: 'chunk', done: false }), 25_000);
                })),
                return: vi.fn().mockResolvedValue({ value: undefined, done: true }),
            };
            const stream = withRateLimitAsyncIterable(
                () => ({ [Symbol.asyncIterator]: () => iterator }),
                25,
            );

            for (let index = 0; index < 3; index += 1) {
                const next = stream.next();
                await vi.advanceTimersByTimeAsync(25_000);
                await expect(next).resolves.toEqual({ value: 'chunk', done: false });
            }
            const finalOutcome = stream.next().then(
                () => 'resolved',
                error => error as AIProviderError,
            );
            await vi.advanceTimersByTimeAsync(15_000);

            await expect(finalOutcome).resolves.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
            expect(iterator.return).toHaveBeenCalledOnce();
            expect(getRateLimitStatus().activeRequests).toBe(0);
        });

        it('releases all five leases when five providers ignore abort and stall', async () => {
            Object.assign(mockConfig.rateLimit, {
                maxConcurrent: 5,
                tokenBudgetPerDay: 750,
            });
            const signals: AbortSignal[] = [];
            const returnCalls: Array<ReturnType<typeof vi.fn>> = [];
            const streams = Array.from({ length: 5 }, () => withRateLimitAsyncIterable(
                signal => {
                    signals.push(signal);
                    const close = vi.fn(() => new Promise<IteratorResult<string>>(() => undefined));
                    returnCalls.push(close);
                    return {
                        [Symbol.asyncIterator]: () => ({
                            next: () => new Promise<IteratorResult<string>>(() => undefined),
                            return: close,
                        }),
                    };
                },
                25,
            ));
            const outcomes = streams.map(stream => stream.next().then(
                () => 'resolved',
                error => error as AIProviderError,
            ));
            await Promise.resolve();
            expect(getRateLimitStatus().activeRequests).toBe(5);

            await vi.advanceTimersByTimeAsync(30_000);
            await expect(Promise.all(outcomes)).resolves.toEqual(
                Array.from({ length: 5 }, () => expect.objectContaining({
                    code: 'SERVICE_UNAVAILABLE',
                })),
            );
            expect(signals.every(signal => signal.aborted)).toBe(true);
            expect(returnCalls.every(close => close.mock.calls.length === 1)).toBe(true);
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                reservedTokensToday: 0,
                tokensToday: 375,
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
                json: vi.fn().mockResolvedValue({ embeddings: [Array(1536).fill(0.1)] }),
            } as unknown as Response);

            await expect(embedding).resolves.toEqual(Array(1536).fill(0.1));
            await expect(chat).resolves.toEqual({ content: 'chat response', totalTokens: 5 });
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 3069,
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
        const HEALTH_TEST_START = new Date('2026-07-16T12:00:00.000Z');

        beforeEach(() => {
            vi.useFakeTimers();
            vi.setSystemTime(HEALTH_TEST_START);
        });

        afterEach(() => {
            resetRateLimitStateForTesting();
            vi.clearAllTimers();
            vi.useRealTimers();
        });

        it('returns a content-free provider status through shared admission', async () => {
            mockConfig.provider = 'openai';
            const health = await checkProviderHealth();

            expect(health).toEqual({
                healthy: true,
                provider: 'openai',
                embeddingModel: 'text-embedding-3-small',
                chatModel: 'gpt-4o-mini',
            });
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 9,
            });
        });

        it('single-flights concurrent probes and caches rapid status reads', async () => {
            let resolveProbe!: (value: number[]) => void;
            const probePromise = new Promise<number[]>(resolve => {
                resolveProbe = resolve;
            });
            const embedQuery = vi.fn().mockReturnValue(probePromise);
            mockOpenAIEmbeddings.mockImplementationOnce(function () {
                return ({
                embedQuery,
                embedDocuments: vi.fn().mockResolvedValue([Array(1536).fill(0.1)]),
            });
            });

            const first = checkProviderHealth();
            const second = checkProviderHealth();
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
            expect(mockOpenAIEmbeddings).toHaveBeenCalledOnce();
            expect(embedQuery).toHaveBeenCalledOnce();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 1,
                queuedRequests: 0,
            });

            resolveProbe(Array(1536).fill(0.1));
            await expect(Promise.all([first, second])).resolves.toEqual([
                expect.objectContaining({ healthy: true }),
                expect.objectContaining({ healthy: true }),
            ]);

            await expect(checkProviderHealth()).resolves.toMatchObject({ healthy: true });
            await vi.advanceTimersByTimeAsync(4999);
            await expect(checkProviderHealth()).resolves.toMatchObject({ healthy: true });
            expect(mockOpenAIEmbeddings).toHaveBeenCalledOnce();

            await vi.advanceTimersByTimeAsync(1);
            await expect(checkProviderHealth()).resolves.toMatchObject({ healthy: true });
            expect(mockOpenAIEmbeddings).toHaveBeenCalledTimes(2);
        });

        it('caches failed probes briefly without exposing provider error content', async () => {
            mockOpenAIEmbeddings.mockImplementationOnce(function () {
                return ({
                embedQuery: vi.fn().mockRejectedValue(new Error('secret upstream endpoint failed')),
                embedDocuments: vi.fn().mockResolvedValue([Array(1536).fill(0.1)]),
            });
            });

            const first = await checkProviderHealth();
            const cached = await checkProviderHealth();

            expect(first).toEqual({
                healthy: false,
                provider: 'openai',
                embeddingModel: 'text-embedding-3-small',
                chatModel: 'gpt-4o-mini',
                error: 'AI provider health check failed',
            });
            expect(cached).toEqual(first);
            expect(JSON.stringify(first)).not.toContain('secret upstream endpoint');
            expect(mockOpenAIEmbeddings).toHaveBeenCalledOnce();
            expect(getRateLimitStatus()).toMatchObject({
                activeRequests: 0,
                queuedRequests: 0,
                tokensToday: 9,
            });
        });

        it.each([
            ['1535 dimensions', Array(1535).fill(0.1)],
            ['1537 dimensions', Array(1537).fill(0.1)],
            ['NaN value', [...Array(1535).fill(0.1), Number.NaN]],
            ['positive infinity', [...Array(1535).fill(0.1), Number.POSITIVE_INFINITY]],
            ['negative infinity', [...Array(1535).fill(0.1), Number.NEGATIVE_INFINITY]],
        ])('fails closed for an invalid health embedding: %s', async (_label, vector) => {
            mockOpenAIEmbeddings.mockImplementationOnce(function () {
                return ({
                embedQuery: vi.fn().mockResolvedValue(vector),
                embedDocuments: vi.fn().mockResolvedValue([Array(1536).fill(0.1)]),
            });
            });

            const health = await checkProviderHealth();

            expect(health).toEqual({
                healthy: false,
                provider: 'openai',
                embeddingModel: 'text-embedding-3-small',
                chatModel: 'gpt-4o-mini',
                error: 'AI provider health check failed',
            });
            expect(JSON.stringify(health)).not.toMatch(/NaN|Infinity|1535|1537/);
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
