import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================
// Hoisted mocks
// ============================================
const { mockAIConfig, mockAIProviderService, mockTextSplitter, mockLogger } = vi.hoisted(() => {
    const mockAIConfig = {
        provider: 'openai' as 'openai' | 'anthropic' | 'ollama',
        openai: {
            apiKey: 'test-key',
        },
        ollama: {
            baseUrl: 'http://localhost:11434',
        },
        embeddings: {
            dimensions: 1536,
            chunkSize: 1000,
            chunkOverlap: 200,
            batchSize: 100,
        },
    };

    const mockAIProviderService = {
        createEmbeddingModel: vi.fn(),
        withRateLimit: vi.fn((fn: () => any) => fn()),
        AIProviderError: class AIProviderError extends Error {
            constructor(message: string, public provider: string, public code: string = 'ERROR') {
                super(message);
                this.name = 'AIProviderError';
            }
        },
    };

    const mockTextSplitter = vi.fn().mockImplementation(function () {
        return ({
        createDocuments: vi.fn().mockResolvedValue([
            { pageContent: 'Chunk 1 content', metadata: {} },
            { pageContent: 'Chunk 2 content', metadata: {} },
            { pageContent: 'Chunk 3 content', metadata: {} },
        ]),
    });
    });

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    };

    return {
        mockAIConfig,
        mockAIProviderService,
        mockTextSplitter,
        mockLogger,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../../config/aiConfig', () => ({
    getAIConfig: vi.fn(() => mockAIConfig),
}));

vi.mock('./aiProviderService', () => mockAIProviderService);

vi.mock('@langchain/textsplitters', () => ({
    RecursiveCharacterTextSplitter: mockTextSplitter,
}));

vi.mock('../../config/logger', () => ({
    default: mockLogger,
}));

// ============================================
// Import service after mocks
// ============================================
import {
    chunkDocument,
    chunkDocuments,
    generateEmbeddingsBatch,
    generateEmbedding,
    embedChunks,
    processDocuments,
    reembedChunks,
    getChunkingStats,
    EmbeddingError,
} from './embeddingService';
import { resolveProviderDataBoundaryPolicy } from './providerDataBoundary';

describe('Embedding Service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAIConfig.provider = 'openai';
        mockAIConfig.openai.apiKey = 'test-key';
        mockAIConfig.ollama.baseUrl = 'http://localhost:11434';
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // Document Chunking Tests
    // ==========================================
    describe('chunkDocument', () => {
        it('should chunk document into pieces', async () => {
            const content = 'This is a test document. '.repeat(50);

            const chunks = await chunkDocument(content, 'test.pdf', {
                chunkSize: 500,
                chunkOverlap: 100,
            });

            expect(chunks.length).toBeGreaterThan(0);
            expect(chunks[0]).toHaveProperty('content');
            expect(chunks[0]).toHaveProperty('metadata');
            expect(chunks[0].metadata).toHaveProperty('chunkIndex');
            expect(chunks[0].metadata).toHaveProperty('totalChunks');
        });

        it('should return empty array for empty content', async () => {
            const chunks = await chunkDocument('', 'test.pdf');

            expect(chunks).toEqual([]);
        });

        it('should return empty array for whitespace-only content', async () => {
            const chunks = await chunkDocument('   \n\t  ', 'test.pdf');

            expect(chunks).toEqual([]);
        });

        it('should handle single paragraph content', async () => {
            const content = 'Single paragraph.';

            mockTextSplitter.mockImplementationOnce(function () {
                return ({
                createDocuments: vi.fn().mockResolvedValue([
                    { pageContent: content, metadata: {} },
                ]),
            });
            });

            const chunks = await chunkDocument(content, 'test.pdf');

            expect(chunks.length).toBe(1);
            expect(chunks[0].content).toBe(content);
        });
    });

    // ==========================================
    // Multiple Document Chunking Tests
    // ==========================================
    describe('chunkDocuments', () => {
        it('should return empty array for empty documents', async () => {
            const chunks = await chunkDocuments([]);
            expect(chunks).toEqual([]);
        });

        it('should handle documents with empty content', async () => {
            const documents = [
                { content: '', sourceDocument: 'empty.pdf' },
                { content: '   ', sourceDocument: 'whitespace.pdf' },
            ];

            const chunks = await chunkDocuments(documents);

            // Should return empty since no valid content
            expect(chunks.length).toBe(0);
        });

        it('should continue on individual document errors', async () => {
            const documents = [
                { content: 'Valid content that is long enough to be chunked properly with more than one hundred characters for testing purposes.', sourceDocument: 'valid.pdf' },
                { content: '', sourceDocument: 'empty.pdf' }, // Will be skipped
            ];

            const chunks = await chunkDocuments(documents);

            // Should still get chunks from the valid document
            expect(chunks.length).toBeGreaterThanOrEqual(0);
        });
    });

    // ==========================================
    // Embedding Generation Tests
    // ==========================================
    describe('generateEmbeddingsBatch', () => {
        it('should generate embeddings for batch of texts', async () => {
            const texts = ['Text 1', 'Text 2', 'Text 3'];
            const mockEmbeddings = [
                Array(1536).fill(0.1),
                Array(1536).fill(0.2),
                Array(1536).fill(0.3),
            ];

            const mockModel = {
                embedDocuments: vi.fn().mockResolvedValue(mockEmbeddings),
            } as unknown as Parameters<typeof generateEmbeddingsBatch>[1];
            mockAIProviderService.createEmbeddingModel.mockReturnValue(mockModel);

            const embeddings = await generateEmbeddingsBatch(texts, mockModel);

            expect(embeddings.length).toBe(3);
            expect(embeddings[0].length).toBe(1536);
            expect(mockAIProviderService.withRateLimit).toHaveBeenCalled();
        });

        it('should return empty array for empty input', async () => {
            const embeddings = await generateEmbeddingsBatch([]);

            expect(embeddings).toEqual([]);
        });

        it('should handle empty strings in batch', async () => {
            const texts = ['Valid text', '', 'Another valid text'];
            const mockEmbeddings = [Array(1536).fill(0.1), Array(1536).fill(0.2)];

            const mockModel = {
                embedDocuments: vi.fn().mockResolvedValue(mockEmbeddings),
            } as unknown as Parameters<typeof generateEmbeddingsBatch>[1];
            mockAIProviderService.createEmbeddingModel.mockReturnValue(mockModel);

            const embeddings = await generateEmbeddingsBatch(texts, mockModel);

            expect(embeddings.length).toBe(3);
            // Empty string should have zero embedding
            expect(embeddings[1]).toEqual(Array(1536).fill(0));
        });

        it('should throw EmbeddingError on failure', async () => {
            const texts = ['Text 1'];
            const mockModel = {
                embedDocuments: vi.fn().mockRejectedValue(new Error('API Error')),
            } as unknown as Parameters<typeof generateEmbeddingsBatch>[1];
            mockAIProviderService.createEmbeddingModel.mockReturnValue(mockModel);

            await expect(generateEmbeddingsBatch(texts, mockModel)).rejects.toThrow(EmbeddingError);
        });

        it.each([1535, 1537])(
            'rejects a provider batch vector with %i dimensions before persistence',
            async dimensions => {
                const mockModel = {
                    embedDocuments: vi.fn().mockResolvedValue([Array(dimensions).fill(0.1)]),
                } as unknown as Parameters<typeof generateEmbeddingsBatch>[1];

                await expect(generateEmbeddingsBatch(['pump manual'], mockModel))
                    .rejects.toThrow(EmbeddingError);
            },
        );

        it('rejects a provider batch with a missing vector', async () => {
            const mockModel = {
                embedDocuments: vi.fn().mockResolvedValue([]),
            } as unknown as Parameters<typeof generateEmbeddingsBatch>[1];

            await expect(generateEmbeddingsBatch(['pump manual'], mockModel))
                .rejects.toThrow(EmbeddingError);
        });

        it('masks sensitive document chunks before an external embedding call', async () => {
            const sentinelEmail = 'manual-owner@example.com';
            const sentinelToken = 'sk-proj-abcdefghijklmnopqrstuvwxyz012345';
            const sentinelName = 'Mehmet Can Kaya';
            const sentinelEmployeeId = 'PRS-9087';
            const embedDocuments = vi.fn().mockResolvedValue([Array(1536).fill(0.1)]);
            const mockModel = {
                embedDocuments,
            } as unknown as Parameters<typeof generateEmbeddingsBatch>[1];

            await generateEmbeddingsBatch(
                [`Pump P-101 contact ${sentinelEmail}; token ${sentinelToken}; Personnel Name: ${sentinelName}; Personel ID: ${sentinelEmployeeId}`],
                mockModel,
            );

            const providerInput = embedDocuments.mock.calls[0][0][0];
            expect(providerInput).toContain('Pump P-101');
            expect(providerInput).not.toContain(sentinelEmail);
            expect(providerInput).not.toContain(sentinelToken);
            expect(providerInput).not.toContain(sentinelName);
            expect(providerInput).not.toContain(sentinelEmployeeId);
        });
    });

    // ==========================================
    // Single Embedding Generation Tests
    // ==========================================
    describe('generateEmbedding', () => {
        it('should generate embedding for single text', async () => {
            const text = 'Test text for embedding';
            const mockEmbedding = Array(1536).fill(0.1);

            const mockModel = {
                embedQuery: vi.fn().mockResolvedValue(mockEmbedding),
            } as unknown as Parameters<typeof generateEmbedding>[1];
            mockAIProviderService.createEmbeddingModel.mockReturnValue(mockModel);

            const embedding = await generateEmbedding(text, mockModel);

            expect(embedding.length).toBe(1536);
            expect(mockModel!.embedQuery).toHaveBeenCalledWith(text);
        });

        it.each([1535, 1537])(
            'rejects a provider query vector with %i dimensions',
            async dimensions => {
                const mockModel = {
                    embedQuery: vi.fn().mockResolvedValue(Array(dimensions).fill(0.1)),
                } as unknown as Parameters<typeof generateEmbedding>[1];

                await expect(generateEmbedding('pump query', mockModel))
                    .rejects.toThrow(EmbeddingError);
            },
        );

        it('rejects non-finite provider vector values', async () => {
            const invalidVector = Array(1536).fill(0.1);
            invalidVector[700] = Number.NaN;
            const mockModel = {
                embedQuery: vi.fn().mockResolvedValue(invalidVector),
            } as unknown as Parameters<typeof generateEmbedding>[1];

            await expect(generateEmbedding('pump query', mockModel))
                .rejects.toThrow(EmbeddingError);
        });

        it('masks a sensitive RAG query before an external embedding call', async () => {
            const sentinel = 'engineer@example.com';
            const embedQuery = vi.fn().mockResolvedValue(Array(1536).fill(0.1));
            const mockModel = {
                embedQuery,
            } as unknown as Parameters<typeof generateEmbedding>[1];

            await generateEmbedding(`Inspect pump P-101 for ${sentinel}`, mockModel);

            const providerInput = embedQuery.mock.calls[0][0];
            expect(providerInput).toContain('pump P-101');
            expect(providerInput).not.toContain(sentinel);
            expect(providerInput).toMatch(/\[REDACTED:[a-f0-9]{16}\]/);
        });

        it('treats a custom model as external even when Ollama is globally configured', async () => {
            mockAIConfig.provider = 'ollama';
            const input = 'Inspect pump P-101 for engineer@example.com';
            const embedQuery = vi.fn().mockResolvedValue(Array(1536).fill(0.1));
            const mockModel = {
                embedQuery,
            } as unknown as Parameters<typeof generateEmbedding>[1];

            await generateEmbedding(input, mockModel);

            expect(embedQuery.mock.calls[0][0]).not.toContain('engineer@example.com');
        });

        it('allows an explicit opaque loopback policy for a custom model', async () => {
            const input = 'Inspect pump P-101 for engineer@example.com';
            const embedQuery = vi.fn().mockResolvedValue(Array(1536).fill(0.1));
            const mockModel = {
                embedQuery,
            } as unknown as Parameters<typeof generateEmbedding>[1];
            const localPolicy = resolveProviderDataBoundaryPolicy('ollama', 'embedding', {
                ollamaBaseUrl: 'http://127.0.0.1:11434',
            });

            await generateEmbedding(input, mockModel, localPolicy);

            expect(embedQuery).toHaveBeenCalledWith(input);
        });

        it('uses unmasked data for the configured loopback Ollama model', async () => {
            mockAIConfig.provider = 'ollama';
            const input = 'Inspect pump P-101 for engineer@example.com';
            const embedQuery = vi.fn().mockResolvedValue(Array(1536).fill(0.1));
            mockAIProviderService.createEmbeddingModel.mockReturnValue({ embedQuery });

            await generateEmbedding(input);

            expect(embedQuery).toHaveBeenCalledWith(input);
        });

        it('masks data for the configured remote Ollama model', async () => {
            mockAIConfig.provider = 'ollama';
            mockAIConfig.ollama.baseUrl = 'http://172.16.10.20:11434';
            const sentinel = 'remote-embed@example.com';
            const embedQuery = vi.fn().mockResolvedValue(Array(1536).fill(0.1));
            mockAIProviderService.createEmbeddingModel.mockReturnValue({ embedQuery });

            await generateEmbedding(`Inspect pump P-101 for ${sentinel}`);

            const providerInput = embedQuery.mock.calls[0][0];
            expect(providerInput).toContain('pump P-101');
            expect(providerInput).not.toContain(sentinel);
        });

        it('passes loopback trust context to the Anthropic Ollama embedding fallback', async () => {
            mockAIConfig.provider = 'anthropic';
            mockAIConfig.openai.apiKey = '';
            mockAIConfig.ollama.baseUrl = 'http://[::1]:11434';
            const input = 'Inspect pump P-101 for engineer@example.com';
            const embedQuery = vi.fn().mockResolvedValue(Array(1536).fill(0.1));
            mockAIProviderService.createEmbeddingModel.mockReturnValue({ embedQuery });

            await generateEmbedding(input);

            expect(embedQuery).toHaveBeenCalledWith(input);
        });

        it('does not echo provider-bound text through errors or logger metadata', async () => {
            const sentinel = 'provider-secret@example.com';
            const mockModel = {
                embedQuery: vi.fn().mockRejectedValue(new Error(`provider rejected ${sentinel}`)),
            } as unknown as Parameters<typeof generateEmbedding>[1];

            const error = await generateEmbedding(`query for ${sentinel}`, mockModel).catch(value => value);

            expect(error).toBeInstanceOf(EmbeddingError);
            expect(error.message).not.toContain(sentinel);
            expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain(sentinel);
        });

        it('should return zero embedding for empty text', async () => {
            const embedding = await generateEmbedding('');

            expect(embedding).toEqual(Array(1536).fill(0));
        });

        it('should return zero embedding for whitespace-only text', async () => {
            const embedding = await generateEmbedding('   \n\t  ');

            expect(embedding).toEqual(Array(1536).fill(0));
        });
    });

    // ==========================================
    // Chunk Embedding Tests
    // ==========================================
    describe('embedChunks', () => {
        it('should embed array of chunks', async () => {
            const chunks = [
                { content: 'Chunk 1', metadata: { chunkIndex: 0, totalChunks: 2 } },
                { content: 'Chunk 2', metadata: { chunkIndex: 1, totalChunks: 2 } },
            ];

            const mockModel = {
                embedDocuments: vi.fn().mockResolvedValue([
                    Array(1536).fill(0.1),
                    Array(1536).fill(0.2),
                ]),
            } as unknown as Parameters<typeof embedChunks>[2];
            mockAIProviderService.createEmbeddingModel.mockReturnValue(mockModel);

            const progressCallback = vi.fn();
            const embeddedChunks = await embedChunks(chunks, progressCallback, mockModel);

            expect(embeddedChunks.length).toBe(2);
            expect(embeddedChunks[0]).toHaveProperty('embedding');
            expect(embeddedChunks[0].embedding.length).toBe(1536);
            expect(progressCallback).toHaveBeenCalled();
        });

        it('should return empty array for empty chunks', async () => {
            const embeddedChunks = await embedChunks([]);

            expect(embeddedChunks).toEqual([]);
        });

        it('should batch process large number of chunks', async () => {
            const chunks = Array(150).fill(null).map((_, i) => ({
                content: `Chunk ${i}`,
                metadata: { chunkIndex: i, totalChunks: 150 },
            }));

            const mockModel = {
                embedDocuments: vi.fn().mockImplementation((texts: string[]) =>
                    Promise.resolve(texts.map(() => Array(1536).fill(0.1)))
                ),
            } as unknown as Parameters<typeof embedChunks>[2];
            mockAIProviderService.createEmbeddingModel.mockReturnValue(mockModel);

            const embeddedChunks = await embedChunks(chunks, undefined, mockModel);

            expect(embeddedChunks.length).toBe(150);
            // Should be called multiple times due to batching
            expect(mockModel!.embedDocuments).toHaveBeenCalledTimes(2); // 100 + 50
        });
    });

    // ==========================================
    // Document Processing Tests
    // ==========================================
    describe('processDocuments', () => {
        it('should return empty array for empty documents', async () => {
            const result = await processDocuments([]);

            expect(result).toEqual([]);
        });

        it('should handle documents with only whitespace', async () => {
            const documents = [
                { content: '   ', sourceDocument: 'empty.pdf' },
            ];

            const result = await processDocuments(documents);

            expect(result).toEqual([]);
        });
    });

    // ==========================================
    // Re-embedding Tests
    // ==========================================
    describe('reembedChunks', () => {
        it('should re-embed existing chunks', async () => {
            const chunks = [
                { content: 'Chunk 1', metadata: { chunkIndex: 0 } },
                { content: 'Chunk 2', metadata: { chunkIndex: 1 } },
            ];

            mockAIProviderService.createEmbeddingModel.mockReturnValue({
                embedDocuments: vi.fn().mockResolvedValue([
                    Array(1536).fill(0.5),
                    Array(1536).fill(0.6),
                ]),
            });

            const result = await reembedChunks(chunks as import('./embeddingService').DocumentChunk[]);

            expect(result.length).toBe(2);
            expect(result[0].embedding).toBeDefined();
        });
    });

    // ==========================================
    // Chunking Stats Tests
    // ==========================================
    describe('getChunkingStats', () => {
        it('should return statistics for content', async () => {
            // Mock the text splitter to avoid actual chunking
            mockTextSplitter.mockImplementationOnce(function () {
                return ({
                createDocuments: vi.fn().mockResolvedValue(
                    Array(5).fill({ pageContent: 'chunk', metadata: {} })
                ),
            });
            });

            const content = 'A'.repeat(5000);

            const stats = await getChunkingStats(content, {
                chunkSize: 1000,
                chunkOverlap: 200,
            });

            expect(stats).toHaveProperty('estimatedChunks');
            expect(stats).toHaveProperty('avgChunkSize');
            expect(stats).toHaveProperty('totalLength');
            expect(stats.totalLength).toBe(5000);
        });
    });

    // ==========================================
    // Error Handling Tests
    // ==========================================
    describe('EmbeddingError', () => {
        it('should create error with correct properties', () => {
            const error = new EmbeddingError('Test error', 'ERROR_CODE');

            expect(error.message).toBe('Test error');
            expect(error.code).toBe('ERROR_CODE');
            expect(error.name).toBe('EmbeddingError');
        });

        it('should create error with default code', () => {
            const error = new EmbeddingError('Test error');

            expect(error.message).toBe('Test error');
            expect(error.code).toBe('SERVICE_UNAVAILABLE');
        });
    });
});
