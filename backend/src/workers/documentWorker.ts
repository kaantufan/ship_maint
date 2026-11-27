import { Worker, Job } from 'bullmq';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
    queueConnection,
    DocumentJobData,
    QUEUE_NAMES,
} from '../queues';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    DocumentExtractionError,
    DOCUMENT_EXTRACTION_ERROR_CODES,
    processDocument,
} from '../services/ai/documentProcessor';
import { embedChunks } from '../services/ai/embeddingService';
import { assertAiQuotaAvailable, type AiQuotaReservation } from '../services/ai/quotaService';
import { estimateCost, logAiCost } from '../services/ai/costTracker';
import { estimateProviderTextTokenUpperBound } from '../services/ai/promptBudget';
import { getModelInfo, isAIRuntimeEnabled } from '../config/aiConfig';
import {
    assertTenantOwnedStorageKey,
    getStorageService,
    StorageObjectTooLargeError,
} from '../services/storageService';
import logger from '../config/logger';
import { getWorkerConcurrency } from './workerConfig';
import {
    DOCUMENT_FACILITY_INCLUDE,
    resolveDocumentFacilityScope,
} from '../services/facilityScopeService';
import {
    DOCUMENT_RAG_ERROR_CODES,
    DOCUMENT_RAG_STATUS,
    isDocumentRagEligible,
} from '../services/ai/documentRagIndexState';
import { isDocumentMalwareResultTrusted } from '../services/documentMalwareTrust';
import {
    captureDocumentMalwareTrustSnapshot,
    invalidateDocumentContentHashMismatch,
} from '../services/documentMalwareScanService';

// Worker configuration
const WORKER_CONFIG = {
    concurrency: getWorkerConcurrency('document'),
    limiter: {
        max: parseInt(process.env.DOCUMENT_WORKER_RATE_MAX || '10', 10),
        duration: parseInt(process.env.DOCUMENT_WORKER_RATE_DURATION || '60000', 10), // per minute
    },
};
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

class DocumentProcessingError extends Error {
    constructor(readonly publicCode: string, message: string) {
        super(message);
        this.name = 'DocumentProcessingError';
    }
}

class StaleDocumentAttemptError extends Error {
    constructor() {
        super('Document indexing attempt was superseded');
        this.name = 'StaleDocumentAttemptError';
    }
}

class MalwareQuarantineError extends Error {
    constructor() {
        super('Document malware trust changed during indexing');
        this.name = 'MalwareQuarantineError';
    }
}

interface DocumentProcessingResult {
    success: boolean;
    documentId: string;
    chunksProcessed: number;
    embeddingsCreated: number;
    processingTimeMs: number;
    error?: string;
}

const RAG_MALWARE_QUARANTINE_DATA = {
    ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
    ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED,
    ragAttemptToken: null,
    ragChunkCount: 0,
    ragPageCount: null,
    ragQueuedAt: null,
    ragStartedAt: null,
    ragIndexedAt: null,
} as const;

async function quarantineUntrustedDocumentRag(
    db: ReturnType<typeof getTenantPrisma>,
    companyId: string,
    documentId: string,
): Promise<boolean> {
    return db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id" FROM "documents"
            WHERE "id" = ${documentId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
        if (locked.length !== 1) return true;
        const current = await tx.document.findFirst({
            where: { id: documentId },
            include: DOCUMENT_FACILITY_INCLUDE,
        });
        if (!current || isDocumentMalwareResultTrusted(current)) return false;
        await tx.$executeRaw`
            DELETE FROM document_embeddings
            WHERE "documentId" = ${documentId} AND "companyId" = ${companyId}
        `;
        await tx.document.updateMany({
            where: { id: documentId },
            data: RAG_MALWARE_QUARANTINE_DATA,
        });
        return true;
    });
}

/**
 * Read the canonical object-storage key into a bounded processing buffer.
 */
async function downloadFile(filePath: string, companyId: string): Promise<Buffer> {
    const storage = getStorageService();

    try {
        assertTenantOwnedStorageKey(companyId, filePath);
        return await storage.read(filePath, MAX_DOCUMENT_BYTES);
    } catch (error) {
        if (error instanceof StorageObjectTooLargeError) throw error;
        logger.error('Failed to download file from storage', { error });
        throw new Error(`Failed to download file: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
}

type PreparedEmbedding = {
    content: string;
    chunkIndex: number;
    vectorString: string;
    metadata: Record<string, unknown>;
};

async function lockDocumentParents(
    tx: Pick<ReturnType<typeof getTenantPrisma>, '$queryRaw'>,
    companyId: string,
    document: {
        systemId?: string | null;
        partId?: string | null;
        maintenanceRecordId?: string | null;
        workOrderId?: string | null;
        certificateId?: string | null;
    }
): Promise<void> {
    if (document.systemId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "systems"
            WHERE "id" = ${document.systemId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
    if (document.partId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "parts"
            WHERE "id" = ${document.partId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
    if (document.maintenanceRecordId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "maintenance_records"
            WHERE "id" = ${document.maintenanceRecordId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
    if (document.workOrderId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "work_orders"
            WHERE "id" = ${document.workOrderId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
    if (document.certificateId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "certificates"
            WHERE "id" = ${document.certificateId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
}

async function recordProcessingFailure(
    companyId: string,
    documentId: string,
    attemptToken: string,
    publicCode: string,
): Promise<void> {
    const db = getTenantPrisma(companyId);
    const current = await db.document.findFirst({
        where: {
            id: documentId,
            ragAttemptToken: attemptToken,
            ragStatus: DOCUMENT_RAG_STATUS.PROCESSING,
        },
        select: {
            ragChunkCount: true,
            ragIndexedAt: true,
        },
    });
    if (!current) return;

    const hasUsableIndex = current.ragChunkCount > 0 && current.ragIndexedAt !== null;
    await db.document.updateMany({
        where: {
            id: documentId,
            ragAttemptToken: attemptToken,
            ragStatus: DOCUMENT_RAG_STATUS.PROCESSING,
        },
        data: {
            ragStatus: hasUsableIndex
                ? DOCUMENT_RAG_STATUS.READY
                : DOCUMENT_RAG_STATUS.FAILED,
            ragLastAttemptErrorCode: publicCode,
            ragStartedAt: null,
            ...(hasUsableIndex
                ? {}
                : {
                    ragChunkCount: 0,
                    ragPageCount: null,
                    ragIndexedAt: null,
                }),
        },
    });
}

/**
 * Main document processing handler
 */
async function processDocumentJob(job: Job<DocumentJobData>): Promise<DocumentProcessingResult> {
    const startTime = Date.now();
    const { documentId, companyId } = job.data;
    const attemptToken = job.data.ragAttemptToken;
    let quotaReservation: AiQuotaReservation | null = null;

    logger.info('Starting document processing', {
        jobId: job.id,
        documentId,
        companyId,
        queuedFileName: job.data.fileName,
        queuedFileType: job.data.fileType,
    });

    try {
        if (!attemptToken) {
            logger.warn('Ignoring legacy or malformed document job without durable attempt token', {
                jobId: job.id,
                documentId,
                companyId,
            });
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Get tenant-scoped database
        const db = getTenantPrisma(companyId);

        // Verify document exists and belongs to tenant
        const document = await db.document.findFirst({
            where: { id: documentId },
            include: DOCUMENT_FACILITY_INCLUDE,
        });

        if (!document) {
            throw new Error(`Document ${documentId} not found or access denied`);
        }

        if (!isDocumentMalwareResultTrusted(document)) {
            const quarantined = await quarantineUntrustedDocumentRag(db, companyId, documentId);
            if (!quarantined) throw new StaleDocumentAttemptError();
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }
        const malwareTrustSnapshot = captureDocumentMalwareTrustSnapshot(document);
        if (!malwareTrustSnapshot) {
            throw new MalwareQuarantineError();
        }
        const canonicalContentSha256 = malwareTrustSnapshot.contentSha256;

        // A disabled paid-provider runtime is an intentional terminal state,
        // not a retryable provider failure. Drain any pre-existing BullMQ job
        // before touching object storage or an embedding provider, while
        // preserving a previously usable index if one exists.
        if (!isAIRuntimeEnabled()) {
            const hasUsableIndex = document.ragChunkCount > 0
                && document.ragIndexedAt !== null;
            await db.document.updateMany({
                where: {
                    id: documentId,
                    ragAttemptToken: attemptToken,
                    ragStatus: {
                        in: [
                            DOCUMENT_RAG_STATUS.QUEUED,
                            DOCUMENT_RAG_STATUS.PROCESSING,
                            DOCUMENT_RAG_STATUS.FAILED,
                        ],
                    },
                },
                data: {
                    ragStatus: hasUsableIndex
                        ? DOCUMENT_RAG_STATUS.READY
                        : DOCUMENT_RAG_STATUS.NOT_INDEXED,
                    ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.AI_RUNTIME_DISABLED,
                    ragAttemptToken: null,
                    ragQueuedAt: null,
                    ragStartedAt: null,
                    ...(hasUsableIndex
                        ? {}
                        : {
                            ragChunkCount: 0,
                            ragPageCount: null,
                            ragIndexedAt: null,
                        }),
                },
            });
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Queue payloads are hints only. A delayed or forged job must never
        // override the current canonical document path/type/facility in DB.
        const filePath = document.filePath;
        const fileType = document.fileType;
        const sourceDocument = document.title || document.fileName;

        // Check the canonical database file type only after resolving the row.
        if (!isDocumentRagEligible(document.fileName, fileType)) {
            logger.warn('Unsupported file type for processing', { documentId, fileType });
            const hasUsableIndex = document.ragChunkCount > 0
                && document.ragIndexedAt !== null;
            await db.document.updateMany({
                where: {
                    id: documentId,
                    ragAttemptToken: attemptToken,
                    ragStatus: {
                        in: [
                            DOCUMENT_RAG_STATUS.QUEUED,
                            DOCUMENT_RAG_STATUS.PROCESSING,
                            DOCUMENT_RAG_STATUS.FAILED,
                        ],
                    },
                },
                data: {
                    ragStatus: hasUsableIndex
                        ? DOCUMENT_RAG_STATUS.READY
                        : DOCUMENT_RAG_STATUS.NOT_INDEXED,
                    ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
                    ragStartedAt: null,
                },
            });
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Claim the durable attempt before scope validation. A metadata move
        // that already invalidated this attempt changes its status away from
        // the active set, so the CAS below safely no-ops. Conversely, an
        // inactive facility discovered after a successful claim can now be
        // persisted as a terminal FAILED state instead of remaining QUEUED
        // until every stale-retry window expires.
        const processingStartedAt = new Date();
        const processingTransition = await db.document.updateMany({
            where: {
                id: documentId,
                ragAttemptToken: attemptToken,
                malwareScanStatus: 'CLEAN',
                malwareScanErrorCode: null,
                contentSha256: document.contentSha256,
                scannedSha256: document.contentSha256,
                scanFacilityId: document.scanFacilityId,
                malwareScannedAt: document.malwareScannedAt,
                malwareScannerEngine: document.malwareScannerEngine,
                malwareScannerVersion: document.malwareScannerVersion,
                malwareSignatureVersion: document.malwareSignatureVersion,
                malwareScanFindingName: null,
                ragStatus: {
                    in: [
                        DOCUMENT_RAG_STATUS.QUEUED,
                        DOCUMENT_RAG_STATUS.PROCESSING,
                        // Queue acknowledgement can fail after Redis accepted
                        // the job; the matching token may recover that state.
                        DOCUMENT_RAG_STATUS.FAILED,
                    ],
                },
            },
            data: {
                ragStatus: DOCUMENT_RAG_STATUS.PROCESSING,
                ragStartedAt: processingStartedAt,
                ragLastAttemptErrorCode: null,
            },
        });
        if (processingTransition.count === 0) {
            await quarantineUntrustedDocumentRag(db, companyId, documentId);
            logger.info('Ignoring stale document processing job', {
                jobId: job.id,
                documentId,
                companyId,
                ragAttemptToken: attemptToken,
            });
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }

        const scope = resolveDocumentFacilityScope(document);
        if (scope.kind !== 'facility') {
            throw new Error(`Document ${documentId} has no verifiable facility scope`);
        }

        // Ensure a stale job cannot embed content for an inactive/deleted
        // authorization parent. The tenant client supplies the company filter.
        const activeFacility = await db.facility.findFirst({
            where: { id: scope.facilityId, deletedAt: null, isActive: true },
            select: { id: true },
        });
        if (!activeFacility) {
            throw new Error(`Document ${documentId} facility is inactive or unavailable`);
        }

        // Download file content
        await job.updateProgress(10);
        let fileContent: Buffer;
        try {
            fileContent = await downloadFile(filePath, companyId);
        } catch (error) {
            if (!(error instanceof StorageObjectTooLargeError)) throw error;
            const quarantined = await invalidateDocumentContentHashMismatch({
                db,
                companyId,
                expected: malwareTrustSnapshot,
            });
            if (quarantined !== 'invalidated') throw new StaleDocumentAttemptError();
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }
        const downloadedSha256 = createHash('sha256').update(fileContent).digest('hex');
        if (downloadedSha256 !== canonicalContentSha256) {
            const quarantined = await invalidateDocumentContentHashMismatch({
                db,
                companyId,
                expected: malwareTrustSnapshot,
            });
            if (quarantined !== 'invalidated') throw new StaleDocumentAttemptError();
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Extract and chunk with physical-page provenance. Provider work is
        // deliberately kept outside the replacement transaction below.
        await job.updateProgress(20);
        const processedDocument = await processDocument(
            fileContent,
            fileType,
            {
                companyId,
                documentId,
                facilityId: scope.facilityId,
            },
            {
                targetSize: 800,
                overlap: 120,
            },
        );

        logger.info('Text extracted from document', {
            documentId,
            textLength: processedDocument.content.length,
            pageCount: processedDocument.pageCount,
        });

        await job.updateProgress(30);
        const chunks = processedDocument.chunks;

        logger.info('Document chunked', {
            documentId,
            chunkCount: chunks.length,
        });
        if (chunks.length === 0) {
            throw new DocumentProcessingError(
                DOCUMENT_RAG_ERROR_CODES.EXTRACTION_EMPTY,
                'No indexable chunks could be produced from the document',
            );
        }

        // The worker is the execution authority for async embeddings. Reserve
        // quota immediately before the first provider call so queued jobs,
        // retries, and jobs created outside the HTTP route cannot bypass the
        // same hard-stop policy as chat and streaming requests.
        const embeddingTokens = chunks.reduce(
            (total, chunk) => total + estimateProviderTextTokenUpperBound(chunk.content),
            0,
        );
        const modelInfo = getModelInfo();
        quotaReservation = await assertAiQuotaAvailable(
            companyId,
            job.data.uploadedById,
            embeddingTokens,
            estimateCost(modelInfo.provider, modelInfo.embeddingModel, embeddingTokens, 0),
        );

        // Generate every external embedding before opening the final DB
        // transaction. A partial provider failure leaves the prior index intact.
        const processedAt = new Date().toISOString();
        const canonicalChunks = chunks.map((chunk) => ({
            content: chunk.content,
            metadata: {
                ...chunk.metadata,
                sourceDocument,
                fileName: document.fileName,
                fileType: document.fileType,
                chunkIndex: chunk.chunkIndex,
                totalChunks: chunks.length,
                processedAt,
                ...(processedDocument.pageCount !== undefined
                    ? { pageCount: processedDocument.pageCount }
                    : {}),
            },
        }));
        const embeddedChunks = await embedChunks(canonicalChunks);
        await job.updateProgress(90);
        if (embeddedChunks.length !== canonicalChunks.length) {
            throw new Error('Embedding batch result did not preserve chunk cardinality');
        }
        const preparedEmbeddings: PreparedEmbedding[] = embeddedChunks.map((chunk, index) => {
            const chunkIndex = chunk.metadata.chunkIndex;
            if (chunkIndex !== index || !Array.isArray(chunk.embedding) || chunk.embedding.length === 0) {
                throw new Error('Embedding batch result did not preserve canonical chunk order');
            }
            return {
                content: chunk.content,
                chunkIndex,
                vectorString: `[${chunk.embedding.join(',')}]`,
                metadata: chunk.metadata,
            };
        });

        // Re-resolve under row locks only after slow extraction/embedding work.
        // Manual moves update the document row; work-order moves lock their
        // linked document rows first. This prevents a stale A-scope job from
        // committing after the document has moved to facility B.
        const committedFacilityId = await db.$transaction(async (tx) => {
            const lockedDocument = await tx.$queryRaw(Prisma.sql`
                SELECT "id" FROM "documents"
                WHERE "id" = ${documentId} AND "companyId" = ${companyId}
                FOR UPDATE
            `) as Array<{ id: string }>;
            if (lockedDocument.length === 0) {
                throw new Error(`Document ${documentId} not found or access denied`);
            }

            const parentIds = await tx.document.findFirst({
                where: { id: documentId },
                select: {
                    systemId: true,
                    partId: true,
                    maintenanceRecordId: true,
                    workOrderId: true,
                    certificateId: true,
                },
            });
            if (!parentIds) {
                throw new Error(`Document ${documentId} not found or access denied`);
            }
            await lockDocumentParents(tx, companyId, parentIds);

            const currentDocument = await tx.document.findFirst({
                where: { id: documentId },
                include: DOCUMENT_FACILITY_INCLUDE,
            });
            if (!currentDocument) {
                throw new Error(`Document ${documentId} not found or access denied`);
            }
            if (
                currentDocument.ragStatus !== DOCUMENT_RAG_STATUS.PROCESSING
                || currentDocument.ragAttemptToken !== attemptToken
            ) {
                throw new StaleDocumentAttemptError();
            }
            const currentScope = resolveDocumentFacilityScope(currentDocument);
            if (currentScope.kind !== 'facility') {
                throw new Error(`Document ${documentId} has no verifiable facility scope`);
            }
            if (
                !isDocumentMalwareResultTrusted(currentDocument)
                || currentDocument.contentSha256 !== document.contentSha256
                || currentDocument.filePath !== document.filePath
                || currentDocument.fileType !== document.fileType
                || currentScope.facilityId !== scope.facilityId
            ) {
                await tx.$executeRaw`
                    DELETE FROM document_embeddings
                    WHERE "documentId" = ${documentId} AND "companyId" = ${companyId}
                `;
                await tx.document.updateMany({
                    where: { id: documentId },
                    data: RAG_MALWARE_QUARANTINE_DATA,
                });
                return null;
            }

            const lockedFacility = await tx.$queryRaw(Prisma.sql`
                SELECT "id" FROM "facilities"
                WHERE "id" = ${currentScope.facilityId}
                  AND "companyId" = ${companyId}
                FOR UPDATE
            `) as Array<{ id: string }>;
            if (lockedFacility.length === 0) {
                throw new Error(`Document ${documentId} facility is inactive or unavailable`);
            }
            const currentFacility = await tx.facility.findFirst({
                where: {
                    id: currentScope.facilityId,
                    deletedAt: null,
                    isActive: true,
                },
                select: { id: true },
            });
            if (!currentFacility) {
                throw new Error(`Document ${documentId} facility is inactive or unavailable`);
            }

            await tx.$executeRaw`
                DELETE FROM document_embeddings
                WHERE "documentId" = ${documentId} AND "companyId" = ${companyId}
            `;

            for (const prepared of preparedEmbeddings) {
                await tx.$executeRaw`
                    INSERT INTO document_embeddings (
                        id,
                        "documentId",
                        "sourceKey",
                        "chunkIndex",
                        content,
                        embedding,
                        metadata,
                        "companyId",
                        "facilityId",
                        "createdAt"
                    ) VALUES (
                        gen_random_uuid(),
                        ${documentId},
                        ${`doc:${documentId}`},
                        ${prepared.chunkIndex},
                        ${prepared.content},
                        ${prepared.vectorString}::vector(1536),
                        ${JSON.stringify({
                            ...prepared.metadata,
                            companyId,
                            facilityId: currentScope.facilityId,
                        })}::jsonb,
                        ${companyId},
                        ${currentScope.facilityId},
                        NOW()
                    )
                `;
            }

            const indexedAt = new Date();
            await tx.document.update({
                where: { id: documentId },
                data: {
                    ragStatus: DOCUMENT_RAG_STATUS.READY,
                    ragLastAttemptErrorCode: null,
                    ragChunkCount: preparedEmbeddings.length,
                    ragPageCount: processedDocument.pageCount ?? null,
                    ragQueuedAt: null,
                    ragStartedAt: null,
                    ragIndexedAt: indexedAt,
                },
            });

            return currentScope.facilityId;
        });
        if (!committedFacilityId) throw new MalwareQuarantineError();
        const embeddingsCreated = preparedEmbeddings.length;

        await logAiCost({
            companyId,
            facilityId: committedFacilityId,
            userId: job.data.uploadedById,
            provider: modelInfo.provider,
            model: modelInfo.embeddingModel,
            operation: 'embedding',
            inputTokens: embeddingTokens,
            outputTokens: 0,
            durationMs: Date.now() - startTime,
            success: true,
        });

        // Update progress to complete
        await job.updateProgress(100);

        const processingTimeMs = Date.now() - startTime;

        logger.info('Document processing completed', {
            documentId,
            chunksProcessed: chunks.length,
            embeddingsCreated,
            facilityId: committedFacilityId,
            processingTimeMs,
        });

        return {
            success: true,
            documentId,
            chunksProcessed: chunks.length,
            embeddingsCreated,
            processingTimeMs,
        };

    } catch (error) {
        const processingTimeMs = Date.now() - startTime;
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        const publicCode = error instanceof DocumentProcessingError
            ? error.publicCode
            : error instanceof DocumentExtractionError
                ? error.code === DOCUMENT_EXTRACTION_ERROR_CODES.EMPTY_DOCUMENT
                    ? DOCUMENT_RAG_ERROR_CODES.EXTRACTION_EMPTY
                    : DOCUMENT_RAG_ERROR_CODES.PROCESSING_FAILED
                : DOCUMENT_RAG_ERROR_CODES.PROCESSING_FAILED;

        logger.error('Document processing failed', {
            jobId: job.id,
            documentId,
            error: errorMessage,
            processingTimeMs,
        });

        const maxAttempts = Math.max(1, job.opts.attempts ?? 1);
        const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
        if (
            !(error instanceof StaleDocumentAttemptError)
            && !(error instanceof MalwareQuarantineError)
            && isFinalAttempt
            && attemptToken
        ) {
            try {
                await recordProcessingFailure(companyId, documentId, attemptToken, publicCode);
            } catch (stateError) {
                logger.error('Failed to persist document processing failure state', {
                    documentId,
                    companyId,
                    publicCode,
                    error: stateError instanceof Error ? stateError.message : String(stateError),
                });
            }
        }

        throw error; // Re-throw for BullMQ retry handling
    } finally {
        await quotaReservation?.release();
    }
}

/**
 * Create and configure the document processing worker
 */
export function createDocumentWorker(): Worker<DocumentJobData> {
    const worker = new Worker<DocumentJobData>(
        QUEUE_NAMES.DOCUMENT_PROCESSING,
        processDocumentJob,
        {
            connection: queueConnection,
            concurrency: WORKER_CONFIG.concurrency,
            limiter: WORKER_CONFIG.limiter,
            autorun: false, // Will be started by worker index
        }
    );

    // Event handlers
    worker.on('completed', (job, result) => {
        logger.info('Document worker job completed', {
            jobId: job.id,
            documentId: job.data.documentId,
            result,
        });
    });

    worker.on('failed', (job, err) => {
        logger.error('Document worker job failed', {
            jobId: job?.id,
            documentId: job?.data.documentId,
            error: err.message,
            attempts: job?.attemptsMade,
        });
    });

    worker.on('error', (err) => {
        logger.error('Document worker error', { error: err.message });
    });

    worker.on('stalled', (jobId) => {
        logger.warn('Document job stalled', { jobId });
    });

    worker.on('progress', (job, progress) => {
        logger.debug('Document job progress', {
            jobId: job.id,
            documentId: job.data.documentId,
            progress,
        });
    });

    return worker;
}

// Export for testing
export { processDocumentJob, WORKER_CONFIG };
