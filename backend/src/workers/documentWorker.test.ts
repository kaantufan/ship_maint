import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const {
    mockGetTenantPrisma,
    mockProcessDocument,
    mockEmbedChunks,
    mockReadStorage,
    mockAssertAiQuotaAvailable,
    mockLogAiCost,
    mockIsAIRuntimeEnabled,
} = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockProcessDocument: vi.fn(),
    mockEmbedChunks: vi.fn(),
    mockReadStorage: vi.fn().mockResolvedValue(Buffer.from('document bytes')),
    mockAssertAiQuotaAvailable: vi.fn().mockResolvedValue(null),
    mockLogAiCost: vi.fn().mockResolvedValue(undefined),
    mockIsAIRuntimeEnabled: vi.fn().mockReturnValue(true),
}));

vi.mock('bullmq', () => ({
    Worker: class Worker {
        on() { return this; }
    },
}));
vi.mock('../queues', () => ({
    queueConnection: {},
    QUEUE_NAMES: { DOCUMENT_PROCESSING: 'document-processing' },
    isDocumentRagFileTypeSupported: (fileType: string) => [
        'application/pdf',
        'text/plain',
        'text/markdown',
    ].includes(fileType),
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../services/ai/documentProcessor', () => ({
    DocumentExtractionError: class DocumentExtractionError extends Error {
        constructor(public readonly code: string, message: string) {
            super(message);
        }
    },
    DOCUMENT_EXTRACTION_ERROR_CODES: {
        EMPTY_DOCUMENT: 'EMPTY_DOCUMENT',
        PDF_EXTRACTION_FAILED: 'PDF_EXTRACTION_FAILED',
    },
    processDocument: mockProcessDocument,
}));
vi.mock('../services/ai/embeddingService', () => ({
    embedChunks: mockEmbedChunks,
}));
vi.mock('../services/ai/quotaService', () => ({
    assertAiQuotaAvailable: mockAssertAiQuotaAvailable,
}));
vi.mock('../services/ai/costTracker', () => ({
    estimateCost: vi.fn().mockReturnValue(0.001),
    logAiCost: mockLogAiCost,
}));
vi.mock('../config/aiConfig', () => ({
    isAIRuntimeEnabled: mockIsAIRuntimeEnabled,
    getModelInfo: vi.fn().mockReturnValue({
        provider: 'openai',
        embeddingModel: 'text-embedding-3-small',
        chatModel: 'gpt-4o-mini',
        dimensions: 1536,
    }),
}));
vi.mock('../services/storageService', () => ({
    StorageObjectTooLargeError: class StorageObjectTooLargeError extends Error {},
    getStorageService: () => ({ read: mockReadStorage }),
    assertTenantOwnedStorageKey: (companyId: string, key: string) => {
        if (!key.startsWith(`${companyId}/`)) throw new Error('STORAGE_OBJECT_KEY_SCOPE_INVALID');
    },
}));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('./workerConfig', () => ({ getWorkerConcurrency: () => 1 }));
vi.mock('fs', () => ({
    default: { existsSync: vi.fn().mockReturnValue(false), readFileSync: vi.fn() },
}));

import { processDocumentJob } from './documentWorker';
import { DocumentExtractionError } from '../services/ai/documentProcessor';
import { StorageObjectTooLargeError } from '../services/storageService';

function metadataForChunk(chunkIndex: number, totalChunks: number) {
    return {
        companyId: 'company-1',
        documentId: 'document-1',
        facilityId: 'facility-a',
        chunkIndex,
        totalChunks,
    };
}

function database() {
    const db = {
        document: {
            findFirst: vi.fn(),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-a' }) },
        documentEmbedding: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked-row' }]),
        $executeRaw: vi.fn().mockResolvedValue(1),
        $transaction: vi.fn(),
    } as any;
    db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
    return db;
}

function job(
    overrides: Record<string, unknown> = {},
    jobOverrides: Record<string, unknown> = {},
) {
    return {
        id: 'job-1',
        data: {
            documentId: 'document-1',
            companyId: 'company-1',
            facilityId: 'facility-forged',
            filePath: 'tenant/other/forged-secret.pdf',
            fileType: 'image/jpeg',
            fileName: 'forged.pdf',
            uploadedById: 'user-1',
            ragAttemptToken: 'attempt-1',
            ...overrides,
        },
        updateProgress: vi.fn().mockResolvedValue(undefined),
        attemptsMade: 0,
        opts: { attempts: 1 },
        ...jobOverrides,
    } as any;
}

function canonicalDocument(overrides: Record<string, unknown> = {}) {
    const contentSha256 = createHash('sha256').update('document bytes').digest('hex');
    return {
        id: 'document-1',
        title: 'Canonical manual',
        fileName: 'canonical.txt',
        filePath: 'company-1/documents/canonical.txt',
        fileType: 'text/plain',
        facilityId: null,
        systemId: 'system-a',
        system: { id: 'system-a', name: 'System A', facilityId: 'facility-a' },
        partId: null,
        part: null,
        maintenanceRecordId: null,
        maintenanceRecord: null,
        workOrderId: null,
        workOrder: null,
        malwareScanStatus: 'CLEAN',
        malwareScanAttemptToken: 'scan-attempt-1',
        malwareScanErrorCode: null,
        malwareScannedAt: new Date('2026-08-14T06:00:00.000Z'),
        contentSha256,
        scanFacilityId: 'facility-a',
        scannedSha256: contentSha256,
        malwareScannerEngine: 'ClamAV',
        malwareScannerVersion: '1.4.5',
        malwareSignatureVersion: '28081',
        malwareScanFindingName: null,
        ragStatus: 'PROCESSING',
        ragChunkCount: 0,
        ragPageCount: null,
        ragIndexedAt: null,
        ragLastAttemptAt: new Date('2026-07-29T09:00:00.000Z'),
        ragLastAttemptErrorCode: null,
        ragAttemptToken: 'attempt-1',
        ...overrides,
    };
}

describe('document worker facility containment', () => {
    let db: ReturnType<typeof database>;

    beforeEach(() => {
        vi.clearAllMocks();
        mockProcessDocument.mockResolvedValue({
            content: 'canonical document text',
            chunks: [{
                chunkIndex: 0,
                content: 'canonical chunk',
                metadata: {
                    companyId: 'company-1',
                    documentId: 'document-1',
                    facilityId: 'facility-a',
                    totalChunks: 1,
                },
            }],
        });
        mockEmbedChunks.mockImplementation(async (chunks: Array<{
            content: string;
            metadata: Record<string, unknown>;
        }>) => chunks.map((chunk, index) => ({
            ...chunk,
            embedding: [0.1 + index, 0.2 + index],
        })));
        mockAssertAiQuotaAvailable.mockResolvedValue(null);
        mockLogAiCost.mockResolvedValue(undefined);
        mockIsAIRuntimeEnabled.mockReturnValue(true);
        db = database();
        mockGetTenantPrisma.mockReturnValue(db);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            statusText: 'OK',
            arrayBuffer: async () => Buffer.from('document bytes'),
        }));
    });

    it('drains an existing RAG job without storage or provider work when AI is disabled', async () => {
        mockIsAIRuntimeEnabled.mockReturnValue(false);
        db.document.findFirst.mockResolvedValueOnce(canonicalDocument({
            ragStatus: 'QUEUED',
        }));

        await expect(processDocumentJob(job())).resolves.toMatchObject({
            success: true,
            documentId: 'document-1',
            chunksProcessed: 0,
            embeddingsCreated: 0,
        });

        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'document-1',
                ragAttemptToken: 'attempt-1',
            }),
            data: expect.objectContaining({
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'AI_RUNTIME_DISABLED',
                ragAttemptToken: null,
            }),
        }));
        expect(mockReadStorage).not.toHaveBeenCalled();
        expect(mockProcessDocument).not.toHaveBeenCalled();
        expect(mockEmbedChunks).not.toHaveBeenCalled();
        expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
    });

    it('ignores stale queue scope and file fields in favor of the canonical DB row', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());

        const result = await processDocumentJob(job());

        expect(result.embeddingsCreated).toBe(1);
        expect(mockReadStorage).toHaveBeenCalledWith(
            'company-1/documents/canonical.txt',
            10 * 1024 * 1024,
        );
        expect(mockProcessDocument).toHaveBeenCalledWith(
            expect.any(Buffer),
            'text/plain',
            expect.objectContaining({
                companyId: 'company-1',
                documentId: 'document-1',
                facilityId: 'facility-a',
            }),
            { targetSize: 800, overlap: 120 },
        );
        const insertArgs = db.$executeRaw.mock.calls[1];
        expect(insertArgs).toContain('facility-a');
        expect(insertArgs).not.toContain('facility-forged');
    });

    it.each([
        { label: 'not scanned', state: { malwareScanStatus: 'NOT_SCANNED' } },
        { label: 'pending', state: { malwareScanStatus: 'PENDING' } },
        { label: 'failed', state: { malwareScanStatus: 'FAILED' } },
        { label: 'infected', state: { malwareScanStatus: 'INFECTED' } },
        { label: 'forged content hash', state: { scannedSha256: 'b'.repeat(64) } },
        { label: 'forged facility', state: { scanFacilityId: 'facility-b' } },
        { label: 'missing provenance', state: { malwareScannerVersion: null } },
    ])('quarantines $label before storage or provider work', async ({ state }) => {
        db.document.findFirst.mockResolvedValue(canonicalDocument(state));

        const result = await processDocumentJob(job());

        expect(result).toMatchObject({ chunksProcessed: 0, embeddingsCreated: 0 });
        expect(mockReadStorage).not.toHaveBeenCalled();
        expect(mockProcessDocument).not.toHaveBeenCalled();
        expect(mockEmbedChunks).not.toHaveBeenCalled();
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
                ragAttemptToken: null,
                ragChunkCount: 0,
            }),
        }));
    });

    it('invalidates malware trust and RAG before provider work when stored bytes changed after scanning', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockReadStorage.mockResolvedValueOnce(Buffer.from('tampered document bytes'));

        const result = await processDocumentJob(job());

        expect(result).toMatchObject({ chunksProcessed: 0, embeddingsCreated: 0 });
        expect(mockProcessDocument).not.toHaveBeenCalled();
        expect(mockEmbedChunks).not.toHaveBeenCalled();
        expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: { documentId: 'document-1', companyId: 'company-1' },
        });
        expect(db.document.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'document-1',
                filePath: 'company-1/documents/canonical.txt',
                contentSha256: createHash('sha256').update('document bytes').digest('hex'),
            }),
            data: expect.objectContaining({
                malwareScanStatus: 'NOT_SCANNED',
                malwareScanErrorCode: 'SCANNER_CONTENT_HASH_MISMATCH',
                malwareScanAttemptToken: null,
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
                ragAttemptToken: null,
            }),
        }));
    });

    it('invalidates malware trust and embeddings when the stored object grew beyond the bound', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockReadStorage.mockRejectedValueOnce(new StorageObjectTooLargeError());

        const result = await processDocumentJob(job());

        expect(result).toMatchObject({ chunksProcessed: 0, embeddingsCreated: 0 });
        expect(mockProcessDocument).not.toHaveBeenCalled();
        expect(mockEmbedChunks).not.toHaveBeenCalled();
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: { documentId: 'document-1', companyId: 'company-1' },
        });
        expect(db.document.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                malwareScanStatus: 'NOT_SCANNED',
                malwareScanErrorCode: 'SCANNER_CONTENT_HASH_MISMATCH',
                ragStatus: 'NOT_INDEXED',
            }),
        }));
    });

    it('discards prepared embeddings when malware authority changes during provider work', async () => {
        let includedReads = 0;
        db.document.findFirst.mockImplementation(async (args: { include?: unknown }) => {
            if (args.include) {
                includedReads += 1;
                return includedReads === 1
                    ? canonicalDocument()
                    : canonicalDocument({ malwareScanStatus: 'INFECTED' });
            }
            return canonicalDocument();
        });

        await expect(processDocumentJob(job())).rejects.toThrow(
            'malware trust changed during indexing',
        );

        expect(mockEmbedChunks).toHaveBeenCalledOnce();
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(db.document.update).not.toHaveBeenCalled();
        expect(db.document.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
            }),
        }));
    });

    it('stores canonical source, file and physical-page metadata and READY page count', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            title: 'Canonical equipment manual',
            fileName: 'equipment-manual.pdf',
            fileType: 'application/pdf',
            filePath: 'company-1/documents/equipment-manual.pdf',
        }));
        mockProcessDocument.mockResolvedValueOnce({
            content: 'page content',
            pageCount: 190,
            pages: [{ pageNumber: 53, content: 'page content' }],
            chunks: [{
                chunkIndex: 0,
                content: 'page content',
                metadata: {
                    ...metadataForChunk(0, 1),
                    pageNumber: 53,
                    pageStart: 53,
                    pageEnd: 53,
                },
            }],
        });

        await processDocumentJob(job());

        const insertArgs = db.$executeRaw.mock.calls[1];
        const storedMetadata = insertArgs.find((value: unknown) => (
            typeof value === 'string' && value.startsWith('{')
        ));
        expect(JSON.parse(String(storedMetadata))).toMatchObject({
            sourceDocument: 'Canonical equipment manual',
            fileName: 'equipment-manual.pdf',
            fileType: 'application/pdf',
            pageNumber: 53,
            pageStart: 53,
            pageEnd: 53,
            chunkIndex: 0,
            totalChunks: 1,
            pageCount: 190,
            processedAt: expect.any(String),
        });
        expect(db.document.update).toHaveBeenCalledWith({
            where: { id: 'document-1' },
            data: expect.objectContaining({ ragPageCount: 190 }),
        });
    });

    it('embeds all chunks through one ordered batch before opening the replacement transaction', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockProcessDocument.mockResolvedValueOnce({
            content: 'first second',
            chunks: [
                {
                    chunkIndex: 0,
                    content: 'first',
                    metadata: metadataForChunk(0, 2),
                },
                {
                    chunkIndex: 1,
                    content: 'second',
                    metadata: metadataForChunk(1, 2),
                },
            ],
        });

        await processDocumentJob(job());

        expect(mockEmbedChunks).toHaveBeenCalledTimes(1);
        expect(mockEmbedChunks.mock.calls[0][0].map((chunk: { content: string }) => chunk.content))
            .toEqual(['first', 'second']);
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.$executeRaw.mock.calls[1]).toContain('first');
        expect(db.$executeRaw.mock.calls[2]).toContain('second');
    });

    it('awaits progress persistence after the batch and leaves the old index intact if it fails', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        const queuedJob = job();
        queuedJob.updateProgress
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('redis progress unavailable'));

        await expect(processDocumentJob(queuedJob)).rejects.toThrow(
            'redis progress unavailable',
        );

        expect(mockEmbedChunks).toHaveBeenCalledTimes(1);
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
    });

    it('reserves and records embedding usage for the queued job actor', async () => {
        const release = vi.fn().mockResolvedValue(undefined);
        mockAssertAiQuotaAvailable.mockResolvedValue({ release });
        db.document.findFirst.mockResolvedValue(canonicalDocument());

        await processDocumentJob(job());

        expect(mockAssertAiQuotaAvailable).toHaveBeenCalledWith(
            'company-1',
            'user-1',
            expect.any(Number),
            0.001,
        );
        expect(mockLogAiCost).toHaveBeenCalledWith(expect.objectContaining({
            companyId: 'company-1',
            facilityId: 'facility-a',
            userId: 'user-1',
            operation: 'embedding',
            provider: 'openai',
            model: 'text-embedding-3-small',
            success: true,
        }));
        expect(release).toHaveBeenCalledOnce();
    });

    it('uses the conservative shared provider estimator for Unicode embedding quota and cost logs', async () => {
        const chunks = [
            '海'.repeat(32),
            '🚢'.repeat(32),
            'e\u0301'.repeat(32),
        ];
        const expectedEmbeddingTokens = chunks.reduce(
            (total, content) => total + Buffer.byteLength(content, 'utf8') + 4,
            0,
        );
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockProcessDocument.mockResolvedValueOnce({
            content: chunks.join('\n'),
            chunks: chunks.map((content, chunkIndex) => ({
                chunkIndex,
                content,
                metadata: metadataForChunk(chunkIndex, chunks.length),
            })),
        });

        await processDocumentJob(job());

        expect(mockAssertAiQuotaAvailable).toHaveBeenCalledWith(
            'company-1',
            'user-1',
            expectedEmbeddingTokens,
            0.001,
        );
        expect(mockLogAiCost).toHaveBeenCalledWith(expect.objectContaining({
            inputTokens: expectedEmbeddingTokens,
        }));
    });

    it('quarantines prepared embeddings when facility scope changes before the atomic write', async () => {
        let releaseEmbedding!: () => void;
        let embeddingStarted!: () => void;
        const started = new Promise<void>((resolve) => { embeddingStarted = resolve; });
        const deferredEmbedding = new Promise<void>((resolve) => {
            releaseEmbedding = resolve;
        });
        mockEmbedChunks.mockImplementationOnce(async (chunks: Array<{
            content: string;
            metadata: Record<string, unknown>;
        }>) => {
            embeddingStarted();
            await deferredEmbedding;
            return chunks.map(chunk => ({ ...chunk, embedding: [0.4, 0.5] }));
        });

        let currentDocument = canonicalDocument();
        db.document.findFirst.mockImplementation(async () => currentDocument);

        const processing = processDocumentJob(job());
        await started;
        currentDocument = canonicalDocument({
            system: { id: 'system-a', name: 'System A', facilityId: 'facility-b' },
        });
        releaseEmbedding();

        await expect(processing).rejects.toThrow('malware trust changed during indexing');

        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(db.document.update).not.toHaveBeenCalled();
        expect(db.document.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
            }),
        }));
    });

    it('keeps the previous index intact when any external chunk embedding fails', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockProcessDocument.mockResolvedValueOnce({
            content: 'chunk one chunk two',
            chunks: [
                {
                    chunkIndex: 0,
                    content: 'chunk one',
                    metadata: { ...metadataForChunk(0, 2) },
                },
                {
                    chunkIndex: 1,
                    content: 'chunk two',
                    metadata: { ...metadataForChunk(1, 2) },
                },
            ],
        });
        mockEmbedChunks.mockRejectedValueOnce(new Error('provider unavailable'));

        await expect(processDocumentJob(job())).rejects.toThrow('provider unavailable');

        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
    });

    it('moves the matching durable attempt to PROCESSING before downloading', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());

        await processDocumentJob(job());

        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'document-1',
                ragAttemptToken: 'attempt-1',
            }),
            data: expect.objectContaining({
                ragStatus: 'PROCESSING',
                ragLastAttemptErrorCode: null,
            }),
        }));
    });

    it('ends an empty first extraction as FAILED without replacing embeddings', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockProcessDocument.mockRejectedValueOnce(
            new DocumentExtractionError(
                'EMPTY_DOCUMENT',
                'No text could be extracted',
            ),
        );

        await expect(processDocumentJob(job())).rejects.toThrow(
            'No text could be extracted',
        );

        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.document.updateMany).toHaveBeenLastCalledWith({
            where: {
                id: 'document-1',
                ragAttemptToken: 'attempt-1',
                ragStatus: 'PROCESSING',
            },
            data: expect.objectContaining({
                ragStatus: 'FAILED',
                ragLastAttemptErrorCode: 'EXTRACTION_EMPTY',
                ragChunkCount: 0,
                ragIndexedAt: null,
            }),
        });
    });

    it('preserves a prior good index and READY state on final refresh failure', async () => {
        const indexedAt = new Date('2026-07-01T00:00:00.000Z');
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            ragStatus: 'READY',
            ragChunkCount: 9,
            ragIndexedAt: indexedAt,
        }));
        mockEmbedChunks.mockRejectedValueOnce(new Error('provider unavailable'));

        await expect(processDocumentJob(job())).rejects.toThrow('provider unavailable');

        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.document.updateMany).toHaveBeenLastCalledWith({
            where: {
                id: 'document-1',
                ragAttemptToken: 'attempt-1',
                ragStatus: 'PROCESSING',
            },
            data: expect.objectContaining({
                ragStatus: 'READY',
                ragLastAttemptErrorCode: 'PROCESSING_FAILED',
            }),
        });
        const failureData = db.document.updateMany.mock.calls.at(-1)?.[0].data;
        expect(failureData).not.toHaveProperty('ragChunkCount');
        expect(failureData).not.toHaveProperty('ragIndexedAt');
    });

    it('keeps PROCESSING and does not expose failure during an intermediate BullMQ retry', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockEmbedChunks.mockRejectedValueOnce(new Error('transient provider error'));

        await expect(processDocumentJob(job({}, {
            attemptsMade: 0,
            opts: { attempts: 3 },
        }))).rejects.toThrow('transient provider error');

        expect(db.document.updateMany).toHaveBeenCalledTimes(1);
        expect(db.document.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ ragStatus: 'PROCESSING' }),
        }));
    });

    it('does not overwrite a document invalidated during an in-flight provider failure', async () => {
        const canonical = canonicalDocument();
        db.document.findFirst.mockImplementation(async (args: {
            where?: { ragAttemptToken?: string; ragStatus?: string };
        }) => {
            if (
                args.where?.ragAttemptToken === 'attempt-1'
                && args.where?.ragStatus === 'PROCESSING'
            ) {
                // Simulates the metadata move transaction changing the durable
                // status to NOT_INDEXED/FACILITY_REQUIRED before this catch.
                return null;
            }
            return canonical;
        });
        mockEmbedChunks.mockRejectedValueOnce(new Error('provider unavailable'));

        await expect(processDocumentJob(job())).rejects.toThrow('provider unavailable');

        expect(db.document.updateMany).toHaveBeenCalledTimes(1);
        expect(db.document.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ ragStatus: 'PROCESSING' }),
        }));
    });

    it('ignores a stale attempt token before download or provider cost', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            ragAttemptToken: 'newer-attempt',
        }));
        db.document.updateMany.mockResolvedValueOnce({ count: 0 });

        const result = await processDocumentJob(job());

        expect(result.embeddingsCreated).toBe(0);
        expect(mockReadStorage).not.toHaveBeenCalled();
        expect(mockEmbedChunks).not.toHaveBeenCalled();
        expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
    });

    it('locks the certificate parent row before committing embeddings of a certificate document', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            systemId: null,
            system: null,
            certificateId: 'cert-1',
            certificate: { id: 'cert-1', facilityId: 'facility-a' },
        }));

        await processDocumentJob(job());

        const locks = db.$queryRaw.mock.calls.map(([query]: [{ strings: string[]; values: unknown[] }]) => query);
        const certificateLock = locks.find((query: { strings: string[] }) => query.strings.join('').includes('"certificates"'));
        expect(certificateLock.values).toEqual(['cert-1', 'company-1']);
        const documentLockIndex = locks.findIndex((query: { strings: string[] }) => query.strings.join('').includes('"documents"'));
        expect(documentLockIndex).toBeGreaterThanOrEqual(0);
        expect(locks.indexOf(certificateLock)).toBeGreaterThan(documentLockIndex);
        expect(db.document.update).toHaveBeenCalledWith({
            where: { id: 'document-1' },
            data: expect.objectContaining({ ragStatus: 'READY' }),
        });
    });

    it('commits replacement embeddings and READY counters in one transaction', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockProcessDocument.mockResolvedValueOnce({
            content: 'one two',
            chunks: [
                {
                    chunkIndex: 0,
                    content: 'one',
                    metadata: { ...metadataForChunk(0, 2) },
                },
                {
                    chunkIndex: 1,
                    content: 'two',
                    metadata: { ...metadataForChunk(1, 2) },
                },
            ],
        });

        await processDocumentJob(job());

        expect(db.document.update).toHaveBeenCalledWith({
            where: { id: 'document-1' },
            data: expect.objectContaining({
                ragStatus: 'READY',
                ragLastAttemptErrorCode: null,
                ragChunkCount: 2,
                ragPageCount: null,
                ragIndexedAt: expect.any(Date),
            }),
        });
    });

    it('quarantines before download when a linked parent cannot resolve', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            systemId: 'missing-system',
            system: null,
        }));

        await expect(processDocumentJob(job())).resolves.toMatchObject({
            chunksProcessed: 0,
            embeddingsCreated: 0,
        });

        expect(mockReadStorage).not.toHaveBeenCalled();
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    });

    it('quarantines organization-wide documents instead of writing NULL embeddings', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            systemId: null,
            system: null,
        }));

        await expect(processDocumentJob(job())).resolves.toMatchObject({
            chunksProcessed: 0,
            embeddingsCreated: 0,
        });

        expect(mockReadStorage).not.toHaveBeenCalled();
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    });

    it('ends an attempt as FAILED when its resolved facility became inactive before start', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            ragStatus: 'QUEUED',
        }));
        db.facility.findFirst.mockResolvedValue(null);

        await expect(processDocumentJob(job())).rejects.toThrow(
            'facility is inactive or unavailable',
        );

        expect(db.document.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: expect.objectContaining({
                id: 'document-1',
                ragAttemptToken: 'attempt-1',
                ragStatus: expect.objectContaining({
                    in: expect.arrayContaining(['QUEUED']),
                }),
            }),
            data: expect.objectContaining({ ragStatus: 'PROCESSING' }),
        }));
        expect(db.document.updateMany).toHaveBeenLastCalledWith({
            where: {
                id: 'document-1',
                ragAttemptToken: 'attempt-1',
                ragStatus: 'PROCESSING',
            },
            data: expect.objectContaining({
                ragStatus: 'FAILED',
                ragLastAttemptErrorCode: 'PROCESSING_FAILED',
                ragChunkCount: 0,
                ragIndexedAt: null,
            }),
        });
        expect(mockReadStorage).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
    });
});
