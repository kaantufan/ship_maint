/**
 * Vector Search Utilities for pgvector
 * 
 * Provides cosine similarity search for document embeddings
 * with tenant and facility-level filtering.
 * 
 * @module vectorSearch
 */

import { PrismaClient } from '@prisma/client';

export interface VectorSearchOptions {
  /** The query embedding vector (1536 dimensions for OpenAI) */
  queryEmbedding: number[];
  /** Company ID for tenant isolation */
  companyId: string;
  /** Required facility ID for deny-by-default facility isolation */
  facilityId: string;
  /** Maximum number of results to return (default: 10) */
  limit?: number;
  /** Minimum similarity threshold 0-1 (default: 0.7) */
  threshold?: number;
  /** Document types to filter by */
  documentTypes?: string[];
}

export interface VectorSearchResult {
  id: string;
  documentId: string | null;
  /** Stable source identity (doc:<id> or manual:<...>) after CP4-E. */
  sourceKey?: string | null;
  chunkIndex: number;
  content: string;
  similarity: number;
  metadata: Record<string, unknown> | null;
}

/** Never search a caller-selected inactive/deleted facility. */
async function assertActiveFacility(
  prisma: PrismaClient,
  companyId: string,
  facilityId: string,
): Promise<void> {
  const facility = await prisma.facility.findFirst({
    where: { id: facilityId, companyId, isActive: true, deletedAt: null },
    select: { id: true },
  });
  if (!facility) {
    throw new Error('facilityId must identify an active facility in the current tenant');
  }
}

/**
 * Converts a number array to a pgvector-compatible string format
 * Example: [1, 2, 3] => '[1,2,3]'
 */
export function toPgVector(vector: number[]): string {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error('Vector must be a non-empty array of numbers');
  }
  return `[${vector.join(',')}]`;
}

/**
 * Validates that a vector has the correct dimensions
 */
export function validateVectorDimensions(
  vector: number[],
  expectedDimensions: number = 1536
): void {
  if (!Array.isArray(vector)) {
    throw new Error('Vector must be an array');
  }
  
  if (vector.length !== expectedDimensions) {
    throw new Error(
      `Vector must have exactly ${expectedDimensions} dimensions, got ${vector.length}`
    );
  }
  
  if (vector.some(v => typeof v !== 'number' || isNaN(v))) {
    throw new Error('Vector must contain only valid numbers');
  }
}

/**
 * Performs cosine similarity search on document embeddings
 * 
 * Uses the <=> operator for cosine distance (1 - similarity)
 * Results are ordered by similarity (highest first)
 * 
 * @example
 * ```typescript
 * const results = await searchSimilarDocuments(prisma, {
 *   queryEmbedding: [0.1, 0.2, ...], // 1536 dimensions
 *   companyId: 'tenant-123',
 *   facilityId: 'facility-456',
 *   limit: 5,
 *   threshold: 0.8
 * });
 * ```
 */
export async function searchSimilarDocuments(
  prisma: PrismaClient,
  options: VectorSearchOptions
): Promise<VectorSearchResult[]> {
  const {
    queryEmbedding,
    companyId,
    facilityId,
    limit = 10,
    threshold = 0.7,
    documentTypes
  } = options;

  // Validate input
  validateVectorDimensions(queryEmbedding);
  
  if (!companyId) {
    throw new Error('companyId is required for tenant isolation');
  }
  if (!facilityId) {
    throw new Error('facilityId is required for facility isolation');
  }

  await assertActiveFacility(prisma, companyId, facilityId);

  const vectorString = toPgVector(queryEmbedding);
  
  // Convert cosine similarity threshold to distance threshold
  // cosine_distance = 1 - cosine_similarity
  const distanceThreshold = 1 - threshold;

  // Build the base query
  let whereClause = `
    "companyId" = $1
    AND embedding IS NOT NULL
    AND embedding <=> $2::vector <= $3
  `;
  
  const params: (string | number | string[])[] = [companyId, vectorString, distanceThreshold];
  let paramIndex = 4;
  
  whereClause += ` AND "facilityId" = $${paramIndex}`;
  params.push(facilityId);
  paramIndex++;
  
  // Add document type filter if provided
  if (documentTypes && documentTypes.length > 0) {
    whereClause += ` AND metadata->>'documentType' = ANY($${paramIndex}::text[])`;
    params.push(documentTypes);
    paramIndex++;
  }

  const query = `
    SELECT 
      id,
      "documentId",
      "sourceKey",
      "chunkIndex",
      content,
      metadata,
      1 - (embedding <=> $2::vector) as similarity
    FROM "document_embeddings"
    WHERE ${whereClause}
    ORDER BY embedding <=> $2::vector ASC
    LIMIT $${paramIndex}
  `;
  
  params.push(limit);

  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      documentId: string | null;
      sourceKey?: string | null;
      chunkIndex: number;
      content: string;
      metadata: unknown;
      similarity: number;
    }>
  >(query, ...params);

  return results.map(row => ({
    id: row.id,
    documentId: row.documentId,
    sourceKey: row.sourceKey,
    chunkIndex: row.chunkIndex,
    content: row.content,
    similarity: Number(row.similarity),
    metadata: row.metadata as Record<string, unknown> | null
  }));
}

/**
 * Hybrid search combining vector similarity with text search
 * 
 * Uses both cosine similarity on embeddings and tsvector text search
 * for improved relevance ranking.
 */
export async function hybridSearch(
  prisma: PrismaClient,
  options: VectorSearchOptions & { textQuery?: string }
): Promise<VectorSearchResult[]> {
  const {
    queryEmbedding,
    textQuery,
    companyId,
    facilityId,
    limit = 10,
    threshold = 0.7
  } = options;

  validateVectorDimensions(queryEmbedding);

  if (!companyId) {
    throw new Error('companyId is required for tenant isolation');
  }
  if (!facilityId) {
    throw new Error('facilityId is required for facility isolation');
  }

  await assertActiveFacility(prisma, companyId, facilityId);

  if (!textQuery) {
    return searchSimilarDocuments(prisma, options);
  }

  const vectorString = toPgVector(queryEmbedding);
  const distanceThreshold = 1 - threshold;

  let whereClause = `
    "companyId" = $1
    AND embedding IS NOT NULL
    AND embedding <=> $2::vector <= $3
  `;
  
  const params: (string | number | string)[] = [companyId, vectorString, distanceThreshold];
  let paramIndex = 4;
  
  whereClause += ` AND "facilityId" = $${paramIndex}`;
  params.push(facilityId);
  paramIndex++;

  const query = `
    SELECT 
      id,
      "documentId",
      "sourceKey",
      "chunkIndex",
      content,
      metadata,
      1 - (embedding <=> $2::vector) as similarity,
      ts_rank(to_tsvector('english', content), plainto_tsquery('english', $${paramIndex})) as text_rank
    FROM "document_embeddings"
    WHERE ${whereClause}
    ORDER BY 
      (0.7 * (1 - (embedding <=> $2::vector)) + 
       0.3 * ts_rank(to_tsvector('english', content), plainto_tsquery('english', $${paramIndex}))) DESC
    LIMIT $${paramIndex + 1}
  `;
  
  params.push(textQuery, limit);

  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      documentId: string | null;
      sourceKey?: string | null;
      chunkIndex: number;
      content: string;
      metadata: unknown;
      similarity: number;
    }>
  >(query, ...params);

  return results.map(row => ({
    id: row.id,
    documentId: row.documentId,
    sourceKey: row.sourceKey,
    chunkIndex: row.chunkIndex,
    content: row.content,
    similarity: Number(row.similarity),
    metadata: row.metadata as Record<string, unknown> | null
  }));
}

/**
 * Get the nearest neighbors for a specific document chunk
 * Useful for finding related content within the same knowledge base
 *
 * @param prisma - Prisma client
 * @param documentEmbeddingId - ID of the reference document embedding chunk
 * @param callerCompanyId - The authenticated caller's tenant ID. The reference
 *   document MUST belong to this tenant. If it doesn't (or doesn't exist),
 *   a generic "not found" error is thrown — we intentionally do NOT disclose
 *   whether the record exists in a different tenant (CO-1 fix, R5).
 * @param limit - Maximum number of neighbors to return
 */
export async function getNearestNeighbors(
  prisma: PrismaClient,
  documentEmbeddingId: string,
  callerCompanyId: string,
  limit: number = 5
): Promise<VectorSearchResult[]> {
  if (!callerCompanyId) {
    throw new Error('callerCompanyId is required for tenant isolation');
  }

  // CO-1 fix: include "companyId" = $2 in the initial lookup so a caller cannot
  // pass a cross-tenant documentEmbeddingId to obtain that document's embedding
  // vector (which would then leak the source companyId + the raw vector data).
  // If the id exists in another tenant the query returns 0 rows — same error as
  // "not found" — preventing oracle-style cross-tenant enumeration.
  const reference = await prisma.$queryRawUnsafe<
    Array<{ embedding: string; companyId: string; facilityId: string | null }>
  >(
    `SELECT embedding::text, "companyId", "facilityId"
     FROM "document_embeddings"
     WHERE id = $1
       AND "companyId" = $2`,
    documentEmbeddingId,
    callerCompanyId
  );

  if (reference.length === 0) {
    throw new Error(`Document embedding not found: ${documentEmbeddingId}`);
  }

  const { embedding, companyId, facilityId } = reference[0];

  if (!facilityId) {
    throw new Error(`Document embedding has no facility scope: ${documentEmbeddingId}`);
  }

  await assertActiveFacility(prisma, companyId, facilityId);

  // Find similar documents excluding the reference itself
  const query = `
    SELECT 
      id,
      "documentId",
      "sourceKey",
      "chunkIndex",
      content,
      metadata,
      1 - (embedding <=> $1::vector) as similarity
    FROM "document_embeddings"
    WHERE 
      "companyId" = $2
      AND id != $3
      AND embedding IS NOT NULL
      AND "facilityId" = $4
    ORDER BY embedding <=> $1::vector ASC
    LIMIT $5
  `;

  const params: (string | number)[] = [embedding, companyId, documentEmbeddingId];
  params.push(facilityId);
  params.push(limit);

  const results = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      documentId: string | null;
      sourceKey?: string | null;
      chunkIndex: number;
      content: string;
      metadata: unknown;
      similarity: number;
    }>
  >(query, ...params);

  return results.map(row => ({
    id: row.id,
    documentId: row.documentId,
    sourceKey: row.sourceKey,
    chunkIndex: row.chunkIndex,
    content: row.content,
    similarity: Number(row.similarity),
    metadata: row.metadata as Record<string, unknown> | null
  }));
}
