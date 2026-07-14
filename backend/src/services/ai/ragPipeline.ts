/**
 * RAG Pipeline Service
 *
 * Orchestrates the complete RAG (Retrieval-Augmented Generation) workflow:
 * 1. Document loading (PDF, TXT, DOCX)
 * 2. Text chunking with overlap
 * 3. Embedding generation and storage in pgvector
 * 4. Retrieval with similarity search
 * 5. Context assembly with citation tracking
 *
 * Uses LangChain.js for document processing and tenant-scoped Prisma
 * for secure vector storage.
 */

import { prisma } from '../../config/database';
import { getTenantPrisma } from '../../config/tenantPrisma';
import { loadDocument, DocumentLoaderError } from './documentLoader';
import {
    processDocuments,
    generateEmbedding,
    EmbeddedChunk,
    ChunkingOptions,
    ProgressCallback,
} from './embeddingService';
import { ErrorCode } from '../../utils/errors';
import logger from '../../config/logger';

/** Document processing result */
export interface ProcessedDocument {
    documentId: string;
    filename: string;
    chunksProcessed: number;
    storedChunks: number;
    processingTimeMs: number;
}

/** Vector search result with metadata */
export interface VectorSearchResult {
    id: string;
    content: string;
    similarity: number;
    metadata: {
        sourceDocument?: string;
        chunkIndex?: number;
        pageNumber?: number;
        [key: string]: unknown;
    };
}

/** RAG context assembled for LLM */
export interface RAGContext {
    content: string;
    sources: Array<{
        content: string;
        similarity: number;
        sourceDocument?: string;
        pageNumber?: number;
    }>;
    totalTokens: number;
}

/** Custom error for RAG pipeline failures */
export class RAGPipelineError extends Error {
    constructor(
        message: string,
        public readonly code: string = ErrorCode.SERVICE_UNAVAILABLE
    ) {
        super(message);
        this.name = 'RAGPipelineError';
    }
}

/** Options for the ingestion pipeline */
export interface IngestionOptions {
    chunking?: ChunkingOptions;
    onProgress?: ProgressCallback;
    facilityId: string;
    metadata?: Record<string, unknown>;
}

/** Maximum context length for LLM (rough estimate) */
const MAX_CONTEXT_LENGTH = 4000;

/**
 * Store embedded chunks in the vector database.
 *
 * Uses pgvector extension for similarity search.
 *
 * @param chunks - Embedded chunks to store
 * @param companyId - Tenant company ID
 * @param documentId - Parent document ID
 * @param facilityId - Required facility scope
 */
async function storeEmbeddings(
    chunks: EmbeddedChunk[],
    companyId: string,
    documentId: string,
    facilityId: string
): Promise<number> {
    if (chunks.length === 0) {
        return 0;
    }

    const db = getTenantPrisma(companyId);
    let stored = 0;

    try {
        // Use transaction for atomic insertion
        await db.$transaction(async (tx) => {
            for (const chunk of chunks) {
                const vectorString = `[${chunk.embedding.join(',')}]`;

                await tx.$executeRaw`
                    INSERT INTO document_embeddings (
                        id, content, embedding, metadata, "documentId", "companyId", "facilityId", "createdAt"
                    ) VALUES (
                        gen_random_uuid(),
                        ${chunk.content},
                        ${vectorString}::vector,
                        ${JSON.stringify({
                            ...chunk.metadata,
                            sourceDocument: chunk.metadata.sourceDocument,
                            chunkIndex: chunk.metadata.chunkIndex,
                        })},
                        ${documentId},
                        ${companyId},
                        ${facilityId},
                        NOW()
                    )
                `;
                stored++;
            }
        });

        logger.info('Embeddings stored successfully', {
            companyId,
            documentId,
            storedCount: stored,
            facilityId,
        });

        return stored;
    } catch (error) {
        logger.error('Failed to store embeddings', {
            companyId,
            documentId,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new RAGPipelineError(
            `Failed to store embeddings: ${error instanceof Error ? error.message : String(error)}`,
            ErrorCode.DATABASE_ERROR
        );
    }
}

/**
 * Delete existing embeddings for a document.
 *
 * @param companyId - Tenant company ID
 * @param documentId - Document ID to clear
 */
export async function clearDocumentEmbeddings(
    companyId: string,
    documentId: string
): Promise<number> {
    const db = getTenantPrisma(companyId);

    try {
        const result = await db.$executeRaw`
            DELETE FROM document_embeddings
            WHERE "documentId" = ${documentId}
            AND "companyId" = ${companyId}
        `;

        logger.info('Cleared existing embeddings', {
            companyId,
            documentId,
            deletedCount: result,
        });

        return result;
    } catch (error) {
        logger.error('Failed to clear embeddings', {
            companyId,
            documentId,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new RAGPipelineError(
            `Failed to clear embeddings: ${error instanceof Error ? error.message : String(error)}`,
            ErrorCode.DATABASE_ERROR
        );
    }
}

/**
 * Ingest a document into the RAG system.
 *
 * Complete pipeline: load → chunk → embed → store.
 *
 * @param filePath - Path to the document file
 * @param documentId - Document record ID
 * @param companyId - Tenant company ID
 * @param options - Ingestion options
 * @returns Processing result
 */
export async function ingestDocument(
    filePath: string,
    documentId: string,
    companyId: string,
    options: IngestionOptions
): Promise<ProcessedDocument> {
    const startTime = Date.now();

    if (!options?.facilityId) {
        throw new RAGPipelineError(
            'facilityId is required for document ingestion',
            ErrorCode.VALIDATION_ERROR
        );
    }

    try {
        // Step 1: Load document
        logger.info('Starting document ingestion', {
            filePath,
            documentId,
            companyId,
        });

        const loadedDoc = await loadDocument(filePath);

        // Step 2: Clear existing embeddings (re-ingestion case)
        await clearDocumentEmbeddings(companyId, documentId);

        // Step 3: Process (chunk + embed)
        const embeddedChunks = await processDocuments(
            [{
                content: loadedDoc.content,
                sourceDocument: loadedDoc.metadata.filename,
                metadata: {
                    ...loadedDoc.metadata,
                    ...options.metadata,
                },
            }],
            options.chunking,
            options.onProgress
        );

        // Step 4: Store embeddings
        const stored = await storeEmbeddings(
            embeddedChunks,
            companyId,
            documentId,
            options.facilityId
        );

        const processingTime = Date.now() - startTime;

        logger.info('Document ingestion completed', {
            documentId,
            companyId,
            chunksProcessed: embeddedChunks.length,
            stored,
            processingTimeMs: processingTime,
        });

        return {
            documentId,
            filename: loadedDoc.metadata.filename,
            chunksProcessed: embeddedChunks.length,
            storedChunks: stored,
            processingTimeMs: processingTime,
        };
    } catch (error) {
        if (error instanceof DocumentLoaderError || error instanceof RAGPipelineError) {
            throw error;
        }

        logger.error('Document ingestion failed', {
            filePath,
            documentId,
            companyId,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new RAGPipelineError(
            `Document ingestion failed: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/**
 * Ingest text content directly (no file).
 *
 * Useful for ingesting generated content or external data.
 *
 * @param content - Text content to ingest
 * @param documentId - Document record ID
 * @param companyId - Tenant company ID
 * @param options - Ingestion options
 * @returns Processing result
 */
export async function ingestTextContent(
    content: string,
    documentId: string,
    companyId: string,
    options: IngestionOptions & { sourceName?: string }
): Promise<ProcessedDocument> {
    const startTime = Date.now();
    if (!options?.facilityId) {
        throw new RAGPipelineError(
            'facilityId is required for text ingestion',
            ErrorCode.VALIDATION_ERROR
        );
    }
    const sourceName = options.sourceName || 'text-content';

    try {
        logger.info('Starting text content ingestion', {
            documentId,
            companyId,
            contentLength: content.length,
        });

        // Clear existing embeddings
        await clearDocumentEmbeddings(companyId, documentId);

        // Process content
        const embeddedChunks = await processDocuments(
            [{
                content,
                sourceDocument: sourceName,
                metadata: options.metadata,
            }],
            options.chunking,
            options.onProgress
        );

        // Store embeddings
        const stored = await storeEmbeddings(
            embeddedChunks,
            companyId,
            documentId,
            options.facilityId
        );

        const processingTime = Date.now() - startTime;

        logger.info('Text content ingestion completed', {
            documentId,
            companyId,
            chunksProcessed: embeddedChunks.length,
            stored,
            processingTimeMs: processingTime,
        });

        return {
            documentId,
            filename: sourceName,
            chunksProcessed: embeddedChunks.length,
            storedChunks: stored,
            processingTimeMs: processingTime,
        };
    } catch (error) {
        logger.error('Text content ingestion failed', {
            documentId,
            companyId,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new RAGPipelineError(
            `Text content ingestion failed: ${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/**
 * Search for relevant documents using semantic similarity.
 *
 * @param query - Search query
 * @param companyId - Tenant company ID
 * @param options - Search options
 * @returns Search results ordered by similarity
 */
export async function searchVectors(
    query: string,
    companyId: string,
    options: {
        facilityId: string;
        topK?: number;
        similarityThreshold?: number;
        documentIds?: string[];
    }
): Promise<VectorSearchResult[]> {
    const {
        topK = 5,
        similarityThreshold = 0.5,
        facilityId,
        documentIds,
    } = options;

    try {
        // Generate query embedding
        const embedding = await generateEmbedding(query);
        const vectorString = `[${embedding.join(',')}]`;

        // Build query with optional filters
        // Param positions: $1=vector, $2=companyId, $3=topK, then filters extend
        let filterClause = '';
        const params: (string | number | string[] | null)[] = [
            vectorString,  // $1
            companyId,     // $2
            topK,          // $3 -- LIMIT references this
        ];

        // Facility isolation is mandatory for every vector query. NULL legacy
        // rows are quarantined by reconciliation and never enter a result set.
        params.push(facilityId);
        filterClause += ` AND "facilityId" = $${params.length}`;

        // Document filter (push first, then reference post-push index)
        if (documentIds && documentIds.length > 0) {
            params.push(documentIds);
            filterClause += ` AND "documentId" = ANY($${params.length}::uuid[])`;
        }

        const results = await prisma.$queryRawUnsafe<
            Array<{
                id: string;
                content: string;
                metadata: string;
                similarity: number;
            }>
        >(
            `SELECT
                id,
                content,
                metadata::text as metadata,
                1 - (embedding <=> $1::vector) as similarity
            FROM document_embeddings
            WHERE "companyId" = $2
                AND embedding IS NOT NULL
                ${filterClause}
            ORDER BY embedding <=> $1::vector
            LIMIT $3`,
            ...params
        );

        // Parse and filter results
        return results
            .filter(r => r.similarity >= similarityThreshold)
            .map(r => ({
                id: r.id,
                content: r.content,
                similarity: r.similarity,
                metadata: JSON.parse(r.metadata || '{}'),
            }));
    } catch (error) {
        logger.error('Vector search failed', {
            companyId,
            query: query.substring(0, 100),
            error: error instanceof Error ? error.message : String(error),
        });
        throw new RAGPipelineError(
            `Vector search failed: ${error instanceof Error ? error.message : String(error)}`,
            ErrorCode.DATABASE_ERROR
        );
    }
}

/**
 * Assemble context from search results for LLM consumption.
 *
 * - Combines chunks with separators
 * - Truncates to fit context window
 * - Tracks source citations
 *
 * @param results - Vector search results
 * @param maxLength - Maximum context length
 * @returns Assembled context
 */
export function assembleContext(
    results: VectorSearchResult[],
    maxLength: number = MAX_CONTEXT_LENGTH
): RAGContext {
    if (results.length === 0) {
        return {
            content: '',
            sources: [],
            totalTokens: 0,
        };
    }

    const sources: RAGContext['sources'] = results.map(r => ({
        content: r.content,
        similarity: r.similarity,
        sourceDocument: r.metadata.sourceDocument,
        pageNumber: r.metadata.pageNumber,
    }));

    // Build context string with source markers
    const contextParts: string[] = [];
    let currentLength = 0;

    for (let i = 0; i < results.length; i++) {
        const result = results[i];
        const part = `[Source ${i + 1}${result.metadata.pageNumber ? ` (Page ${result.metadata.pageNumber})` : ''}]\n${result.content}`;

        if (currentLength + part.length > maxLength) {
            // Truncate last chunk if needed
            const remainingSpace = maxLength - currentLength - 4; // Account for "\n\n"
            if (remainingSpace > 100) {
                contextParts.push(part.substring(0, remainingSpace) + '...');
            }
            break;
        }

        contextParts.push(part);
        currentLength += part.length + 2; // Account for "\n\n"
    }

    const content = contextParts.join('\n\n');

    // Rough token estimate (4 chars per token is a common heuristic)
    const totalTokens = Math.ceil(content.length / 4);

    return {
        content,
        sources,
        totalTokens,
    };
}

/**
 * Complete RAG retrieval: search + assemble.
 *
 * @param query - User query
 * @param companyId - Tenant company ID
 * @param options - Search and assembly options
 * @returns Assembled context ready for LLM
 */
export async function retrieveContext(
    query: string,
    companyId: string,
    options: {
        facilityId: string;
        topK?: number;
        similarityThreshold?: number;
        maxContextLength?: number;
    }
): Promise<RAGContext> {
    const results = await searchVectors(query, companyId, options);
    return assembleContext(results, options.maxContextLength);
}

/**
 * Get all document embeddings for a company.
 *
 * @param companyId - Tenant company ID
 * @param facilityId - Optional facility filter
 * @returns List of document IDs with chunk counts
 */
export async function getDocumentEmbeddingStats(
    companyId: string,
    facilityId: string
): Promise<Array<{ documentId: string; chunkCount: number; lastUpdated: Date }>> {
    try {
        if (!facilityId) {
            throw new RAGPipelineError(
                'facilityId is required for embedding stats',
                ErrorCode.VALIDATION_ERROR
            );
        }
        const params = [companyId, facilityId];

        const results = await prisma.$queryRawUnsafe<
            Array<{ document_id: string; chunk_count: number; last_updated: Date }>
        >(
            `SELECT
                "documentId" AS document_id,
                COUNT(*) as chunk_count,
                MAX("createdAt") as last_updated
            FROM document_embeddings
            WHERE "companyId" = $1
            AND "facilityId" = $2
            GROUP BY "documentId"
            ORDER BY last_updated DESC`,
            ...params
        );

        return results.map(r => ({
            documentId: r.document_id,
            chunkCount: Number(r.chunk_count),
            lastUpdated: r.last_updated,
        }));
    } catch (error) {
        logger.error('Failed to get embedding stats', {
            companyId,
            error: error instanceof Error ? error.message : String(error),
        });
        throw new RAGPipelineError(
            `Failed to get stats: ${error instanceof Error ? error.message : String(error)}`,
            ErrorCode.DATABASE_ERROR
        );
    }
}

/**
 * Delete all embeddings for a specific document.
 *
 * @param companyId - Tenant company ID
 * @param documentId - Document ID to delete
 */
export async function deleteDocumentEmbeddings(
    companyId: string,
    documentId: string
): Promise<void> {
    await clearDocumentEmbeddings(companyId, documentId);
}
