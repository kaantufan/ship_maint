import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================
// Hoisted mocks
// ============================================
const {
    mockTenantPrisma,
    mockAIProviderService,
    mockRAGPipeline,
    mockLogger,
    mockLogAiCost,
} = vi.hoisted(() => {
    const mockPrisma = {
        aiUsageQuota: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        aiCostLog: {
            aggregate: vi.fn().mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } }),
        },
        ragConversation: {
            findFirst: vi.fn(),
            findMany: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            deleteMany: vi.fn(),
        },
    };

    const mockTenantPrisma = vi.fn(() => mockPrisma);

    const mockAIProviderService = {
        createChatModel: vi.fn(),
        getSystemPrompt: vi.fn().mockReturnValue('System prompt here'),
        withRateLimit: vi.fn((fn: () => any) => fn()),
        acquireProviderLease: vi.fn().mockResolvedValue({ release: vi.fn() }),
        checkProviderHealth: vi.fn().mockResolvedValue({
            healthy: true,
            provider: 'openai',
            chatModel: 'gpt-4o-mini',
        }),
        AIProviderError: class AIProviderError extends Error {
            constructor(message: string, public provider: string, public code: string = 'ERROR') {
                super(message);
                this.name = 'AIProviderError';
            }
        },
    };

    const mockRAGPipeline = {
        retrieveContext: vi.fn(),
        RAGContext: class RAGContext {
            constructor(
                public content: string,
                public sources: any[],
                public totalTokens: number
            ) {}
        },
        RAGPipelineError: class RAGPipelineError extends Error {
            constructor(message: string, public code: string = 'ERROR') {
                super(message);
                this.name = 'RAGPipelineError';
            }
        },
    };

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    };
    const mockLogAiCost = vi.fn().mockResolvedValue(undefined);

    return {
        mockTenantPrisma,
        mockAIProviderService,
        mockRAGPipeline,
        mockLogger,
        mockLogAiCost,
        mockPrisma,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: mockTenantPrisma,
    TenantPrismaClient: class TenantPrismaClient {},
}));

vi.mock('../../config/aiConfig', () => ({
    getAIConfig: vi.fn(() => ({
        provider: 'openai',
        openai: {
            apiKey: 'test-key',
            chatModel: 'gpt-4o-mini',
            embeddingModel: 'text-embedding-3-small',
        },
        embeddings: { dimensions: 1536, chunkSize: 1000, chunkOverlap: 200, batchSize: 100 },
        rateLimit: { maxConcurrent: 3, maxRequestsPerMinute: 60, tokenBudgetPerDay: 1000000 },
    })),
    aiConfig: {
        provider: 'openai',
        openai: { apiKey: 'test-key', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small' },
    },
    ChatbotType: {
        HELP: 'HELP',
        MANUAL: 'MANUAL',
        MAINTENANCE: 'MAINTENANCE',
    },
    getModelInfo: vi.fn(() => ({
        provider: 'openai',
        chatModel: 'gpt-4o-mini',
        embeddingModel: 'text-embedding-3-small',
        embeddingDimensions: 1536,
    })),
    CHATBOT_SYSTEM_PROMPTS: {
        HELP: 'You are a helpful assistant.',
        MANUAL: 'You are a technical manual assistant.',
        MAINTENANCE: 'You are a maintenance assistant.',
    },
}));

vi.mock('./aiProviderService', () => mockAIProviderService);

vi.mock('./ragPipeline', () => mockRAGPipeline);

// Drift fix: chatService imports `logAiCost` from costTracker which calls
// the real prisma instance — without mocking we get Prisma binary engine
// errors in stderr. Mock it as no-op.
vi.mock('./costTracker', () => ({
    logAiCost: mockLogAiCost,
    estimateCost: vi.fn().mockReturnValue(0),
}));

vi.mock('../../config/logger', () => ({
    default: mockLogger,
}));

vi.mock('@langchain/core/messages', () => ({
    HumanMessage: class HumanMessage {
        constructor(public content: string) {}
    },
    SystemMessage: class SystemMessage {
        constructor(public content: string) {}
    },
    AIMessage: class AIMessage {
        constructor(public content: string) {}
    },
    BaseMessage: class BaseMessage {
        constructor(public content: string) {}
    },
}));

// ============================================
// Import service after mocks
// ============================================
import {
    chat,
    streamChat,
    getConversations,
    getConversation,
    deleteConversation,
    clearConversations,
    checkChatHealth,
    ChatServiceError,
} from './chatService';

describe('Chat Service', () => {
    const mockPrisma = {
        aiUsageQuota: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        aiCostLog: {
            aggregate: vi.fn().mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } }),
        },
        ragConversation: {
            findFirst: vi.fn(),
            findMany: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            deleteMany: vi.fn(),
        },
    };

    beforeEach(() => {
        vi.clearAllMocks();
        // Reset mockTenantPrisma to return mockPrisma
        mockTenantPrisma.mockReturnValue(mockPrisma);
        // Drift fix: afterEach's vi.resetAllMocks() wipes hoisted defaults,
        // so we re-establish the healthy provider default here.
        mockAIProviderService.checkProviderHealth.mockResolvedValue({
            healthy: true,
            provider: 'openai',
            chatModel: 'gpt-4o-mini',
        });
        mockAIProviderService.getSystemPrompt.mockReturnValue('System prompt here');
        mockAIProviderService.withRateLimit.mockImplementation((fn: () => any) => fn());
        mockAIProviderService.acquireProviderLease.mockResolvedValue({ release: vi.fn() });
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // Chat Completion Tests
    // ==========================================
    describe('chat', () => {
        it('should complete chat with RAG context', async () => {
            // Setup full mock chain
            const mockModel = {
                invoke: vi.fn().mockResolvedValue({ content: 'This is the answer' }),
            };
            mockAIProviderService.createChatModel.mockReturnValue(mockModel);
            mockAIProviderService.withRateLimit.mockImplementation(async (fn) => await fn());

            mockRAGPipeline.retrieveContext.mockResolvedValue({
                content: 'Relevant context from documents',
                sources: [
                    {
                        content: 'Document content',
                        similarity: 0.9,
                        sourceDocument: 'manual.pdf',
                        pageNumber: 5,
                    },
                ],
                totalTokens: 100,
            });

            // Mock conversation creation and update
            mockPrisma.ragConversation.findFirst.mockResolvedValue(null);
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                messages: [],
            });
            mockPrisma.ragConversation.update.mockResolvedValue({ id: 'conv-1' });

            const result = await chat(
                'What is the maintenance procedure?',
                'MAINTENANCE',
                'company-1',
                'user-1',
                { enableRAG: true, facilityId: 'facility-1' }
            );

            expect(result.content).toBeDefined();
            expect(result.conversationId).toBe('conv-1');
            expect(result.sources).toHaveLength(1);
            expect(result.confidence).toBeGreaterThan(0);
            expect(result.tokensUsed).toHaveProperty('prompt');
            expect(result.tokensUsed).toHaveProperty('completion');
            expect(result.tokensUsed).toHaveProperty('total');
        });

        it('should add warning for low confidence results', async () => {
            const mockModel = {
                invoke: vi.fn().mockResolvedValue({ content: 'Uncertain answer' }),
            };
            mockAIProviderService.createChatModel.mockReturnValue(mockModel);

            mockRAGPipeline.retrieveContext.mockResolvedValue({
                content: 'Some context',
                sources: [{ content: 'Source', similarity: 0.4 }], // Low similarity
                totalTokens: 50,
            });

            // After createConversation, findFirst should resolve the new conv
            // (drift fix — saveConversationMessages calls findFirst and throws if null)
            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.update.mockResolvedValue({ id: 'conv-1' });

            const result = await chat(
                'Question?',
                'MANUAL',
                'company-1',
                'user-1',
                { enableRAG: true, facilityId: 'facility-1' }
            );

            expect(result.content).toContain('⚠️ Low confidence match');
        });

        it('should use existing conversation when provided', async () => {
            const mockModel = {
                invoke: vi.fn().mockResolvedValue({ content: 'Answer' }),
            };
            mockAIProviderService.createChatModel.mockReturnValue(mockModel);

            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'existing-conv',
                messages: [
                    { role: 'user', content: 'Previous question', timestamp: new Date().toISOString() },
                    { role: 'assistant', content: 'Previous answer', timestamp: new Date().toISOString() },
                ],
            });
            mockPrisma.ragConversation.update.mockResolvedValue({ id: 'existing-conv' });

            mockRAGPipeline.retrieveContext.mockResolvedValue({
                content: '',
                sources: [],
                totalTokens: 0,
            });

            const result = await chat(
                'New question?',
                'HELP',
                'company-1',
                'user-1',
                { conversationId: 'existing-conv' }
            );

            expect(result.conversationId).toBe('existing-conv');
            expect(mockPrisma.ragConversation.findFirst).toHaveBeenCalledWith({
                where: { id: 'existing-conv', userId: 'user-1' },
            });
        });

        it('should disable RAG when specified', async () => {
            const mockModel = {
                invoke: vi.fn().mockResolvedValue({ content: 'Answer without context' }),
            };
            mockAIProviderService.createChatModel.mockReturnValue(mockModel);

            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.update.mockResolvedValue({ id: 'conv-1' });

            const result = await chat(
                'Question?',
                'HELP',
                'company-1',
                'user-1',
                { enableRAG: false }
            );

            expect(mockRAGPipeline.retrieveContext).not.toHaveBeenCalled();
            expect(result.sources).toEqual([]);
        });

        it('should throw ChatServiceError on failure', async () => {
            mockPrisma.ragConversation.findFirst.mockRejectedValue(new Error('DB Error'));

            await expect(
                chat('Question?', 'HELP', 'company-1', 'user-1')
            ).rejects.toThrow(ChatServiceError);
        });

        it('blocks credential material before creating AI state or calling the provider', async () => {
            await expect(chat(
                'Please inspect password=opaque-secret-value',
                'HELP',
                'company-1',
                'user-1',
                { enableRAG: false },
            )).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

            expect(mockPrisma.ragConversation.create).not.toHaveBeenCalled();
            expect(mockAIProviderService.createChatModel).not.toHaveBeenCalled();
            expect(mockAIProviderService.withRateLimit).not.toHaveBeenCalled();
        });

        it('redacts PII in the exact chat provider payload', async () => {
            const mockModel = {
                invoke: vi.fn().mockResolvedValue({ content: 'Answer' }),
            };
            mockAIProviderService.createChatModel.mockReturnValue(mockModel);
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });
            mockPrisma.ragConversation.update.mockResolvedValue({ id: 'conv-1' });

            await chat(
                'Email operator@example.com about pump P-42.',
                'HELP',
                'company-1',
                'user-1',
                { enableRAG: false },
            );

            const messages = mockModel.invoke.mock.calls[0][0] as Array<{ content: string }>;
            expect(messages.at(-1)?.content).toBe('Email [REDACTED_EMAIL] about pump P-42.');
        });

        it('blocks a credential split across stored and current messages', async () => {
            mockAIProviderService.getSystemPrompt.mockReturnValueOnce('password=');
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });

            await expect(chat(
                'opaque-secret-value',
                'HELP',
                'company-1',
                'user-1',
                { enableRAG: false },
            )).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

            expect(mockAIProviderService.createChatModel).not.toHaveBeenCalled();
            expect(mockAIProviderService.withRateLimit).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // Streaming Chat Tests
    // ==========================================
    describe('streamChat', () => {
        it('should stream chat responses', async () => {
            const release = vi.fn();
            mockAIProviderService.acquireProviderLease.mockResolvedValueOnce({ release });
            const mockModel = {
                stream: vi.fn().mockResolvedValue(
                    (async function* () {
                        yield { content: 'First' };
                        yield { content: ' chunk' };
                        yield { content: ' of' };
                        yield { content: ' response' };
                    })()
                ),
            };
            mockAIProviderService.createChatModel.mockReturnValue(mockModel);

            mockRAGPipeline.retrieveContext.mockResolvedValue({
                content: 'Context',
                sources: [{ content: 'Source', similarity: 0.9 }],
                totalTokens: 50,
            });

            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.update.mockResolvedValue({ id: 'conv-1' });

            const chunks: any[] = [];
            const stream = streamChat('Question?', 'HELP', 'company-1', 'user-1');

            for await (const chunk of stream) {
                chunks.push(chunk);
            }

            expect(chunks.length).toBeGreaterThan(0);
            const finalChunk = chunks[chunks.length - 1];
            expect(finalChunk.done).toBe(true);
            expect(finalChunk.sources).toBeDefined();
            expect(mockAIProviderService.acquireProviderLease).toHaveBeenCalledOnce();
            expect(release).toHaveBeenCalledWith(expect.any(Number));
            expect(mockModel.stream).toHaveBeenCalledWith(expect.any(Array), { signal: undefined });
        });

        it('releases provider admission when streaming fails mid-response', async () => {
            const release = vi.fn();
            mockAIProviderService.acquireProviderLease.mockResolvedValueOnce({ release });
            mockAIProviderService.createChatModel.mockReturnValue({
                stream: vi.fn().mockResolvedValue((async function* () {
                    yield { content: 'partial' };
                    throw new Error('provider disconnected');
                })()),
            });
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });

            const consume = async () => {
                for await (const _chunk of streamChat('Question?', 'HELP', 'company-1', 'user-1', { enableRAG: false })) {
                    // Consume until the provider throws.
                }
            };

            await expect(consume()).rejects.toThrow(ChatServiceError);
            expect(release).toHaveBeenCalledOnce();
        });

        it('persists, accounts and releases quota before exposing the terminal chunk', async () => {
            const releaseProvider = vi.fn();
            const releaseQuota = vi.fn().mockResolvedValue(undefined);
            mockAIProviderService.acquireProviderLease.mockResolvedValueOnce({ release: releaseProvider });
            mockAIProviderService.createChatModel.mockReturnValue({
                stream: vi.fn().mockResolvedValue((async function* () {
                    yield { content: 'complete answer' };
                })()),
            });
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });
            mockPrisma.ragConversation.update.mockResolvedValue({ id: 'conv-1' });

            const iterator = streamChat('Question?', 'HELP', 'company-1', 'user-1', {
                enableRAG: false,
                quotaReservation: { release: releaseQuota },
            });
            let terminal: Awaited<ReturnType<typeof iterator.next>>;
            do {
                terminal = await iterator.next();
            } while (!terminal.value?.done);

            expect(mockPrisma.ragConversation.update).toHaveBeenCalledOnce();
            expect(mockLogAiCost).toHaveBeenCalledOnce();
            expect(releaseProvider).toHaveBeenCalledWith(expect.any(Number));
            expect(releaseQuota).toHaveBeenCalledOnce();

            // Mirrors the route's break on payload.done=true.
            await iterator.return(undefined);
            expect(releaseQuota).toHaveBeenCalledOnce();
        });

        it('releases provider admission and quota when the consumer returns early', async () => {
            const releaseProvider = vi.fn();
            const releaseQuota = vi.fn().mockResolvedValue(undefined);
            mockAIProviderService.acquireProviderLease.mockResolvedValueOnce({ release: releaseProvider });
            mockAIProviderService.createChatModel.mockReturnValue({
                stream: vi.fn().mockResolvedValue((async function* () {
                    yield { content: 'partial' };
                    yield { content: 'unconsumed' };
                })()),
            });
            mockPrisma.ragConversation.create.mockResolvedValue({ id: 'conv-1' });
            mockPrisma.ragConversation.findFirst.mockResolvedValue({
                id: 'conv-1',
                companyId: 'company-1',
                userId: 'user-1',
                messages: [],
            });

            const iterator = streamChat('Question?', 'HELP', 'company-1', 'user-1', {
                enableRAG: false,
                quotaReservation: { release: releaseQuota },
            });
            await iterator.next();
            await iterator.return(undefined);

            expect(releaseProvider).toHaveBeenCalledOnce();
            expect(releaseQuota).toHaveBeenCalledOnce();
            expect(mockLogAiCost).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // Conversation Management Tests
    // ==========================================
    describe('getConversations', () => {
        it('should return user conversations', async () => {
            mockPrisma.ragConversation.findMany.mockResolvedValue([
                {
                    id: 'conv-1',
                    chatbotType: 'HELP',
                    messages: [{ role: 'user', content: 'Hi', timestamp: new Date().toISOString() }],
                    updatedAt: new Date(),
                },
                {
                    id: 'conv-2',
                    chatbotType: 'MANUAL',
                    messages: [
                        { role: 'user', content: 'Q1', timestamp: new Date().toISOString() },
                        { role: 'assistant', content: 'A1', timestamp: new Date().toISOString() },
                    ],
                    updatedAt: new Date(),
                },
            ]);

            const conversations = await getConversations('company-1', 'user-1');

            expect(conversations).toHaveLength(2);
            expect(conversations[0]).toHaveProperty('id');
            expect(conversations[0]).toHaveProperty('chatbotType');
            expect(conversations[0]).toHaveProperty('messageCount');
            expect(conversations[0]).toHaveProperty('lastMessageAt');
        });

        it('should filter by chatbot type', async () => {
            mockPrisma.ragConversation.findMany.mockResolvedValue([]);

            await getConversations('company-1', 'user-1', 'HELP', 10);

            expect(mockPrisma.ragConversation.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { userId: 'user-1', chatbotType: 'HELP' },
                    orderBy: { updatedAt: 'desc' },
                    take: 10,
                })
            );
        });
    });

    describe('getConversation', () => {
        it('should return specific conversation', async () => {
            const mockConversation = {
                id: 'conv-1',
                chatbotType: 'MAINTENANCE',
                messages: [
                    { role: 'user', content: 'Question?', timestamp: new Date().toISOString() },
                ],
                facilityId: 'facility-1',
                createdAt: new Date(),
                updatedAt: new Date(),
            };
            mockPrisma.ragConversation.findFirst.mockResolvedValue(mockConversation);

            const result = await getConversation('conv-1', 'company-1', 'user-1');

            expect(result).toBeDefined();
            expect(result?.id).toBe('conv-1');
            expect(result?.chatbotType).toBe('MAINTENANCE');
            expect(result?.messages).toHaveLength(1);
        });

        it('should return null for non-existent conversation', async () => {
            mockPrisma.ragConversation.findFirst.mockResolvedValue(null);

            const result = await getConversation('non-existent', 'company-1', 'user-1');

            expect(result).toBeNull();
        });
    });

    describe('deleteConversation', () => {
        it('should delete conversation', async () => {
            mockPrisma.ragConversation.deleteMany.mockResolvedValue({ count: 1 });

            await deleteConversation('conv-1', 'company-1', 'user-1');

            expect(mockPrisma.ragConversation.deleteMany).toHaveBeenCalledWith({
                where: { id: 'conv-1', userId: 'user-1' },
            });
        });

        it('should throw error on deletion failure', async () => {
            mockPrisma.ragConversation.deleteMany.mockRejectedValue(new Error('DB Error'));

            await expect(deleteConversation('conv-1', 'company-1', 'user-1')).rejects.toThrow(
                ChatServiceError
            );
        });
    });

    describe('clearConversations', () => {
        it('should clear all user conversations', async () => {
            mockPrisma.ragConversation.deleteMany.mockResolvedValue({ count: 5 });

            const deleted = await clearConversations('company-1', 'user-1');

            expect(deleted).toBe(5);
            expect(mockPrisma.ragConversation.deleteMany).toHaveBeenCalledWith({
                where: { userId: 'user-1' },
            });
        });

        it('should clear only specific chatbot type', async () => {
            mockPrisma.ragConversation.deleteMany.mockResolvedValue({ count: 2 });

            const deleted = await clearConversations('company-1', 'user-1', 'HELP');

            expect(deleted).toBe(2);
            expect(mockPrisma.ragConversation.deleteMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', chatbotType: 'HELP' },
            });
        });
    });

    // ==========================================
    // Health Check Tests
    // ==========================================
    describe('checkChatHealth', () => {
        it('should return healthy status', async () => {
            const health = await checkChatHealth();

            expect(health.healthy).toBe(true);
            expect(health.provider).toBe('openai');
            expect(health.chatModel).toBe('gpt-4o-mini');
        });

        it('should return error if provider unhealthy', async () => {
            mockAIProviderService.checkProviderHealth.mockResolvedValue({
                healthy: false,
                provider: 'openai',
                chatModel: 'gpt-4o-mini',
                error: 'Connection failed',
            });

            const health = await checkChatHealth();

            expect(health.healthy).toBe(false);
            expect(health.error).toBe('Connection failed');
        });
    });

    // ==========================================
    // Error Handling Tests
    // ==========================================
    describe('ChatServiceError', () => {
        it('should create error with correct properties', () => {
            const error = new ChatServiceError('Test error', 'ERROR_CODE');
            expect(error.message).toBe('Test error');
            expect(error.code).toBe('ERROR_CODE');
            expect(error.name).toBe('ChatServiceError');
        });

        it('should create error with default code', () => {
            const err = new ChatServiceError('Test error');
            expect(err.message).toBe('Test error');
            expect(err.code).toBe('SERVICE_UNAVAILABLE');
        });
    });
});
