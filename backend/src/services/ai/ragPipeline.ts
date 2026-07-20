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

import { getTenantPrisma } from '../../config/tenantPrisma';
import { randomUUID } from 'node:crypto';
import { loadDocument, DocumentLoaderError } from './documentLoader';
import {
    processDocuments,
    generateEmbedding,
    EmbeddedChunk,
    ChunkingOptions,
    ProgressCallback,
} from './embeddingService';
import { ErrorCode } from '../../utils/errors';
import { getModelInfo } from '../../config/aiConfig';
import logger from '../../config/logger';
import {
    DOCUMENT_FACILITY_INCLUDE,
    resolveDocumentFacilityScope,
} from '../facilityScopeService';

/** Document processing result */
export interface ProcessedDocument {
    documentId: string | null;
    sourceKey: string;
    filename: string;
    chunksProcessed: number;
    storedChunks: number;
    processingTimeMs: number;
}

/** Vector search result with metadata */
export interface VectorSearchResult {
    id: string;
    sourceKey?: string | null;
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
    /** Stable manual source identity supplied by the caller when retrying. */
    sourceKey?: string;
}

/** Maximum context length for LLM (rough estimate) */
const MAX_CONTEXT_LENGTH = 4000;

/** Fixed pgvector dimension contract for the configured production embedding column. */
const EMBEDDING_DIMENSIONS = 1536;

/**
 * Enforce the active facility boundary at the service layer. HTTP routes and
 * workers also resolve this scope, but exported RAG functions must not trust a
 * caller-provided facility ID because they can be invoked by other backend
 * jobs without passing through those adapters.
 */
async function assertActiveFacility(
    db: ReturnType<typeof getTenantPrisma>,
    companyId: string,
    facilityId: string,
): Promise<void> {
    const facility = await db.facility.findFirst({
        where: { id: facilityId, companyId, isActive: true, deletedAt: null },
        select: { id: true },
    });
    if (!facility) {
        throw new RAGPipelineError(
            'facilityId must identify an active facility in the current tenant',
            ErrorCode.VALIDATION_ERROR,
        );
    }
}

async function assertCanonicalDocumentFacility(
    db: ReturnType<typeof getTenantPrisma>,
    companyId: string,
    documentId: string,
    facilityId: string,
): Promise<void> {
    const document = await db.document.findFirst({
        where: { id: documentId },
        include: DOCUMENT_FACILITY_INCLUDE,
    });
    if (!document) {
        throw new RAGPipelineError(
            'documentId must identify a document in the current tenant',
            ErrorCode.VALIDATION_ERROR,
        );
    }
    const scope = resolveDocumentFacilityScope(document);
    if (scope.kind !== 'facility' || scope.facilityId !== facilityId) {
        throw new RAGPipelineError(
            'facilityId must match the document canonical facility',
            ErrorCode.VALIDATION_ERROR,
        );
    }
    await assertActiveFacility(db, companyId, facilityId);
}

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
    documentId: string | null,
    facilityId: string,
    sourceKey: string,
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
                        id, content, embedding, metadata, "documentId", "sourceKey", "companyId", "facilityId", "createdAt"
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
                        ${sourceKey},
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
    } catch {
        logger.error('Failed to store embeddings', {
            companyId,
            documentId,
            facilityId,
            event: 'AI_EMBEDDING_STORE_FAILED',
        });
        throw new RAGPipelineError('Failed to store embeddings', ErrorCode.DATABASE_ERROR);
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
    } catch {
        logger.error('Failed to clear embeddings', {
            companyId,
            documentId,
            event: 'AI_EMBEDDING_CLEAR_FAILED',
        });
        throw new RAGPipelineError('Failed to clear embeddings', ErrorCode.DATABASE_ERROR);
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

    const db = getTenantPrisma(companyId);
    await assertCanonicalDocumentFacility(db, companyId, documentId, options.facilityId);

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
            options.facilityId,
            `doc:${documentId}`,
        );

        const processingTime = Date.now() - startTime;

        logger.info('Document ingestion completed', {
            documentId,
            sourceKey: `doc:${documentId}`,
            companyId,
            chunksProcessed: embeddedChunks.length,
            stored,
            processingTimeMs: processingTime,
        });

        return {
            documentId,
            sourceKey: `doc:${documentId}`,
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
            facilityId: options.facilityId,
            event: 'AI_DOCUMENT_INGESTION_FAILED',
        });
        throw new RAGPipelineError('Document ingestion failed');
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
    documentId: string | null,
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
    const db = getTenantPrisma(companyId);
    if (documentId) {
        await assertCanonicalDocumentFacility(db, companyId, documentId, options.facilityId);
    } else {
        await assertActiveFacility(db, companyId, options.facilityId);
    }
    const sourceName = options.sourceName || 'text-content';
    // Manual sources have no parent Document. Generate the identity once per
    // ingestion and write it to every chunk so retries cannot silently merge
    // unrelated text sources.
    const sourceKey = documentId ? `doc:${documentId}` : (options.sourceKey ?? `manual:${randomUUID()}`);
    if (!documentId && !(
        /^manual:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sourceKey)
        || /^manual:legacy:[^\s:]+$/.test(sourceKey)
    )) {
        throw new RAGPipelineError(
            'Manual sourceKey must use the manual:<uuid> format',
            ErrorCode.VALIDATION_ERROR,
        );
    }

    try {
        logger.info('Starting text content ingestion', {
            documentId,
            companyId,
            contentLength: content.length,
        });

        // Clear existing embeddings
        if (documentId) await clearDocumentEmbeddings(companyId, documentId);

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
            options.facilityId,
            sourceKey,
        );

        const processingTime = Date.now() - startTime;

        logger.info('Text content ingestion completed', {
            documentId,
            sourceKey,
            companyId,
            chunksProcessed: embeddedChunks.length,
            stored,
            processingTimeMs: processingTime,
        });

        return {
            documentId,
            sourceKey,
            filename: sourceName,
            chunksProcessed: embeddedChunks.length,
            storedChunks: stored,
            processingTimeMs: processingTime,
        };
    } catch {
        logger.error('Text content ingestion failed', {
            documentId,
            companyId,
            facilityId: options.facilityId,
            contentLength: content.length,
            event: 'AI_TEXT_INGESTION_FAILED',
        });
        throw new RAGPipelineError('Text content ingestion failed');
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
        /** Internal deterministic release-test seam; never populated from an HTTP request. */
        queryEmbedding?: readonly number[];
    }
): Promise<VectorSearchResult[]> {
    const {
        topK = 5,
        similarityThreshold = 0.5,
        facilityId,
        documentIds,
        queryEmbedding,
    } = options;

    const db = getTenantPrisma(companyId);
    await assertActiveFacility(db, companyId, facilityId);

    if (queryEmbedding && (
        queryEmbedding.length !== EMBEDDING_DIMENSIONS
        || queryEmbedding.some(value => !Number.isFinite(value))
    )) {
        throw new RAGPipelineError(
            `queryEmbedding must contain exactly ${EMBEDDING_DIMENSIONS} finite values`,
            ErrorCode.VALIDATION_ERROR,
        );
    }

    let provider = 'unavailable';
    try {
        provider = queryEmbedding ? 'deterministic-release-test' : getModelInfo().provider;
        // Generate query embedding
        const embedding = queryEmbedding ? Array.from(queryEmbedding) : await generateEmbedding(query);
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

        const results = await db.$queryRawUnsafe<
            Array<{
                id: string;
                sourceKey?: string | null;
                content: string;
                metadata: string;
                similarity: number;
            }>
        >(
            `SELECT
                id,
                "sourceKey",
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
        const filteredResults = results
            .filter(r => r.similarity >= similarityThreshold)
            .map(r => ({
                id: r.id,
                sourceKey: r.sourceKey,
                content: r.content,
                similarity: r.similarity,
                metadata: JSON.parse(r.metadata || '{}'),
            }));

        logger.info('Vector search completed', {
            companyId,
            facilityId,
            provider,
            queryLength: query.length,
            resultCount: filteredResults.length,
        });
        return filteredResults;
    } catch {
        logger.error('Vector search failed', {
            companyId,
            facilityId,
            provider,
            queryLength: query.length,
            event: 'AI_VECTOR_SEARCH_FAILED',
        });
        throw new RAGPipelineError('Vector search failed', ErrorCode.DATABASE_ERROR);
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
        /** Internal deterministic release-test seam; never populated from an HTTP request. */
        queryEmbedding?: readonly number[];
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
    if (!facilityId) {
        throw new RAGPipelineError(
            'facilityId is required for embedding stats',
            ErrorCode.VALIDATION_ERROR
        );
    }
    const db = getTenantPrisma(companyId);
    await assertActiveFacility(db, companyId, facilityId);

    try {
        const params = [companyId, facilityId];

        const results = await db.$queryRawUnsafe<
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
    } catch {
        logger.error('Failed to get embedding stats', {
            companyId,
            facilityId,
            event: 'AI_EMBEDDING_STATS_FAILED',
        });
        throw new RAGPipelineError('Failed to get stats', ErrorCode.DATABASE_ERROR);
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
