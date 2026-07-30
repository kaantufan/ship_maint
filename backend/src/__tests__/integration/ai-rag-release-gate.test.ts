import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockAssertAiQuotaAvailable,
    mockCreateChatModel,
    mockInvoke,
    mockLogAiCost,
    mockQuotaRelease,
    mockStream,
} = vi.hoisted(() => ({
    mockAssertAiQuotaAvailable: vi.fn(),
    mockCreateChatModel: vi.fn(),
    mockInvoke: vi.fn(),
    mockLogAiCost: vi.fn(),
    mockQuotaRelease: vi.fn(),
    mockStream: vi.fn(),
}));

vi.mock('../../services/ai/aiProviderService', () => ({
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
    isGroundedChatEnabled: vi.fn(() => true),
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
    const emptyFacility = crypto.randomUUID();
    const nullLexicalEmbeddingId = crypto.randomUUID();
    const mismatchDocumentId = crypto.randomUUID();
    const mismatchEmbeddingId = crypto.randomUUID();
    const nullLexicalToken = `nulllexical${suffix.replace(/-/g, '')}`;
    const mismatchToken = `facilitymismatch${suffix.replace(/-/g, '')}`;
    const mismatchTitle = `FOREIGN FACILITY TITLE ${suffix}`;
    const mismatchFileName = `foreign-facility-${suffix}.pdf`;
    const mismatchSourceKey = `doc:${mismatchDocumentId}`;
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
        const { PrismaClient } = await import('@prisma/client');
        ownerClient = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        await ownerClient.$executeRawUnsafe(
            'INSERT INTO "companies" ("id","name","subdomain","updatedAt") VALUES ($1,$2,$3,CURRENT_TIMESTAMP),($4,$5,$6,CURRENT_TIMESTAMP)',
            companyA, 'Task 2D tenant A', `task-2d-a-${suffix}`,
            companyB, 'Task 2D tenant B', `task-2d-b-${suffix}`,
        );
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
        await ownerClient.$executeRawUnsafe(
            `INSERT INTO "documents"
                ("id","title","fileName","filePath","fileType","fileSize","facilityId","companyId")
             VALUES ($1,$2,$3,$4,'application/pdf',1,$5,$6)`,
            mismatchDocumentId,
            mismatchTitle,
            mismatchFileName,
            `task-2d/${mismatchFileName}`,
            sectorFixtures.MARITIME.sibling,
            companyA,
        );
        await ownerClient.$executeRawUnsafe(
            `INSERT INTO document_embeddings
                (id, content, embedding, metadata, "documentId", "sourceKey", "chunkIndex", "companyId", "facilityId", "createdAt")
             VALUES
                ($1,$2,NULL,'{}'::jsonb,NULL,$3,0,$4,$5,CURRENT_TIMESTAMP),
                ($6,$7,$8::vector,'{}'::jsonb,$9,$10,0,$4,$5,CURRENT_TIMESTAMP)`,
            nullLexicalEmbeddingId,
            `NULL LEXICAL HIT ${nullLexicalToken}`,
            `manual:legacy:null-lexical-${suffix}`,
            companyA,
            sectorFixtures.MARITIME.target,
            mismatchEmbeddingId,
            `FACILITY MISMATCH ${mismatchToken}`,
            vectorLiteral(vectorAt(3)),
            mismatchDocumentId,
            mismatchSourceKey,
        );
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mockQuotaRelease.mockResolvedValue(undefined);
        mockAssertAiQuotaAvailable.mockResolvedValue({
            release: mockQuotaRelease,
            retainUntilExpiry: vi.fn(),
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
            'DELETE FROM "documents" WHERE "companyId" IN ($1,$2)', companyA, companyB,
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

    it('never admits a NULL-embedding lexical hit into hybrid retrieval', async () => {
        const results = await searchVectors(nullLexicalToken, companyA, {
            facilityId: sectorFixtures.MARITIME.target,
            queryEmbedding: vectorAt(4),
            topK: 5,
        });

        expect(results.map(result => result.id)).not.toContain(nullLexicalEmbeddingId);
        expect(JSON.stringify(results)).not.toContain(nullLexicalToken);
    });

    it('never falls back to metadata from a document in another facility', async () => {
        const results = await searchVectors(mismatchToken, companyA, {
            facilityId: sectorFixtures.MARITIME.target,
            queryEmbedding: vectorAt(3),
            topK: 5,
        });

        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
            id: mismatchEmbeddingId,
            metadata: { sourceDocument: mismatchSourceKey },
        });
        expect(JSON.stringify(results)).not.toContain(mismatchTitle);
        expect(JSON.stringify(results)).not.toContain(mismatchFileName);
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
                retainUntilExpiry: vi.fn(),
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
            expect(mockQuotaRelease).toHaveBeenCalledOnce();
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
                retainUntilExpiry: vi.fn(),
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
            expect(mockQuotaRelease).toHaveBeenCalledOnce();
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
        mockInvoke.mockResolvedValue({ content: 'help response' });
        const result = await chat('How do I use Neryth?', 'HELP', companyA, userA, { enableRAG: false });
        expect(result.code).toBeUndefined();
        expect(result.content).toBe('help response');
        expect(mockCreateChatModel).toHaveBeenCalledOnce();
        expect(mockInvoke).toHaveBeenCalledOnce();
        expect(mockQuotaRelease).toHaveBeenCalledOnce();
    });
});
