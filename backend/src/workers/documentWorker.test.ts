import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockGetTenantPrisma,
    mockExtractText,
    mockChunkText,
    mockGenerateEmbedding,
    mockGetSignedUrl,
    mockAssertAiQuotaAvailable,
    mockLogAiCost,
} = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockExtractText: vi.fn().mockResolvedValue('canonical document text'),
    mockChunkText: vi.fn().mockReturnValue(['canonical chunk']),
    mockGenerateEmbedding: vi.fn().mockResolvedValue([0.1, 0.2]),
    mockGetSignedUrl: vi.fn().mockResolvedValue('https://storage.example/signed'),
    mockAssertAiQuotaAvailable: vi.fn().mockResolvedValue(null),
    mockLogAiCost: vi.fn().mockResolvedValue(undefined),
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
    extractText: mockExtractText,
    chunkText: mockChunkText,
}));
vi.mock('../services/ai/embeddingService', () => ({
    generateEmbedding: mockGenerateEmbedding,
}));
vi.mock('../services/ai/quotaService', () => ({
    assertAiQuotaAvailable: mockAssertAiQuotaAvailable,
}));
vi.mock('../services/ai/costTracker', () => ({
    estimateCost: vi.fn().mockReturnValue(0.001),
    logAiCost: mockLogAiCost,
}));
vi.mock('../config/aiConfig', () => ({
    getModelInfo: vi.fn().mockReturnValue({
        provider: 'openai',
        embeddingModel: 'text-embedding-3-small',
        chatModel: 'gpt-4o-mini',
        dimensions: 1536,
    }),
}));
vi.mock('../services/storageService', () => ({
    getStorageService: () => ({ getSignedUrl: mockGetSignedUrl }),
}));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('./workerConfig', () => ({ getWorkerConcurrency: () => 1 }));
vi.mock('fs', () => ({
    default: { existsSync: vi.fn().mockReturnValue(false), readFileSync: vi.fn() },
}));

import { processDocumentJob } from './documentWorker';

function database() {
    const db = {
        document: {
            findFirst: vi.fn(),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-a' }) },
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
        mockAssertAiQuotaAvailable.mockResolvedValue(null);
        mockLogAiCost.mockResolvedValue(undefined);
        db = database();
        mockGetTenantPrisma.mockReturnValue(db);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            statusText: 'OK',
            arrayBuffer: async () => Buffer.from('document bytes'),
        }));
    });

    it('ignores stale queue scope and file fields in favor of the canonical DB row', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());

        const result = await processDocumentJob(job());

        expect(result.embeddingsCreated).toBe(1);
        expect(mockGetSignedUrl).toHaveBeenCalledWith(
            'company-1/documents/canonical.txt',
            300,
        );
        expect(mockExtractText).toHaveBeenCalledWith(expect.any(Buffer), 'text/plain');
        const insertArgs = db.$executeRaw.mock.calls[1];
        expect(insertArgs).toContain('facility-a');
        expect(insertArgs).not.toContain('facility-forged');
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

    it('re-resolves the facility after slow embedding work before the atomic write', async () => {
        let releaseEmbedding!: (embedding: number[]) => void;
        let embeddingStarted!: () => void;
        const started = new Promise<void>((resolve) => { embeddingStarted = resolve; });
        const deferredEmbedding = new Promise<number[]>((resolve) => {
            releaseEmbedding = resolve;
        });
        mockGenerateEmbedding.mockImplementationOnce(async () => {
            embeddingStarted();
            return deferredEmbedding;
        });

        let currentDocument = canonicalDocument();
        db.document.findFirst.mockImplementation(async () => currentDocument);

        const processing = processDocumentJob(job());
        await started;
        currentDocument = canonicalDocument({
            system: { id: 'system-a', name: 'System A', facilityId: 'facility-b' },
        });
        releaseEmbedding([0.4, 0.5]);

        await processing;

        const insertArgs = db.$executeRaw.mock.calls[1];
        expect(insertArgs).toContain('facility-b');
        expect(insertArgs).not.toContain('facility-a');
    });

    it('keeps the previous index intact when any external chunk embedding fails', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockChunkText.mockReturnValueOnce(['chunk one', 'chunk two']);
        mockGenerateEmbedding
            .mockResolvedValueOnce([0.1, 0.2])
            .mockRejectedValueOnce(new Error('provider unavailable'));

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
        mockExtractText.mockResolvedValueOnce('');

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
        mockGenerateEmbedding.mockRejectedValueOnce(new Error('provider unavailable'));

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
        mockGenerateEmbedding.mockRejectedValueOnce(new Error('transient provider error'));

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
        mockGenerateEmbedding.mockRejectedValueOnce(new Error('provider unavailable'));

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
        expect(mockGetSignedUrl).not.toHaveBeenCalled();
        expect(mockGenerateEmbedding).not.toHaveBeenCalled();
        expect(mockAssertAiQuotaAvailable).not.toHaveBeenCalled();
    });

    it('commits replacement embeddings and READY counters in one transaction', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        mockChunkText.mockReturnValueOnce(['one', 'two']);
        mockGenerateEmbedding
            .mockResolvedValueOnce([0.1, 0.2])
            .mockResolvedValueOnce([0.3, 0.4]);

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

    it('fails closed before download when a linked parent cannot resolve', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            systemId: 'missing-system',
            system: null,
        }));

        await expect(processDocumentJob(job())).rejects.toThrow(
            'has no verifiable facility scope',
        );

        expect(mockGetSignedUrl).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
    });

    it('rejects organization-wide documents instead of writing NULL embeddings', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument({
            systemId: null,
            system: null,
        }));

        await expect(processDocumentJob(job())).rejects.toThrow(
            'has no verifiable facility scope',
        );

        expect(mockGetSignedUrl).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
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
        expect(mockGetSignedUrl).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
    });
});
