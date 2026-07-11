import { Worker, Job } from 'bullmq';
import fs from 'fs';
import { queueConnection, DocumentJobData, QUEUE_NAMES } from '../queues';
import { getTenantPrisma } from '../config/tenantPrisma';
import { extractText, chunkText } from '../services/ai/documentProcessor';
import { generateEmbedding } from '../services/ai/embeddingService';
import { getStorageService } from '../services/storageService';
import logger from '../config/logger';
import { getWorkerConcurrency } from './workerConfig';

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

/**
 * Process a single chunk: generate embedding and save to database
 */
async function processChunk(
    chunkContent: string,
    chunkIndex: number,
    totalChunks: number,
    documentId: string,
    companyId: string,
    facilityId: string | undefined,
    metadata: Record<string, any>,
    db: ReturnType<typeof getTenantPrisma>
): Promise<boolean> {
    try {
        // Generate embedding
        const embedding = await generateEmbedding(chunkContent);

        // Save to database using raw query for pgvector
        const vectorString = `[${embedding.join(',')}]`;

        await db.$executeRaw`
            INSERT INTO document_embeddings (
                id,
                "documentId",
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
                ${chunkIndex},
                ${chunkContent},
                ${vectorString}::vector(1536),
                ${JSON.stringify(metadata)}::jsonb,
                ${companyId},
                ${facilityId || null},
                NOW()
            )
        `;

        return true;
    } catch (error) {
        logger.error('Failed to process chunk', {
            documentId,
            chunkIndex,
            totalChunks,
            error: error instanceof Error ? error.message : String(error),
        });
        return false;
    }
}

/**
 * Main document processing handler
 */
async function processDocumentJob(job: Job<DocumentJobData>): Promise<DocumentProcessingResult> {
    const startTime = Date.now();
    const { documentId, companyId, facilityId, filePath, fileType, fileName } = job.data;

    logger.info('Starting document processing', {
        jobId: job.id,
        documentId,
        companyId,
        fileName,
        fileType,
    });

    // Check if file type is supported
    if (!SUPPORTED_FILE_TYPES.includes(fileType)) {
        logger.warn('Unsupported file type for processing', { documentId, fileType });
        // Update document status but don't fail - just skip processing
        const db = getTenantPrisma(companyId);
        await db.document.update({
            where: { id: documentId },
            data: {
                // Could add a processingStatus field here if available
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

    try {
        // Get tenant-scoped database
        const db = getTenantPrisma(companyId);

        // Verify document exists and belongs to tenant
        const document = await db.document.findFirst({
            where: { id: documentId },
            select: { id: true, fileName: true, fileType: true },
        });

        if (!document) {
            throw new Error(`Document ${documentId} not found or access denied`);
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

        // Delete any existing embeddings for this document (re-processing)
        await db.$executeRaw`
            DELETE FROM document_embeddings
            WHERE "documentId" = ${documentId} AND "companyId" = ${companyId}
        `;

        // Process each chunk
        let embeddingsCreated = 0;
        const metadata = {
            fileName,
            fileType,
            totalChunks: chunks.length,
            processedAt: new Date().toISOString(),
        };

        for (let i = 0; i < chunks.length; i++) {
            const progress = 30 + Math.floor(((i + 1) / chunks.length) * 60); // 30% to 90%
            await job.updateProgress(progress);

            const success = await processChunk(
                chunks[i],
                i,
                chunks.length,
                documentId,
                companyId,
                facilityId,
                { ...metadata, chunkIndex: i },
                db
            );

            if (success) {
                embeddingsCreated++;
            }

            // Add small delay to prevent overwhelming the embedding service
            if (i < chunks.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }

        // Update progress to complete
        await job.updateProgress(100);

        const processingTimeMs = Date.now() - startTime;

        logger.info('Document processing completed', {
            documentId,
            chunksProcessed: chunks.length,
            embeddingsCreated,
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
