/**
 * Embedding Service
 *
 * Handles document chunking with LangChain's RecursiveCharacterTextSplitter
 * and embedding generation with batch processing support.
 *
 * Includes progress tracking for large document processing.
 */

import { RecursiveCharacterTextSplitter } from 'langchain/text_splitter';
import type { Embeddings } from '@langchain/core/embeddings';
import type { Document as DocumentInterface } from '@langchain/core/documents';
import { createEmbeddingModel, withRateLimit, AIProviderError } from './aiProviderService';
import { getAIConfig } from '../../config/aiConfig';
import { ErrorCode } from '../../utils/errors';
import { classifyProviderEgress } from './providerEgressPolicy';
import logger from '../../config/logger';

/** A document chunk with its metadata */
export interface DocumentChunk {
    content: string;
    metadata: {
        chunkIndex: number;
        totalChunks: number;
        sourceDocument?: string;
        pageNumber?: number;
        [key: string]: unknown;
    };
}

/** A chunk with its embedding vector */
export interface EmbeddedChunk extends DocumentChunk {
    embedding: number[];
}

/** Progress callback for long-running operations */
export type ProgressCallback = (progress: {
    phase: 'chunking' | 'embedding' | 'storing';
    current: number;
    total: number;
    percentage: number;
}) => void;

/** Options for document chunking */
export interface ChunkingOptions {
    chunkSize?: number;
    chunkOverlap?: number;
    separators?: string[];
    keepSeparator?: boolean;
}

/** Custom error for embedding operations */
export class EmbeddingError extends Error {
    constructor(
        message: string,
        public readonly code: string = ErrorCode.SERVICE_UNAVAILABLE
    ) {
        super(message);
        this.name = 'EmbeddingError';
    }
}

/** Default chunking options */
const DEFAULT_CHUNKING_OPTIONS: ChunkingOptions = {
    chunkSize: 1000,
    chunkOverlap: 200,
    separators: ['\n\n', '\n', '. ', '! ', '? ', ' ', ''],
    keepSeparator: false,
};

/** Maximum batch size for embedding API calls */
const MAX_BATCH_SIZE = 100;

/** Delay between batches to avoid rate limits (ms) */
const BATCH_DELAY_MS = 100;

function prepareEmbeddingText(value: string): string {
    const classification = classifyProviderEgress(value);
    if (classification.decision === 'BLOCK') {
        logger.warn('Embedding provider egress blocked', {
            detectedClasses: classification.detectedClasses,
        });
        throw new EmbeddingError(
            'Content contains credential material that cannot be sent to an embedding provider',
            ErrorCode.VALIDATION_ERROR,
        );
    }
    return classification.payload;
}

function assertCombinedEmbeddingTexts(values: readonly string[]): void {
    // A credential can straddle chunk or batch boundaries. Classify the
    // boundary-free aggregate before any individual chunk leaves the process.
    const classification = classifyProviderEgress(values.join(''));
    if (classification.decision === 'BLOCK') {
        logger.warn('Combined embedding provider egress blocked', {
            detectedClasses: classification.detectedClasses,
        });
        throw new EmbeddingError(
            'Content contains credential material that cannot be sent to an embedding provider',
            ErrorCode.VALIDATION_ERROR,
        );
    }
}

/**
 * Create a text splitter with configured options.
 *
 * @param options - Chunking options
 * @returns Configured RecursiveCharacterTextSplitter
 */
function createTextSplitter(options: ChunkingOptions = {}): RecursiveCharacterTextSplitter {
    const config = getAIConfig();

    const chunkSize = options.chunkSize || config.embeddings.chunkSize;
    const chunkOverlap = options.chunkOverlap || config.embeddings.chunkOverlap;

    return new RecursiveCharacterTextSplitter({
        chunkSize,
        chunkOverlap,
        separators: options.separators || DEFAULT_CHUNKING_OPTIONS.separators,
        keepSeparator: options.keepSeparator ?? DEFAULT_CHUNKING_OPTIONS.keepSeparator,
    });
}

/**
 * Split document content into chunks.
 *
 * @param content - Document text content
 * @param sourceDocument - Source document identifier
 * @param options - Chunking options
 * @returns Array of document chunks
 */
export async function chunkDocument(
    content: string,
    sourceDocument?: string,
    options: ChunkingOptions = {}
): Promise<DocumentChunk[]> {
    if (!content || content.trim().length === 0) {
        return [];
    }

    try {
        const splitter = createTextSplitter(options);
        const docs = await splitter.createDocuments([content]);

        const chunks: DocumentChunk[] = docs.map((doc: DocumentInterface, index: number) => ({
            content: doc.pageContent,
            metadata: {
                chunkIndex: index,
                totalChunks: docs.length,
                sourceDocument,
                ...(doc.metadata || {}),
            },
        }));

        logger.info('Document chunked successfully', {
            sourceDocument,
            totalChunks: chunks.length,
            avgChunkSize: chunks.length > 0
                ? Math.round(chunks.reduce((sum, c) => sum + c.content.length, 0) / chunks.length)
                : 0,
        });

        return chunks;
    } catch (error) {
        logger.error('Document chunking failed', {
            sourceDocument,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new EmbeddingError(
            `Failed to chunk document: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/**
 * Split multiple documents into chunks.
 *
 * @param documents - Array of { content, sourceDocument }
 * @param options - Chunking options
 * @param onProgress - Optional progress callback
 * @returns Array of document chunks from all documents
 */
export async function chunkDocuments(
    documents: Array<{ content: string; sourceDocument: string; metadata?: Record<string, unknown> }>,
    options: ChunkingOptions = {},
    onProgress?: ProgressCallback
): Promise<DocumentChunk[]> {
    const allChunks: DocumentChunk[] = [];

    for (let i = 0; i < documents.length; i++) {
        const doc = documents[i];

        try {
            const chunks = await chunkDocument(doc.content, doc.sourceDocument, options);

            // Add document-specific metadata to each chunk
            const enrichedChunks = chunks.map(chunk => ({
                ...chunk,
                metadata: {
                    ...chunk.metadata,
                    ...doc.metadata,
                },
            }));

            allChunks.push(...enrichedChunks);

            onProgress?.({
                phase: 'chunking',
                current: i + 1,
                total: documents.length,
                percentage: Math.round(((i + 1) / documents.length) * 100),
            });
        } catch (error) {
            logger.error('Failed to chunk document, skipping', {
                sourceDocument: doc.sourceDocument,
                error: error instanceof Error ? error.message : String(error),
            });
            // Continue with other documents
        }
    }

    return allChunks;
}

/**
 * Generate embeddings for a batch of texts.
 *
 * @param texts - Array of text strings to embed
 * @param embeddingModel - Optional custom embedding model
 * @returns Array of embedding vectors
 */
export async function generateEmbeddingsBatch(
    texts: string[],
    embeddingModel?: Embeddings
): Promise<number[][]> {
    if (texts.length === 0) {
        return [];
    }

    const model = embeddingModel || createEmbeddingModel();

    try {
        // Filter out empty strings
        const nonEmptyTexts = texts.filter(t => t.trim().length > 0);
        assertCombinedEmbeddingTexts(nonEmptyTexts);
        const validTexts = nonEmptyTexts.map(prepareEmbeddingText);
        if (validTexts.length === 0) {
            return texts.map(() => []);
        }

        const embeddings = await withRateLimit(
            () => model.embedDocuments(validTexts),
            validTexts.length * 500 // Rough token estimate
        ) as number[][];

        // Map back to original order including empty strings
        let validIndex = 0;
        return texts.map(text => {
            if (text.trim().length === 0) {
                return new Array(getAIConfig().embeddings.dimensions).fill(0);
            }
            return embeddings[validIndex++];
        });
    } catch (error) {
        if (error instanceof AIProviderError || error instanceof EmbeddingError) {
            throw error;
        }

        logger.error('Batch embedding generation failed', {
            batchSize: texts.length,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new EmbeddingError(
            `Failed to generate embeddings: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/**
 * Generate embedding for a single text.
 *
 * @param text - Text to embed
 * @param embeddingModel - Optional custom embedding model
 * @returns Embedding vector
 */
export async function generateEmbedding(
    text: string,
    embeddingModel?: Embeddings
): Promise<number[]> {
    if (!text || text.trim().length === 0) {
        return new Array(getAIConfig().embeddings.dimensions).fill(0);
    }

    const model = embeddingModel || createEmbeddingModel();

    try {
        const providerText = prepareEmbeddingText(text);
        return await withRateLimit(
            () => model.embedQuery(providerText),
            providerText.length / 4 // Rough token estimate
        );
    } catch (error) {
        if (error instanceof AIProviderError || error instanceof EmbeddingError) {
            throw error;
        }

        logger.error('Single embedding generation failed', {
            textLength: text.length,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new EmbeddingError(
            `Failed to generate embedding: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/**
 * Embed document chunks with batching and progress tracking.
 *
 * @param chunks - Array of document chunks
 * @param onProgress - Optional progress callback
 * @param embeddingModel - Optional custom embedding model
 * @returns Array of embedded chunks
 */
export async function embedChunks(
    chunks: DocumentChunk[],
    onProgress?: ProgressCallback,
    embeddingModel?: Embeddings
): Promise<EmbeddedChunk[]> {
    if (chunks.length === 0) {
        return [];
    }

    const config = getAIConfig();
    const batchSize = Math.min(config.embeddings.batchSize, MAX_BATCH_SIZE);
    const model = embeddingModel || createEmbeddingModel();

    // This check covers secrets split across separate provider batches too.
    assertCombinedEmbeddingTexts(chunks.map((chunk) => chunk.content));

    const embeddedChunks: EmbeddedChunk[] = [];
    const totalBatches = Math.ceil(chunks.length / batchSize);

    logger.info('Starting chunk embedding', {
        totalChunks: chunks.length,
        batchSize,
        totalBatches,
    });

    for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
        const start = batchIndex * batchSize;
        const end = Math.min(start + batchSize, chunks.length);
        const batch = chunks.slice(start, end);

        try {
            const texts = batch.map(c => c.content);
            const embeddings = await generateEmbeddingsBatch(texts, model);

            // Combine chunks with their embeddings
            for (let i = 0; i < batch.length; i++) {
                embeddedChunks.push({
                    ...batch[i],
                    embedding: embeddings[i],
                });
            }

            onProgress?.({
                phase: 'embedding',
                current: end,
                total: chunks.length,
                percentage: Math.round((end / chunks.length) * 100),
            });

            // Add delay between batches to avoid rate limits
            if (batchIndex < totalBatches - 1) {
                await new Promise(resolve => setTimeout(resolve, BATCH_DELAY_MS));
            }
        } catch (error) {
            logger.error('Batch embedding failed', {
                batchIndex,
                batchSize: batch.length,
                error: error instanceof Error ? error.message : String(error),
            });
            throw error;
        }
    }

    logger.info('Chunk embedding completed', {
        totalChunks: embeddedChunks.length,
        dimensions: config.embeddings.dimensions,
    });

    return embeddedChunks;
}

/**
 * Process documents end-to-end: chunking + embedding.
 *
 * This is the main entry point for document processing.
 *
 * @param documents - Array of documents to process
 * @param options - Chunking options
 * @param onProgress - Progress callback
 * @returns Array of fully embedded chunks
 */
export async function processDocuments(
    documents: Array<{ content: string; sourceDocument: string; metadata?: Record<string, unknown> }>,
    options: ChunkingOptions = {},
    onProgress?: ProgressCallback
): Promise<EmbeddedChunk[]> {
    if (documents.length === 0) {
        return [];
    }

    const startTime = Date.now();

    // Phase 1: Chunking
    logger.info('Starting document processing', {
        documentCount: documents.length,
    });

    const chunks = await chunkDocuments(documents, options, onProgress);

    if (chunks.length === 0) {
        logger.warn('No chunks generated from documents');
        return [];
    }

    // Phase 2: Embedding
    const embeddedChunks = await embedChunks(chunks, onProgress);

    const duration = Date.now() - startTime;
    logger.info('Document processing completed', {
        documentCount: documents.length,
        chunksGenerated: chunks.length,
        chunksEmbedded: embeddedChunks.length,
        durationMs: duration,
    });

    return embeddedChunks;
}

/**
 * Re-embed existing chunks (useful for model changes).
 *
 * @param chunks - Existing chunks to re-embed
 * @param onProgress - Progress callback
 * @returns Re-embedded chunks
 */
export async function reembedChunks(
    chunks: DocumentChunk[],
    onProgress?: ProgressCallback
): Promise<EmbeddedChunk[]> {
    return embedChunks(chunks, onProgress);
}

/**
 * Get statistics about chunking for a document.
 *
 * @param content - Document content
 * @param options - Chunking options
 * @returns Chunking statistics
 */
export async function getChunkingStats(
    content: string,
    options: ChunkingOptions = {}
): Promise<{
    estimatedChunks: number;
    avgChunkSize: number;
    totalLength: number;
}> {
    const config = getAIConfig();
    const chunkSize = options.chunkSize || config.embeddings.chunkSize;
    const chunkOverlap = options.chunkOverlap || config.embeddings.chunkOverlap;

    const totalLength = content.length;
    const effectiveChunkSize = chunkSize - chunkOverlap;
    const estimatedChunks = Math.max(1, Math.ceil(totalLength / effectiveChunkSize));
    const avgChunkSize = Math.min(chunkSize, totalLength);

    return {
        estimatedChunks,
        avgChunkSize,
        totalLength,
    };
}
