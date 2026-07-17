import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================
// Hoisted mocks
// ============================================
const {
    mockPrisma,
    mockTenantPrisma,
    mockDocumentLoader,
    mockEmbeddingService,
    mockLogger,
} = vi.hoisted(() => {
    const mockPrisma = {
        $queryRaw: vi.fn(),
        $queryRawUnsafe: vi.fn(),
        $executeRaw: vi.fn(),
        $transaction: vi.fn((fn) => fn(mockPrisma)),
        facility: {
            findFirst: vi.fn(),
        },
        document: {
            findFirst: vi.fn(),
        },
    };

    const mockTenantPrisma = vi.fn(() => mockPrisma);

    const mockDocumentLoader = {
        loadDocument: vi.fn(),
        LoadedDocument: class LoadedDocument {
            constructor(public content: string, public metadata: any) {}
        },
        DocumentLoaderError: class DocumentLoaderError extends Error {
            constructor(message: string, public filePath: string, public code: string = 'ERROR') {
                super(message);
                this.name = 'DocumentLoaderError';
            }
        },
    };

    const mockEmbeddingService = {
        processDocuments: vi.fn(),
        generateEmbedding: vi.fn(),
        embedChunks: vi.fn(),
        EmbeddedChunk: class EmbeddedChunk {
            constructor(
                public content: string,
                public metadata: any,
                public embedding: number[]
            ) {}
        },
        EmbeddingError: class EmbeddingError extends Error {
            constructor(message: string, public code: string = 'ERROR') {
                super(message);
                this.name = 'EmbeddingError';
            }
        },
    };

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    };

    return {
        mockPrisma,
        mockTenantPrisma,
        mockDocumentLoader,
        mockEmbeddingService,
        mockLogger,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: mockTenantPrisma,
    TenantPrismaClient: class TenantPrismaClient {},
}));

vi.mock('./documentLoader', () => mockDocumentLoader);

vi.mock('./embeddingService', () => mockEmbeddingService);

vi.mock('../../config/logger', () => ({
    default: mockLogger,
}));

// ============================================
// Import service after mocks
// ============================================
import {
    ingestDocument,
    ingestTextContent,
    searchVectors,
    assembleContext,
    retrieveContext,
    clearDocumentEmbeddings,
    getDocumentEmbeddingStats,
    deleteDocumentEmbeddings,
    RAGPipelineError,
} from './ragPipeline';

describe('RAG Pipeline Service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        mockPrisma.$queryRaw.mockResolvedValue([]);
        mockPrisma.$queryRawUnsafe.mockResolvedValue([{ id: 'doc-1' }]);
        mockPrisma.document.findFirst.mockResolvedValue({
            id: 'doc-1',
            companyId: 'company-1',
            facilityId: 'facility-1',
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
            system: null,
            part: null,
            maintenanceRecord: null,
            workOrder: null,
        });
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    // ==========================================
    // Document Ingestion Tests
    // ==========================================
    describe('ingestDocument', () => {
        it('should ingest document end-to-end', async () => {
            const loadedDoc = {
                content: 'Document content here',
                metadata: { filename: 'test.pdf', pageCount: 5 },
            };

            const embeddedChunks = [
                {
                    content: 'Chunk 1',
                    metadata: { chunkIndex: 0, totalChunks: 2, sourceDocument: 'test.pdf' },
                    embedding: Array(1536).fill(0.1),
                },
                {
                    content: 'Chunk 2',
                    metadata: { chunkIndex: 1, totalChunks: 2, sourceDocument: 'test.pdf' },
                    embedding: Array(1536).fill(0.2),
                },
            ];

            mockDocumentLoader.loadDocument.mockResolvedValue(loadedDoc);
            mockEmbeddingService.processDocuments.mockResolvedValue(embeddedChunks);
            mockPrisma.$executeRaw.mockResolvedValue(1);

            const result = await ingestDocument(
                '/path/to/test.pdf',
                'doc-1',
                'company-1',
                { facilityId: 'facility-1' }
            );

            expect(result.documentId).toBe('doc-1');
            expect(result.filename).toBe('test.pdf');
            expect(result.chunksProcessed).toBe(2);
            expect(result.storedChunks).toBe(2);
            expect(result.processingTimeMs).toBeGreaterThanOrEqual(0);
        });

        it('atomically replaces existing embeddings after processing', async () => {
            const loadedDoc = {
                content: 'New content',
                metadata: { filename: 'test.pdf' },
            };

            mockDocumentLoader.loadDocument.mockResolvedValue(loadedDoc);
            mockEmbeddingService.processDocuments.mockResolvedValue([]);
            mockPrisma.$executeRaw.mockResolvedValue(1);

            await ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {
                facilityId: 'facility-1',
            });

            // One scoped delete executes inside the same transaction used by inserts.
            expect(mockPrisma.$executeRaw).toHaveBeenCalled();
        });

        it('skips provider work when the exact stored digest is unchanged', async () => {
            const loadedDoc = {
                content: 'Unchanged content',
                metadata: { filename: 'test.pdf' },
            };
            mockDocumentLoader.loadDocument.mockResolvedValue(loadedDoc);
            const { digestDocumentContent } = await import('./documentProvenance');
            mockPrisma.$queryRaw.mockResolvedValue([{
                contentDigest: digestDocumentContent(loadedDoc.content),
                chunkCount: 3,
            }]);

            const result = await ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {
                facilityId: 'facility-1',
            });

            expect(result.unchanged).toBe(true);
            expect(result.storedChunks).toBe(3);
            expect(mockEmbeddingService.processDocuments).not.toHaveBeenCalled();
            expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
        });

        it('should throw RAGPipelineError on document load failure', async () => {
            const loadError = new Error('Load failed');
            (loadError as any).code = 'FILE_NOT_FOUND';
            (loadError as any).filePath = '/path/to/test.pdf';
            mockDocumentLoader.loadDocument.mockRejectedValue(loadError);

            await expect(
                ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {
                    facilityId: 'facility-1',
                })
            ).rejects.toThrow(RAGPipelineError);
        });

        it('should throw RAGPipelineError on embedding failure', async () => {
            const loadedDoc = {
                content: 'Content',
                metadata: { filename: 'test.pdf' },
            };

            const embeddingError = new Error('Embedding failed');
            (embeddingError as any).code = 'EMBEDDING_FAILED';
            mockDocumentLoader.loadDocument.mockResolvedValue(loadedDoc);
            mockEmbeddingService.processDocuments.mockRejectedValue(embeddingError);

            await expect(
                ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {
                    facilityId: 'facility-1',
                })
            ).rejects.toThrow(RAGPipelineError);
        });
    });

    // ==========================================
    // Text Content Ingestion Tests
    // ==========================================
    describe('ingestTextContent', () => {
        it('should ingest text content directly', async () => {
            const embeddedChunks = [
                {
                    content: 'Text chunk',
                    metadata: { chunkIndex: 0, totalChunks: 1 },
                    embedding: Array(1536).fill(0.1),
                },
            ];

            mockEmbeddingService.processDocuments.mockResolvedValue(embeddedChunks);
            mockPrisma.$executeRaw.mockResolvedValue(1);

            const result = await ingestTextContent(
                'Test content here',
                'doc-1',
                'company-1',
                { sourceName: 'generated-content', facilityId: 'facility-1' }
            );

            expect(result.filename).toBe('generated-content');
            expect(result.chunksProcessed).toBe(1);
        });

        it('should use default source name if not provided', async () => {
            mockEmbeddingService.processDocuments.mockResolvedValue([]);

            const result = await ingestTextContent('Content', 'doc-1', 'company-1', {
                facilityId: 'facility-1',
            });

            expect(result.filename).toBe('text-content');
        });

        it('assigns a stable manual source key when no Document parent exists', async () => {
            mockEmbeddingService.processDocuments.mockResolvedValue([{
                content: 'manual chunk',
                metadata: { chunkIndex: 0 },
                embedding: Array(1536).fill(0.1),
            }]);
            mockPrisma.$executeRaw.mockResolvedValue(1);

            const result = await ingestTextContent('Manual content', null, 'company-1', {
                facilityId: 'facility-1',
            });

            expect(result.documentId).toBeNull();
            expect(result.sourceKey).toMatch(/^manual:[0-9a-f-]{36}$/);
            expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(3);
        });

        it('persists digest provenance without placing source content in log metadata', async () => {
            mockEmbeddingService.processDocuments.mockResolvedValue([{
                content: 'manual chunk',
                metadata: { chunkIndex: 0 },
                embedding: Array(1536).fill(0.1),
            }]);
            mockPrisma.$executeRaw.mockResolvedValue(1);
            const sourceKey = 'manual:123e4567-e89b-42d3-a456-426614174000';

            const result = await ingestTextContent('Sensitive manual content', null, 'company-1', {
                facilityId: 'facility-1',
                sourceKey,
            });

            expect(result.contentDigest).toMatch(/^[a-f0-9]{64}$/);
            expect(result.unchanged).toBe(false);
            expect(mockEmbeddingService.processDocuments).toHaveBeenCalledWith([
                expect.objectContaining({
                    metadata: expect.objectContaining({
                        contentDigest: result.contentDigest,
                        provenanceSchemaVersion: 1,
                        sourceKey,
                    }),
                }),
            ], undefined, undefined);
            expect(JSON.stringify(mockLogger.info.mock.calls)).not.toContain('Sensitive manual content');
        });

        it('rejects a stale concurrent replacement instead of overwriting newer vectors', async () => {
            const { digestDocumentContent } = await import('./documentProvenance');
            const observedDigest = digestDocumentContent('old content');
            mockPrisma.$queryRaw
                .mockResolvedValueOnce([{ contentDigest: observedDigest, chunkCount: 1 }])
                .mockResolvedValueOnce([{ contentDigest: digestDocumentContent('newer concurrent content') }]);
            mockEmbeddingService.processDocuments.mockResolvedValue([{
                content: 'candidate chunk',
                metadata: { chunkIndex: 0 },
                embedding: Array(1536).fill(0.1),
            }]);

            await expect(ingestTextContent('our stale candidate', null, 'company-1', {
                facilityId: 'facility-1',
                sourceKey: 'manual:123e4567-e89b-42d3-a456-426614174000',
            })).rejects.toMatchObject({ code: 'OPTIMISTIC_LOCK' });

            // Only the advisory lock query ran; delete/insert never executed.
            expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
        });

        it('locks and revalidates canonical document facility inside the replacement transaction', async () => {
            mockDocumentLoader.loadDocument.mockResolvedValue({
                content: 'candidate content',
                metadata: { filename: 'test.pdf' },
            });
            mockEmbeddingService.processDocuments.mockResolvedValue([{
                content: 'candidate chunk',
                metadata: { chunkIndex: 0 },
                embedding: Array(1536).fill(0.1),
            }]);
            mockPrisma.document.findFirst
                .mockResolvedValueOnce({
                    id: 'doc-1', companyId: 'company-1', facilityId: 'facility-1',
                    systemId: null, partId: null, maintenanceRecordId: null, workOrderId: null,
                    system: null, part: null, maintenanceRecord: null, workOrder: null,
                })
                .mockResolvedValueOnce({
                    id: 'doc-1', companyId: 'company-1', facilityId: 'facility-2',
                    systemId: null, partId: null, maintenanceRecordId: null, workOrderId: null,
                    system: null, part: null, maintenanceRecord: null, workOrder: null,
                });

            await expect(ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {
                facilityId: 'facility-1',
            })).rejects.toThrow('canonical facility');

            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledWith(
                expect.stringContaining('FOR UPDATE OF d, f'),
                'doc-1',
                'company-1',
                'facility-1',
            );
            expect(mockPrisma.$transaction).toHaveBeenCalledWith(
                expect.any(Function),
                { isolationLevel: 'Serializable' },
            );
            // Only the advisory lock executes; no digest read, delete or insert follows.
            expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
        });

        it('aborts before replacement when the canonical scope lock loses the mutation race', async () => {
            mockDocumentLoader.loadDocument.mockResolvedValue({
                content: 'candidate content',
                metadata: { filename: 'test.pdf' },
            });
            mockEmbeddingService.processDocuments.mockResolvedValue([{
                content: 'candidate chunk',
                metadata: { chunkIndex: 0 },
                embedding: Array(1536).fill(0.1),
            }]);
            mockPrisma.$queryRawUnsafe.mockResolvedValueOnce([]);

            await expect(ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {
                facilityId: 'facility-1',
            })).rejects.toMatchObject({ code: 'OPTIMISTIC_LOCK' });

            expect(mockPrisma.document.findFirst).toHaveBeenCalledOnce();
            // The pre-provider provenance read is allowed; no transaction-side
            // digest read or embedding mutation runs after the lock miss.
            expect(mockPrisma.$queryRaw).toHaveBeenCalledOnce();
            expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
        });

        it('rejects ingestion without a concrete facility before clearing data', async () => {
            await expect(
                ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {} as any)
            ).rejects.toThrow('facilityId is required');

            expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
        });

        it('rejects a same-tenant document when the caller facility is not canonical', async () => {
            await expect(
                ingestDocument('/path/to/test.pdf', 'doc-1', 'company-1', {
                    facilityId: 'facility-2',
                })
            ).rejects.toThrow('canonical facility');
            expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
        });

        it('rejects ingestion into an inactive facility before processing', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            await expect(
                ingestTextContent('Manual content', null, 'company-1', {
                    facilityId: 'facility-inactive',
                })
            ).rejects.toThrow('active facility');
            expect(mockEmbeddingService.processDocuments).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // Vector Search Tests
    // ==========================================
    describe('searchVectors', () => {
        it('should search vectors and return results', async () => {
            const searchResults = [
                {
                    id: 'chunk-1',
                    content: 'Relevant content',
                    metadata: JSON.stringify({ sourceDocument: 'manual.pdf', pageNumber: 5 }),
                    similarity: 0.85,
                },
                {
                    id: 'chunk-2',
                    content: 'More relevant content',
                    metadata: JSON.stringify({ sourceDocument: 'guide.pdf', pageNumber: 12 }),
                    similarity: 0.78,
                },
            ];

            mockEmbeddingService.generateEmbedding.mockResolvedValue(Array(1536).fill(0.1));
            mockPrisma.$queryRawUnsafe.mockResolvedValue(searchResults);

            const results = await searchVectors('maintenance procedure', 'company-1', {
                facilityId: 'facility-1',
                topK: 5,
                similarityThreshold: 0.5,
            });

            expect(results.length).toBe(2);
            expect(results[0].similarity).toBe(0.85);
            expect(results[0].metadata).toHaveProperty('sourceDocument');
        });

        it('should filter by similarity threshold', async () => {
            const searchResults = [
                { id: 'chunk-1', content: 'High relevance', metadata: '{}', similarity: 0.9 },
                { id: 'chunk-2', content: 'Medium relevance', metadata: '{}', similarity: 0.75 },
                { id: 'chunk-3', content: 'Low relevance', metadata: '{}', similarity: 0.3 },
            ];

            mockEmbeddingService.generateEmbedding.mockResolvedValue(Array(1536).fill(0.1));
            mockPrisma.$queryRawUnsafe.mockResolvedValue(searchResults);

            const results = await searchVectors('query', 'company-1', {
                facilityId: 'facility-1',
                similarityThreshold: 0.7,
            });

            expect(results.length).toBe(2); // Only high and medium relevance (0.9 and 0.75)
            expect(results.every((r) => r.similarity >= 0.7)).toBe(true);
        });

        it('should filter by facility ID', async () => {
            mockEmbeddingService.generateEmbedding.mockResolvedValue(Array(1536).fill(0.1));
            mockPrisma.$queryRawUnsafe.mockResolvedValue([]);

            await searchVectors('query', 'company-1', {
                facilityId: 'facility-1',
            });

            // Verify facility filter was included in query
            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledWith(
                expect.stringContaining('\"facilityId\"'),
                expect.anything(),
                expect.anything(),
                expect.anything(),
                'facility-1'
            );
        });

        it('should filter by document IDs', async () => {
            mockEmbeddingService.generateEmbedding.mockResolvedValue(Array(1536).fill(0.1));
            mockPrisma.$queryRawUnsafe.mockResolvedValue([]);

            await searchVectors('query', 'company-1', {
                facilityId: 'facility-1',
                documentIds: ['doc-1', 'doc-2'],
            });

            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledWith(
                expect.stringContaining('\"documentId\"'),
                expect.anything(),
                expect.anything(),
                expect.anything(),
                expect.anything(),
                expect.anything()
            );
        });

        it('should throw RAGPipelineError on search failure', async () => {
            mockEmbeddingService.generateEmbedding.mockRejectedValue(new Error('Embedding failed'));

            await expect(searchVectors('query', 'company-1', {
                facilityId: 'facility-1',
            })).rejects.toThrow(RAGPipelineError);
        });

        it('rejects inactive facilities before generating a query embedding', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            await expect(searchVectors('query', 'company-1', {
                facilityId: 'facility-inactive',
            })).rejects.toThrow('active facility');
            expect(mockEmbeddingService.generateEmbedding).not.toHaveBeenCalled();
            expect(mockPrisma.$queryRawUnsafe).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // Context Assembly Tests
    // ==========================================
    describe('assembleContext', () => {
        it('should assemble context from search results', () => {
            const results = [
                {
                    id: 'chunk-1',
                    content: 'First relevant chunk',
                    similarity: 0.9,
                    metadata: { sourceDocument: 'doc1.pdf', pageNumber: 5 },
                },
                {
                    id: 'chunk-2',
                    content: 'Second relevant chunk',
                    similarity: 0.85,
                    metadata: { sourceDocument: 'doc2.pdf', pageNumber: 10 },
                },
            ];

            const context = assembleContext(results, 4000);

            expect(context.content).toContain('First relevant chunk');
            expect(context.content).toContain('Second relevant chunk');
            expect(context.sources).toHaveLength(2);
            expect(context.totalTokens).toBeGreaterThan(0);
        });

        it('should include source markers with page numbers', () => {
            const results = [
                {
                    id: 'chunk-1',
                    content: 'Content',
                    similarity: 0.9,
                    metadata: { sourceDocument: 'manual.pdf', pageNumber: 5 },
                },
            ];

            const context = assembleContext(results);

            expect(context.content).toContain('[Source 1 (Page 5)]');
        });

        it('should truncate context to max length', () => {
            const longContent = 'A'.repeat(3000);
            const results = [
                { id: 'chunk-1', content: longContent, similarity: 0.9, metadata: {} },
                { id: 'chunk-2', content: longContent, similarity: 0.85, metadata: {} },
            ];

            const context = assembleContext(results, 4000);

            expect(context.content.length).toBeLessThanOrEqual(4100); // Allow some buffer
        });

        it('should return empty context for no results', () => {
            const context = assembleContext([]);

            expect(context.content).toBe('');
            expect(context.sources).toEqual([]);
            expect(context.totalTokens).toBe(0);
        });
    });

    // ==========================================
    // Context Retrieval Tests
    // ==========================================
    describe('retrieveContext', () => {
        it('should retrieve and assemble context', async () => {
            const searchResults = [
                {
                    id: 'chunk-1',
                    content: 'Relevant content',
                    metadata: JSON.stringify({}),
                    similarity: 0.9,
                },
            ];

            mockEmbeddingService.generateEmbedding.mockResolvedValue(Array(1536).fill(0.1));
            mockPrisma.$queryRawUnsafe.mockResolvedValue(searchResults);

            const context = await retrieveContext('query', 'company-1', {
                facilityId: 'facility-1',
                topK: 5,
                similarityThreshold: 0.5,
            });

            expect(context.content).toBeDefined();
            expect(context.sources).toBeDefined();
            expect(context.totalTokens).toBeGreaterThanOrEqual(0);
        });
    });

    // ==========================================
    // Embedding Deletion Tests
    // ==========================================
    describe('clearDocumentEmbeddings', () => {
        it('should clear all embeddings for a document', async () => {
            mockPrisma.$executeRaw.mockResolvedValue(5);

            const deleted = await clearDocumentEmbeddings('company-1', 'doc-1');

            expect(deleted).toBe(5);
            expect(mockPrisma.$executeRaw).toHaveBeenCalled();
        });

        it('should return 0 for document with no embeddings', async () => {
            mockPrisma.$executeRaw.mockResolvedValue(0);

            const deleted = await clearDocumentEmbeddings('company-1', 'doc-1');

            expect(deleted).toBe(0);
        });
    });

    // ==========================================
    // Document Stats Tests
    // ==========================================
    describe('getDocumentEmbeddingStats', () => {
        it('should return embedding statistics', async () => {
            const stats = [
                { document_id: 'doc-1', chunk_count: 10, last_updated: new Date() },
                { document_id: 'doc-2', chunk_count: 5, last_updated: new Date() },
            ];

            mockPrisma.$queryRawUnsafe.mockResolvedValue(stats);

            const result = await getDocumentEmbeddingStats('company-1', 'facility-1');

            expect(result).toHaveLength(2);
            expect(result[0]).toHaveProperty('documentId');
            expect(result[0]).toHaveProperty('chunkCount');
            expect(result[0]).toHaveProperty('lastUpdated');
            expect(result[0].chunkCount).toBe(10);
        });

        it('should filter by facility ID', async () => {
            mockPrisma.$queryRawUnsafe.mockResolvedValue([]);

            await getDocumentEmbeddingStats('company-1', 'facility-1');

            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledWith(
                expect.stringContaining('\"facilityId\"'),
                'company-1',
                'facility-1'
            );
            const sql = mockPrisma.$queryRawUnsafe.mock.calls[0][0] as string;
            expect(sql).not.toContain('IS NULL');
        });
    });

    // ==========================================
    // Delete Document Embeddings Tests
    // ==========================================
    describe('deleteDocumentEmbeddings', () => {
        it('should delete all embeddings for a document', async () => {
            mockPrisma.$executeRaw.mockResolvedValue(3);

            await deleteDocumentEmbeddings('company-1', 'doc-1');

            expect(mockPrisma.$executeRaw).toHaveBeenCalled();
        });
    });

    // ==========================================
    // Error Handling Tests
    // ==========================================
    describe('RAGPipelineError', () => {
        it('should create error with correct properties', () => {
            const error = new RAGPipelineError('Test error', 'ERROR_CODE');

            expect(error.message).toBe('Test error');
            expect(error.code).toBe('ERROR_CODE');
            expect(error.name).toBe('RAGPipelineError');
        });

        it('should create error with default code', () => {
            const error = new RAGPipelineError('Test error');

            expect(error.message).toBe('Test error');
            expect(error.code).toBe('SERVICE_UNAVAILABLE');
        });
    });
});
