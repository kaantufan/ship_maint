import { Worker, Job } from 'bullmq';
import { Prisma } from '@prisma/client';
import fs from 'fs';
import { queueConnection, DocumentJobData, QUEUE_NAMES } from '../queues';
import { getTenantPrisma } from '../config/tenantPrisma';
import { extractText, chunkText } from '../services/ai/documentProcessor';
import { generateEmbedding } from '../services/ai/embeddingService';
import { assertAiQuotaAvailable, type AiQuotaReservation } from '../services/ai/quotaService';
import { estimateCost, logAiCost } from '../services/ai/costTracker';
import { getModelInfo } from '../config/aiConfig';
import { getStorageService } from '../services/storageService';
import logger from '../config/logger';
import { getWorkerConcurrency } from './workerConfig';
import {
    DOCUMENT_FACILITY_INCLUDE,
    resolveDocumentFacilityScope,
} from '../services/facilityScopeService';

// Worker configuration
const WORKER_CONFIG = {
    concurrency: getWorkerConcurrency('document'),
    limiter: {
        max: parseInt(process.env.DOCUMENT_WORKER_RATE_MAX || '10', 10),
        duration: parseInt(process.env.DOCUMENT_WORKER_RATE_DURATION || '60000', 10), // per minute
    },
};

// Supported file types for processing
const SUPPORTED_FILE_TYPES = [
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/html',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

interface DocumentProcessingResult {
    success: boolean;
    documentId: string;
    chunksProcessed: number;
    embeddingsCreated: number;
    processingTimeMs: number;
    error?: string;
}

/**
 * Download file from storage to local temp directory for processing
 */
async function downloadFile(filePath: string): Promise<Buffer> {
    const storage = getStorageService();

    // Check if it's a local file path or storage key
    if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath);
    }

    // Try to get from storage service
    try {
        // For S3 storage, generate signed URL and download
        const signedUrl = await storage.getSignedUrl(filePath, 300);
        const response = await fetch(signedUrl);
        if (!response.ok) {
            throw new Error(`Failed to download: ${response.statusText}`);
        }
        return Buffer.from(await response.arrayBuffer());
    } catch (error) {
        logger.error('Failed to download file from storage', { filePath, error });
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
    tx: any,
    companyId: string,
    document: {
        systemId?: string | null;
        partId?: string | null;
        maintenanceRecordId?: string | null;
        workOrderId?: string | null;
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
}

/**
 * Main document processing handler
 */
async function processDocumentJob(job: Job<DocumentJobData>): Promise<DocumentProcessingResult> {
    const startTime = Date.now();
    const { documentId, companyId } = job.data;
    let quotaReservation: AiQuotaReservation | null = null;

    logger.info('Starting document processing', {
        jobId: job.id,
        documentId,
        companyId,
        queuedFileName: job.data.fileName,
        queuedFileType: job.data.fileType,
    });

    try {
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

        // Queue payloads are hints only. A delayed or forged job must never
        // override the current canonical document path/type/facility in DB.
        const filePath = document.filePath;
        const fileType = document.fileType;
        const fileName = document.title || document.fileName || 'untitled';

        // Check the canonical database file type only after resolving the row.
        if (!SUPPORTED_FILE_TYPES.includes(fileType)) {
            logger.warn('Unsupported file type for processing', { documentId, fileType });
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }

        // Download file content
        await job.updateProgress(10);
        const fileContent = await downloadFile(filePath);

        // Extract text based on file type
        await job.updateProgress(20);
        const extractedText = await extractText(fileContent, fileType);

        if (!extractedText || extractedText.trim().length === 0) {
            logger.warn('No text extracted from document', { documentId, fileType });
            return {
                success: true,
                documentId,
                chunksProcessed: 0,
                embeddingsCreated: 0,
                processingTimeMs: Date.now() - startTime,
            };
        }

        logger.info('Text extracted from document', {
            documentId,
            textLength: extractedText.length,
        });

        // Chunk the document
        await job.updateProgress(30);
        const chunks = chunkText(extractedText, {
            targetSize: 800,
            overlap: 120,
        });

        logger.info('Document chunked', {
            documentId,
            chunkCount: chunks.length,
        });

        // The worker is the execution authority for async embeddings. Reserve
        // quota immediately before the first provider call so queued jobs,
        // retries, and jobs created outside the HTTP route cannot bypass the
        // same hard-stop policy as chat and streaming requests.
        const embeddingTokens = chunks.reduce((total, chunk) => total + Math.max(1, Math.ceil(chunk.length / 4)), 0);
        const modelInfo = getModelInfo();
        quotaReservation = await assertAiQuotaAvailable(
            companyId,
            job.data.uploadedById,
            embeddingTokens,
            estimateCost(modelInfo.provider, modelInfo.embeddingModel, embeddingTokens, 0),
        );

        // Generate every external embedding before opening the final DB
        // transaction. A partial provider failure leaves the prior index intact.
        const metadata = {
            fileName,
            fileType,
            totalChunks: chunks.length,
            processedAt: new Date().toISOString(),
        };

        const preparedEmbeddings: PreparedEmbedding[] = [];
        for (let i = 0; i < chunks.length; i++) {
            const progress = 30 + Math.floor(((i + 1) / chunks.length) * 60); // 30% to 90%
            await job.updateProgress(progress);
            const embedding = await generateEmbedding(chunks[i]);
            preparedEmbeddings.push({
                content: chunks[i],
                chunkIndex: i,
                vectorString: `[${embedding.join(',')}]`,
                metadata: { ...metadata, chunkIndex: i },
            });

            // Add small delay to prevent overwhelming the embedding service
            if (i < chunks.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }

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
            const currentScope = resolveDocumentFacilityScope(currentDocument);
            if (currentScope.kind !== 'facility') {
                throw new Error(`Document ${documentId} has no verifiable facility scope`);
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
                        ${JSON.stringify(prepared.metadata)}::jsonb,
                        ${companyId},
                        ${currentScope.facilityId},
                        NOW()
                    )
                `;
            }

            return currentScope.facilityId;
        });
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

        logger.error('Document processing failed', {
            jobId: job.id,
            documentId,
            error: errorMessage,
            processingTimeMs,
        });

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
export { processDocumentJob, WORKER_CONFIG, SUPPORTED_FILE_TYPES };
