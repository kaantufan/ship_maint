import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockAssertAiQuotaAvailable,
    mockCreateChatModel,
    mockInvoke,
    mockLogAiCost,
    mockQuotaRelease,
    mockQuotaRetainUntilExpiry,
    mockStream,
} = vi.hoisted(() => ({
    mockAssertAiQuotaAvailable: vi.fn(),
    mockCreateChatModel: vi.fn(),
    mockInvoke: vi.fn(),
    mockLogAiCost: vi.fn(),
    mockQuotaRelease: vi.fn(),
    mockQuotaRetainUntilExpiry: vi.fn(),
    mockStream: vi.fn(),
}));

vi.mock('../../services/ai/aiProviderService', async (importOriginal) => ({
    AI_PROVIDER_RUNTIME_LIMITS: (await importOriginal<typeof import('../../services/ai/aiProviderService')>())
        .AI_PROVIDER_RUNTIME_LIMITS,
    AIProviderError: class AIProviderError extends Error {
        constructor(message: string, public provider: string, public code: string) {
            super(message);
        }
    },
    checkProviderHealth: vi.fn(),
    createChatModel: mockCreateChatModel,
    getSystemPrompt: vi.fn(() => 'Scoped RAG system prompt'),
    withRateLimit: vi.fn(async (run: () => Promise<unknown>) => run()),
    withRateLimitAsyncIterable: vi.fn(async function* (
        create: () => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>,
    ) {
        for await (const chunk of await create()) yield chunk;
    }),
}));

vi.mock('../../services/ai/quotaService', () => ({
    assertAiQuotaAvailable: mockAssertAiQuotaAvailable,
}));

vi.mock('../../services/ai/costTracker', () => ({
    estimateCost: vi.fn(() => 0),
    logAiCost: mockLogAiCost,
}));

vi.mock('../../config/aiConfig', () => ({
    ChatbotType: { HELP: 'HELP', MANUAL: 'MANUAL', MAINTENANCE: 'MAINTENANCE' },
    getAIConfig: vi.fn(() => ({
        provider: 'openai',
        ollama: { baseUrl: 'http://127.0.0.1:11434' },
    })),
    getModelInfo: vi.fn(() => ({
        provider: 'openai',
        chatModel: 'gpt-4o-mini',
        embeddingModel: 'text-embedding-3-small',
        dimensions: 1536,
    })),
}));

import aiRouter from '../../routes/ai';
import { chat, streamChat } from '../../services/ai/chatService';
import { searchVectors } from '../../services/ai/ragPipeline';

const integrationUrl = process.env.NERYTH_TASK2D_AI_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

const DIMENSIONS = 1536;
const INSUFFICIENT_EVIDENCE = 'INSUFFICIENT_EVIDENCE';

function vectorAt(index: number): number[] {
    const vector = Array<number>(DIMENSIONS).fill(0);
    vector[index] = 1;
    return vector;
}

function vectorLiteral(vector: readonly number[]): string {
    return `[${vector.join(',')}]`;
}

function routeHandler(path: '/chat' | '/chat/stream') {
    const layer = (aiRouter as any).stack.find(
        (entry: any) => entry.route?.path === path && entry.route.methods.post,
    );
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function request(body: Record<string, unknown>, companyId: string, userId: string) {
    return {
        body,
        ip: '127.0.0.1',
        user: {
            id: userId,
            companyId,
            role: 'VIEWER',
            name: 'Task 2D release user',
            email: 'task-2d-release@example.test',
        },
    } as any;
}

function response() {
    const res: any = new EventEmitter();
    res.body = undefined;
    res.headersSent = false;
    res.statusCode = 200;
    res.writableEnded = false;
    res.end = vi.fn(() => { res.writableEnded = true; });
    res.flushHeaders = vi.fn(() => { res.headersSent = true; });
    res.json = vi.fn((body: unknown) => { res.body = body; return res; });
    res.setHeader = vi.fn();
    res.status = vi.fn((statusCode: number) => { res.statusCode = statusCode; return res; });
    res.write = vi.fn(() => true);
    return res;
}

integrationDescribe('AI/RAG real pgvector release gate (opt-in)', () => {
    let ownerClient: any;
    const suffix = crypto.randomUUID();
    const companyA = crypto.randomUUID();
    const companyB = crypto.randomUUID();
    const userA = crypto.randomUUID();
    const subscriptionA = crypto.randomUUID();
    const emptyFacility = crypto.randomUUID();
    const sectorFixtures = {
        MARITIME: {
            vector: vectorAt(0),
            target: crypto.randomUUID(),
            sibling: crypto.randomUUID(),
            crossTenant: crypto.randomUUID(),
        },
        MANUFACTURING: {
            vector: vectorAt(1),
            target: crypto.randomUUID(),
            sibling: crypto.randomUUID(),
            crossTenant: crypto.randomUUID(),
        },
        DEFAULT: {
            vector: vectorAt(2),
            target: crypto.randomUUID(),
            sibling: crypto.randomUUID(),
            crossTenant: crypto.randomUUID(),
        },
    } as const;

    async function assertOnlyTarget(sector: keyof typeof sectorFixtures) {
        const fixture = sectorFixtures[sector];
        const results = await searchVectors(`deterministic ${sector} query`, companyA, {
            facilityId: fixture.target,
            queryEmbedding: fixture.vector,
            similarityThreshold: 0.8,
            topK: 5,
        });
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
            content: `TARGET:${sector}:${suffix}`,
            similarity: 1,
        });
        const disclosed = JSON.stringify(results);
        expect(disclosed).not.toContain(`SIBLING:${sector}:${suffix}`);
        expect(disclosed).not.toContain(`CROSS_TENANT:${sector}:${suffix}`);
    }

    beforeAll(async () => {
        const { PrismaClient, SubscriptionSource, SubscriptionStatus } = await import('@prisma/client');
        ownerClient = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        await ownerClient.$executeRawUnsafe(
            'INSERT INTO "companies" ("id","name","subdomain","updatedAt") VALUES ($1,$2,$3,CURRENT_TIMESTAMP),($4,$5,$6,CURRENT_TIMESTAMP)',
            companyA, 'Task 2D tenant A', `task-2d-a-${suffix}`,
            companyB, 'Task 2D tenant B', `task-2d-b-${suffix}`,
        );
        await ownerClient.subscription.create({
            data: {
                id: subscriptionA,
                companyId: companyA,
                planCode: 'basic',
                status: SubscriptionStatus.ACTIVE,
                source: SubscriptionSource.ADMIN,
                trialStartedAt: null,
                trialEndsAt: null,
                readOnlyEndsAt: null,
                currentPeriodEnd: null,
            },
        });
        await ownerClient.$executeRawUnsafe(
            `INSERT INTO "facilities" ("id","name","sector","companyId","updatedAt")
             VALUES ($1,$2,'DEFAULT',$3,CURRENT_TIMESTAMP)`,
            emptyFacility, `Task 2D empty ${suffix}`, companyA,
        );
        for (const [sector, fixture] of Object.entries(sectorFixtures)) {
            await ownerClient.$executeRawUnsafe(
                `INSERT INTO "facilities" ("id","name","sector","companyId","updatedAt")
                 VALUES ($1,$2,$3::"Sector",$4,CURRENT_TIMESTAMP),
                        ($5,$6,$3::"Sector",$4,CURRENT_TIMESTAMP),
                        ($7,$8,$3::"Sector",$9,CURRENT_TIMESTAMP)`,
                fixture.target, `Task 2D ${sector} target ${suffix}`, sector, companyA,
                fixture.sibling, `Task 2D ${sector} sibling ${suffix}`,
                fixture.crossTenant, `Task 2D ${sector} cross ${suffix}`, companyB,
            );
            for (const [facilityId, rowCompanyId, content, sourceSuffix] of [
                [fixture.target, companyA, `TARGET:${sector}:${suffix}`, 'target'],
                [fixture.sibling, companyA, `SIBLING:${sector}:${suffix}`, 'sibling'],
                [fixture.crossTenant, companyB, `CROSS_TENANT:${sector}:${suffix}`, 'cross'],
            ] as const) {
                await ownerClient.$executeRawUnsafe(
                    `INSERT INTO document_embeddings
                        (id, content, embedding, metadata, "documentId", "sourceKey", "chunkIndex", "companyId", "facilityId", "createdAt")
                     VALUES ($1,$2,$3::vector,$4::jsonb,NULL,$5,0,$6,$7,CURRENT_TIMESTAMP)`,
                    crypto.randomUUID(), content, vectorLiteral(fixture.vector),
                    JSON.stringify({ sourceDocument: `${sector}-${sourceSuffix}.txt` }),
                    `manual:legacy:task2d-${sector.toLowerCase()}-${sourceSuffix}-${suffix}`,
                    rowCompanyId, facilityId,
                );
            }
        }
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mockQuotaRelease.mockResolvedValue(undefined);
        mockLogAiCost.mockResolvedValue(undefined);
        mockAssertAiQuotaAvailable.mockResolvedValue({
            release: mockQuotaRelease,
            retainUntilExpiry: mockQuotaRetainUntilExpiry,
        });
        mockCreateChatModel.mockReturnValue({ invoke: mockInvoke, stream: mockStream });
    });

    afterAll(async () => {
        if (!ownerClient) return;
        await ownerClient.$executeRawUnsafe(
            'DELETE FROM "rag_conversations" WHERE "companyId" IN ($1,$2)', companyA, companyB,
        );
        await ownerClient.$executeRawUnsafe(
            'DELETE FROM document_embeddings WHERE "companyId" IN ($1,$2)', companyA, companyB,
        );
        await ownerClient.$executeRawUnsafe(
            'DELETE FROM "facilities" WHERE "companyId" IN ($1,$2)', companyA, companyB,
        );
        await ownerClient.$executeRawUnsafe(
            'DELETE FROM "companies" WHERE "id" IN ($1,$2)', companyA, companyB,
        );
        await ownerClient.$disconnect();
    });

    it('returns only the Maritime target facility source', async () => {
        await assertOnlyTarget('MARITIME');
    });

    it('returns only the Manufacturing target facility source', async () => {
        await assertOnlyTarget('MANUFACTURING');
    });

    it('returns only the Default target facility source', async () => {
        await assertOnlyTarget('DEFAULT');
    });

    it('returns no sources for an empty facility and below-threshold relevance', async () => {
        await expect(searchVectors('empty facility', companyA, {
            facilityId: emptyFacility,
            queryEmbedding: vectorAt(0),
        })).resolves.toEqual([]);
        await expect(searchVectors('orthogonal query', companyA, {
            facilityId: sectorFixtures.MARITIME.target,
            queryEmbedding: vectorAt(100),
            similarityThreshold: 0.5,
        })).resolves.toEqual([]);
    });

    it('abstains before provider invocation for non-streaming no-source and below-threshold retrieval', async () => {
        for (const [facilityId, queryEmbedding] of [
            [emptyFacility, vectorAt(0)],
            [sectorFixtures.MARITIME.target, vectorAt(100)],
        ] as const) {
            vi.clearAllMocks();
            mockQuotaRelease.mockResolvedValue(undefined);
            mockAssertAiQuotaAvailable.mockResolvedValue({
                release: mockQuotaRelease,
                retainUntilExpiry: mockQuotaRetainUntilExpiry,
            });
            const consumedBefore = await ownerClient.subscriptionEvent.count({
                where: { companyId: companyA, subscriptionId: subscriptionA, type: 'AI_ASSIST_CONSUMED' },
            });
            const result = await chat('release evidence query', 'MANUAL', companyA, userA, {
                facilityId,
                retrievalQueryEmbedding: queryEmbedding,
            });
            expect(result).toMatchObject({
                code: INSUFFICIENT_EVIDENCE,
                sources: [],
                confidence: 0,
                tokensUsed: { prompt: 0, completion: 0, total: 0 },
            });
            expect(mockCreateChatModel).not.toHaveBeenCalled();
            expect(mockInvoke).not.toHaveBeenCalled();
            expect(mockStream).not.toHaveBeenCalled();
            expect(mockLogAiCost).not.toHaveBeenCalled();
            expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
            expect(mockQuotaRelease).not.toHaveBeenCalled();
            expect(mockQuotaRetainUntilExpiry).not.toHaveBeenCalled();
            expect(await ownerClient.subscriptionEvent.count({
                where: { companyId: companyA, subscriptionId: subscriptionA, type: 'AI_ASSIST_CONSUMED' },
            })).toBe(consumedBefore);
        }
    });

    it('abstains before provider streaming for streaming no-source and below-threshold retrieval', async () => {
        for (const [facilityId, queryEmbedding] of [
            [emptyFacility, vectorAt(0)],
            [sectorFixtures.MARITIME.target, vectorAt(100)],
        ] as const) {
            vi.clearAllMocks();
            mockQuotaRelease.mockResolvedValue(undefined);
            mockAssertAiQuotaAvailable.mockResolvedValue({
                release: mockQuotaRelease,
                retainUntilExpiry: mockQuotaRetainUntilExpiry,
            });
            const consumedBefore = await ownerClient.subscriptionEvent.count({
                where: { companyId: companyA, subscriptionId: subscriptionA, type: 'AI_ASSIST_CONSUMED' },
            });
            const chunks = [];
            for await (const chunk of streamChat('release evidence query', 'MAINTENANCE', companyA, userA, {
                facilityId,
                retrievalQueryEmbedding: queryEmbedding,
            })) chunks.push(chunk);
            expect(chunks).toEqual([expect.objectContaining({
                code: INSUFFICIENT_EVIDENCE,
                done: true,
                sources: [],
                tokensUsed: { prompt: 0, completion: 0, total: 0 },
            })]);
            expect(mockCreateChatModel).not.toHaveBeenCalled();
            expect(mockInvoke).not.toHaveBeenCalled();
            expect(mockStream).not.toHaveBeenCalled();
            expect(mockLogAiCost).not.toHaveBeenCalled();
            expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
            expect(mockQuotaRelease).not.toHaveBeenCalled();
            expect(mockQuotaRetainUntilExpiry).not.toHaveBeenCalled();
            expect(await ownerClient.subscriptionEvent.count({
                where: { companyId: companyA, subscriptionId: subscriptionA, type: 'AI_ASSIST_CONSUMED' },
            })).toBe(consumedBefore);
        }
    });

    it('keeps facility-less MANUAL and MAINTENANCE requests at 400', async () => {
        for (const path of ['/chat', '/chat/stream'] as const) {
            for (const chatbotType of ['MANUAL', 'MAINTENANCE'] as const) {
                const res = response();
                await routeHandler(path)(
                    request({ message: 'release evidence query', chatbotType }, companyA, userA),
                    res,
                );
                expect(res.statusCode).toBe(400);
                expect(res.body).toEqual({
                    error: {
                        code: 'NO_FACILITY_CONTEXT',
                        message: 'facilityId is required for facility-scoped RAG chat',
                    },
                });
            }
        }
    });

    it('keeps unauthorized MANUAL and MAINTENANCE facilities at 403', async () => {
        for (const path of ['/chat', '/chat/stream'] as const) {
            for (const chatbotType of ['MANUAL', 'MAINTENANCE'] as const) {
                const res = response();
                await routeHandler(path)(
                    request({
                        message: 'release evidence query',
                        chatbotType,
                        facilityId: sectorFixtures.MARITIME.sibling,
                    }, companyA, userA),
                    res,
                );
                expect(res.statusCode).toBe(403);
                expect(res.body).toEqual({
                    error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' },
                });
            }
        }
    });

    it('leaves HELP non-RAG chat behavior unchanged', async () => {
        const provider = await import('../../services/ai/aiProviderService');
        const actualProvider = await vi.importActual<typeof provider>('../../services/ai/aiProviderService');
        expect(provider.AI_PROVIDER_RUNTIME_LIMITS).toBe(actualProvider.AI_PROVIDER_RUNTIME_LIMITS);
        expect(Object.isFrozen(provider.AI_PROVIDER_RUNTIME_LIMITS)).toBe(true);
        expect(await ownerClient.subscription.findFirst({
            where: { id: subscriptionA, companyId: companyA },
            select: { planCode: true, status: true, source: true },
        })).toEqual({ planCode: 'basic', status: 'ACTIVE', source: 'ADMIN' });
        const consumedBefore = await ownerClient.subscriptionEvent.count({
            where: { companyId: companyA, subscriptionId: subscriptionA, type: 'AI_ASSIST_CONSUMED' },
        });
        const foreignConsumedBefore = await ownerClient.subscriptionEvent.count({
            where: { companyId: companyB, type: 'AI_ASSIST_CONSUMED' },
        });
        mockInvoke.mockResolvedValue({ content: 'help response' });
        const result = await chat('How do I use Neryth?', 'HELP', companyA, userA, { enableRAG: false });
        expect(result.code).toBeUndefined();
        expect(result.content).toBe('help response');
        expect(mockCreateChatModel).toHaveBeenCalledOnce();
        expect(mockInvoke).toHaveBeenCalledOnce();
        expect(mockAssertAiQuotaAvailable).toHaveBeenCalledOnce();
        expect(mockAssertAiQuotaAvailable).toHaveBeenCalledWith(
            companyA, userA, expect.any(Number), expect.any(Number),
        );
        expect(mockAssertAiQuotaAvailable.mock.calls[0][2]).toBeGreaterThan(0);
        expect(mockAssertAiQuotaAvailable.mock.calls[0][3]).toBeGreaterThanOrEqual(0);
        expect(mockLogAiCost).toHaveBeenCalledOnce();
        expect(mockLogAiCost).toHaveBeenCalledWith(expect.objectContaining({
            companyId: companyA, userId: userA, chatbotType: 'HELP', success: true,
        }), { strict: true });
        expect(mockQuotaRelease).toHaveBeenCalledOnce();
        expect(mockQuotaRetainUntilExpiry).not.toHaveBeenCalled();
        const [costRecord] = mockLogAiCost.mock.calls[0];
        expect(costRecord.outputTokens).toBe(
            provider.AI_PROVIDER_RUNTIME_LIMITS.maxOutputTokens * provider.AI_PROVIDER_RUNTIME_LIMITS.maxAttempts,
        );
        expect(mockAssertAiQuotaAvailable.mock.calls[0][2]).toBe(costRecord.inputTokens + costRecord.outputTokens);
        expect(mockAssertAiQuotaAvailable.mock.invocationCallOrder[0])
            .toBeLessThan(mockInvoke.mock.invocationCallOrder[0]);
        expect(mockInvoke.mock.invocationCallOrder[0])
            .toBeLessThan(mockLogAiCost.mock.invocationCallOrder[0]);
        expect(mockLogAiCost.mock.invocationCallOrder[0])
            .toBeLessThan(mockQuotaRelease.mock.invocationCallOrder[0]);
        expect(await ownerClient.subscriptionEvent.count({
            where: { companyId: companyA, subscriptionId: subscriptionA, type: 'AI_ASSIST_CONSUMED' },
        })).toBe(consumedBefore + 1);
        expect(await ownerClient.subscriptionEvent.findMany({
            where: { companyId: companyA, subscriptionId: subscriptionA, type: 'AI_ASSIST_CONSUMED' },
            select: { companyId: true, subscriptionId: true, actorId: true, actorType: true, reasonCode: true, metadata: true },
        })).toEqual([expect.objectContaining({
            companyId: companyA, subscriptionId: subscriptionA, actorId: userA,
            actorType: 'USER', reasonCode: 'AI_ASSIST_CONSUMED', metadata: { planCode: 'basic' },
        })]);
        expect(await ownerClient.subscriptionEvent.count({
            where: { companyId: companyB, type: 'AI_ASSIST_CONSUMED' },
        })).toBe(foreignConsumedBefore);
    });
});
