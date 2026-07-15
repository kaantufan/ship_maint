import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockGetTenantPrisma,
    mockExtractText,
    mockChunkText,
    mockGenerateEmbedding,
    mockGetSignedUrl,
} = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockExtractText: vi.fn().mockResolvedValue('canonical document text'),
    mockChunkText: vi.fn().mockReturnValue(['canonical chunk']),
    mockGenerateEmbedding: vi.fn().mockResolvedValue([0.1, 0.2]),
    mockGetSignedUrl: vi.fn().mockResolvedValue('https://storage.example/signed'),
}));

vi.mock('bullmq', () => ({
    Worker: class Worker {
        on() { return this; }
    },
}));
vi.mock('../queues', () => ({
    queueConnection: {},
    QUEUE_NAMES: { DOCUMENT_PROCESSING: 'document-processing' },
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../services/ai/documentProcessor', () => ({
    extractText: mockExtractText,
    chunkText: mockChunkText,
}));
vi.mock('../services/ai/embeddingService', () => ({
    generateEmbedding: mockGenerateEmbedding,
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
        document: { findFirst: vi.fn() },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-a' }) },
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked-row' }]),
        $executeRaw: vi.fn().mockResolvedValue(1),
        $transaction: vi.fn(),
    } as any;
    db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
    return db;
}

function job(overrides: Record<string, unknown> = {}) {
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
            ...overrides,
        },
        updateProgress: vi.fn().mockResolvedValue(undefined),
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
        ...overrides,
    };
}

describe('document worker facility containment', () => {
    let db: ReturnType<typeof database>;

    beforeEach(() => {
        vi.clearAllMocks();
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

    it('rejects a document whose resolved facility is inactive', async () => {
        db.document.findFirst.mockResolvedValue(canonicalDocument());
        db.facility.findFirst.mockResolvedValue(null);

        await expect(processDocumentJob(job())).rejects.toThrow(
            'facility is inactive or unavailable',
        );

        expect(mockGetSignedUrl).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
    });
});
