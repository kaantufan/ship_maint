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
import { sanitizeContext, sanitizeDocumentContext } from './ragService';
import { markProviderContextPrepared } from './providerContextBoundary';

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
        fileName?: string;
        chunkIndex?: number;
        pageNumber?: number;
        pageStart?: number;
        pageEnd?: number;
        [key: string]: unknown;
    };
}

interface RawVectorSearchRow {
    id: string;
    sourceKey?: string | null;
    content: string;
    metadata: string;
    similarity: number;
    documentTitle?: string | null;
    documentFileName?: string | null;
    documentDescription?: string | null;
    documentFacilityName?: string | null;
    documentSystemName?: string | null;
    documentPartName?: string | null;
}

interface RawAdjacentVectorSearchRow extends RawVectorSearchRow {
    anchorId: string;
    anchorDistance: number;
}

export interface RAGSourceCitation {
    content: string;
    similarity: number;
    sourceDocument?: string;
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
}

export type ProviderContextProjection = (value: string) => string;

/** RAG context assembled for LLM */
export interface RAGContext {
    content: string;
    sources: RAGSourceCitation[];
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
const MAX_PROMPT_SOURCE_NAME_LENGTH = 120;
const DEFAULT_VECTOR_TOP_K = 5;
const DEFAULT_VECTOR_CANDIDATE_POOL_SIZE = 50;
const MAX_VECTOR_CANDIDATE_POOL_SIZE = 50;
const MAX_ADJACENCY_ANCHORS = 10;
const MAX_ADJACENT_CHUNK_DISTANCE = 1;
const MAX_ADJACENT_CANDIDATES = 20;
const MAX_ADJACENT_CANDIDATES_PER_ANCHOR = 2;
const MAX_ADJACENCY_RERANK_BOOST = 0.06;
const MAX_RETRIEVAL_QUERY_LENGTH = 2048;
const MAX_RERANK_TEXT_LENGTH = 6000;
const MAX_RERANK_TOKENS = 64;
const MAX_CONTEXT_CANDIDATES = 50;
const MAX_LEXICAL_RERANK_BOOST = 0.064;
const TOKEN_PATTERN = /[\p{L}\p{N}]+(?:[-/.,][\p{L}\p{N}]+)*|[%°][\p{L}]*/gu;

const TECHNICAL_KEYWORDS = new Set([
    'alarm', 'bearing', 'calibration', 'complete', 'compressor', 'coolant',
    'current', 'drive', 'fault', 'filter', 'frequency', 'inspection',
    'intermediate', 'interval', 'isolate', 'lubrication', 'maintenance',
    'major', 'motor', 'oil', 'pressure', 'procedure', 'reduced', 'replace',
    'safety', 'separator', 'service', 'shutdown', 'temperature', 'thermal',
    'torque', 'valve', 'voltage',
]);

const UNIT_TOKENS = new Set([
    '%', 'a', 'amp', 'amps', 'bar', 'c', 'cm', 'f', 'ft', 'g', 'gal',
    'day', 'days', 'h', 'hour', 'hours', 'hz', 'in', 'kg', 'kpa', 'kw',
    'l', 'lb', 'm', 'min', 'minute', 'minutes', 'mm', 'month', 'months',
    'nm', 'psi', 'rpm', 's', 'sec', 'seconds', 'v', 'vac', 'vdc', 'w',
    'year', 'years', '°c', '°f',
]);

const QUERY_STOP_TOKENS = new Set([
    'a', 'about', 'an', 'and', 'are', 'at', 'be', 'by', 'describe', 'do',
    'does', 'for', 'from', 'how', 'in', 'is', 'it', 'of', 'on', 'or',
    'state', 'the', 'to', 'what', 'when', 'where', 'which', 'who', 'why',
    'with',
]);

// Dedupe is intentionally stricter than query reranking: connectors and
// prepositions can change technical meaning, so only articles are ignored.
const DEDUPE_STOP_TOKENS = new Set(['a', 'an', 'the']);

interface RerankFeatures {
    all: Set<string>;
    identifiers: Set<string>;
    technical: Set<string>;
    numericUnits: Set<string>;
}

interface PreparedContextCandidate {
    result: VectorSearchResult;
    safeContent: string;
    safeSource?: string;
    safeHeader?: string;
    pages: {
        pageNumber?: number;
        pageStart?: number;
        pageEnd?: number;
    };
    dedupeScope: string;
    dedupeFingerprint: {
        normalized: string;
        evidenceSignature: string;
        shingles: Set<string>;
    };
}

function boundedNormalizedText(value: string, maxLength: number): string {
    // Slice before normalization as well as after it so hostile combining or
    // compatibility-heavy Unicode cannot turn normalization into unbounded work.
    return value
        .slice(0, maxLength * 2)
        .normalize('NFKC')
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLength);
}

function boundedRetrievalQuery(query: string): string {
    return boundedNormalizedText(query, MAX_RETRIEVAL_QUERY_LENGTH);
}

function tokenizeForRerank(value: string, maxLength: number): string[] {
    const normalized = boundedNormalizedText(value, maxLength).toLocaleLowerCase('en-US');
    const tokens = normalized.match(TOKEN_PATTERN) ?? [];
    return tokens
        .slice(0, MAX_RERANK_TOKENS)
        .map(token => token.replace(',', '.').slice(0, 64));
}

function isNumericToken(token: string): boolean {
    return /^\d+(?:\.\d+)?$/.test(token);
}

function buildRerankFeatures(query: string): RerankFeatures {
    const tokens = tokenizeForRerank(query, MAX_RETRIEVAL_QUERY_LENGTH);
    const all = new Set(tokens);
    const technical = new Set(tokens.filter(token => TECHNICAL_KEYWORDS.has(token)));
    const numericUnits = new Set(tokens.filter(token => (
        isNumericToken(token) || UNIT_TOKENS.has(token)
    )));
    const identifiers = new Set(tokens.filter(token => (
        !QUERY_STOP_TOKENS.has(token)
        && !TECHNICAL_KEYWORDS.has(token)
        && !UNIT_TOKENS.has(token)
        && !isNumericToken(token)
        && token.length >= 2
    )));
    return { all, identifiers, technical, numericUnits };
}

function countMatches(queryTokens: Set<string>, candidateTokens: Set<string>): number {
    let count = 0;
    for (const token of queryTokens) {
        if (candidateTokens.has(token)) count++;
    }
    return count;
}

function boundedCoverage(queryTokens: Set<string>, candidateTokens: Set<string>): number {
    if (queryTokens.size === 0) return 0;
    return countMatches(queryTokens, candidateTokens) / queryTokens.size;
}

function calculateLexicalBoost(
    queryFeatures: RerankFeatures,
    result: VectorSearchResult,
): number {
    const contentTokens = new Set(tokenizeForRerank(
        result.content,
        MAX_RERANK_TEXT_LENGTH,
    ));
    const sourceTokens = new Set(tokenizeForRerank(
        firstNonEmptyString(result.metadata.sourceDocument) ?? '',
        MAX_PROMPT_SOURCE_NAME_LENGTH * 2,
    ));

    const identifierBoost = boundedCoverage(
        queryFeatures.identifiers,
        contentTokens,
    ) * 0.03;
    const technicalBoost = boundedCoverage(
        queryFeatures.technical,
        contentTokens,
    ) * 0.012;
    const numericUnitBoost = boundedCoverage(
        queryFeatures.numericUnits,
        contentTokens,
    ) * 0.012;
    const sourceTitleBoost = boundedCoverage(
        queryFeatures.all,
        sourceTokens,
    ) * 0.01;

    return Math.min(
        MAX_LEXICAL_RERANK_BOOST,
        identifierBoost + technicalBoost + numericUnitBoost + sourceTitleBoost,
    );
}

function compareStableIds(left: string, right: string): number {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

function rerankCandidates(
    query: string,
    candidates: VectorSearchResult[],
    topK: number,
    adjacencyDistances: ReadonlyMap<string, number> = new Map(),
): VectorSearchResult[] {
    const queryFeatures = buildRerankFeatures(query);
    return candidates
        .map((result, originalIndex) => {
            const lexicalBoost = calculateLexicalBoost(queryFeatures, result);
            const adjacencyDistance = adjacencyDistances.get(result.id);
            const adjacencyBoost = adjacencyDistance === undefined
                ? 0
                : MAX_ADJACENCY_RERANK_BOOST;
            return {
                result,
                originalIndex,
                lexicalBoost,
                adjacencyBoost,
                score: result.similarity + lexicalBoost + adjacencyBoost,
            };
        })
        .sort((left, right) => (
            right.score - left.score
            || right.result.similarity - left.result.similarity
            || right.lexicalBoost - left.lexicalBoost
            || right.adjacencyBoost - left.adjacencyBoost
            || compareStableIds(left.result.id, right.result.id)
            || left.originalIndex - right.originalIndex
        ))
        .slice(0, topK)
        .map(({ result }) => result);
}

function normalizeRequestedTopK(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value)) return DEFAULT_VECTOR_TOP_K;
    return Math.min(
        MAX_VECTOR_CANDIDATE_POOL_SIZE,
        Math.max(1, Math.floor(value)),
    );
}

function normalizeDedupeText(value: string): string {
    return boundedNormalizedText(value, MAX_RERANK_TEXT_LENGTH)
        .toLocaleLowerCase('en-US')
        // NFKC does not fold these mathematical symbols to their ASCII
        // equivalents. Canonicalize them explicitly before token boundaries
        // are introduced so semantically identical glyph variants dedupe.
        .replace(/\u2264/gu, '<=')
        .replace(/\u2265/gu, '>=')
        .replace(/\u2212/gu, '-')
        // Punctuation and symbols are evidence in technical manuals: polarity,
        // direction, inequality, model separators, and unknown future glyphs
        // must fail open instead of being erased by a whitelist. Isolating each
        // code point also makes attached and spaced forms (`<10` / `< 10`) equal
        // while retaining the complete ordered punctuation/symbol stream.
        .replace(/([\p{P}\p{S}])/gu, ' $1 ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_RERANK_TEXT_LENGTH);
}

function buildDedupeFingerprint(value: string): PreparedContextCandidate['dedupeFingerprint'] {
    const normalized = normalizeDedupeText(value);
    const tokens = normalized.split(' ').filter(Boolean);
    // Preserve the complete ordered/count-sensitive semantic token stream.
    // Any non-stopword delta must fail closed for near-deduplication: a single
    // unit, modality, direction, timing or negation word can invert a manual
    // instruction even when every surrounding token is identical.
    const evidenceSignature = tokens
        .filter(token => !DEDUPE_STOP_TOKENS.has(token))
        .join('|');
    const shingles = new Set<string>();
    for (let index = 0; index <= tokens.length - 3; index++) {
        shingles.add(tokens.slice(index, index + 3).join(' '));
    }
    return { normalized, evidenceSignature, shingles };
}

function shingleJaccard(left: Set<string>, right: Set<string>): number {
    if (left.size === 0 || right.size === 0) return 0;
    let intersection = 0;
    for (const shingle of left) {
        if (right.has(shingle)) intersection++;
    }
    return intersection / (left.size + right.size - intersection);
}

function isDuplicateFingerprint(
    left: PreparedContextCandidate['dedupeFingerprint'],
    right: PreparedContextCandidate['dedupeFingerprint'],
): boolean {
    if (left.normalized === right.normalized) return true;
    if (left.evidenceSignature !== right.evidenceSignature) return false;
    const shorterLength = Math.min(left.normalized.length, right.normalized.length);
    const longerLength = Math.max(left.normalized.length, right.normalized.length);
    if (shorterLength === 0 || shorterLength / longerLength < 0.8) return false;
    return shingleJaccard(left.shingles, right.shingles) >= 0.88;
}

function contextDedupeScope(
    result: VectorSearchResult,
    pages: PreparedContextCandidate['pages'],
): string {
    const rawSourceIdentity = firstNonEmptyString(
        result.sourceKey,
        result.metadata.sourceKey,
    );
    // A display title is not a source identity: separate uploads may share the
    // same filename. Missing stable provenance therefore fails open for
    // inclusion by using the result ID rather than collapsing unknown sources.
    const sourceIdentity = rawSourceIdentity
        ? boundedNormalizedText(rawSourceIdentity, 256)
        : `result:${result.id}`;
    const pageIdentity = pages.pageStart !== undefined && pages.pageEnd !== undefined
        ? `${pages.pageStart}-${pages.pageEnd}`
        : 'source-level';
    return `${sourceIdentity}\u0000${pageIdentity}`;
}

function suppressDuplicateContextCandidates(
    candidates: PreparedContextCandidate[],
): PreparedContextCandidate[] {
    const fingerprintsByScope = new Map<
        string,
        PreparedContextCandidate['dedupeFingerprint'][]
    >();
    const unique: PreparedContextCandidate[] = [];

    for (const candidate of candidates) {
        const retained = fingerprintsByScope.get(candidate.dedupeScope) ?? [];
        if (retained.some(fingerprint => (
            isDuplicateFingerprint(fingerprint, candidate.dedupeFingerprint)
        ))) {
            continue;
        }
        retained.push(candidate.dedupeFingerprint);
        fingerprintsByScope.set(candidate.dedupeScope, retained);
        unique.push(candidate);
    }
    return unique;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
    for (const value of values) {
        if (typeof value !== 'string') continue;
        const normalized = value.trim();
        if (normalized) return normalized;
    }
    return undefined;
}

function positiveInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isInteger(value) && value > 0
        ? value
        : undefined;
}

function normalizePageMetadata(metadata: Record<string, unknown>): {
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
} {
    const pageStart = positiveInteger(metadata.pageStart);
    const pageEnd = positiveInteger(metadata.pageEnd);
    if (pageStart !== undefined && pageEnd !== undefined && pageStart <= pageEnd) {
        return {
            pageStart,
            pageEnd,
            ...(pageStart === pageEnd ? { pageNumber: pageStart } : {}),
        };
    }

    const legacyPageNumber = positiveInteger(metadata.pageNumber);
    if (legacyPageNumber !== undefined) {
        return {
            pageNumber: legacyPageNumber,
            pageStart: legacyPageNumber,
            pageEnd: legacyPageNumber,
        };
    }
    return {};
}

function parseVectorSearchRow(row: RawVectorSearchRow): VectorSearchResult {
    const parsed = JSON.parse(row.metadata || '{}') as unknown;
    const metadata = isRecord(parsed) ? { ...parsed } : {};
    const sourceDocument = firstNonEmptyString(
        metadata.sourceDocument,
        metadata.fileName,
        row.documentTitle,
        row.documentFileName,
        row.sourceKey,
    );
    const pages = normalizePageMetadata(metadata);
    return {
        id: row.id,
        sourceKey: row.sourceKey,
        content: row.content,
        similarity: row.similarity,
        metadata: {
            ...metadata,
            ...(sourceDocument ? { sourceDocument } : {}),
            ...pages,
            // Document-level context from the tenant-scoped joins; context only,
            // never embedded, and sanitized again when the header is built.
            ...(row.documentTitle ? { documentTitle: row.documentTitle } : {}),
            ...(row.documentDescription ? { documentDescription: row.documentDescription } : {}),
            ...(row.documentFacilityName ? { documentFacilityName: row.documentFacilityName } : {}),
            ...(row.documentSystemName ? { documentSystemName: row.documentSystemName } : {}),
            ...(row.documentPartName ? { documentPartName: row.documentPartName } : {}),
        },
    };
}

function sanitizePromptSourceName(
    value: unknown,
    projectProviderText: ProviderContextProjection,
    maxLength: number = MAX_PROMPT_SOURCE_NAME_LENGTH,
): string | undefined {
    if (typeof value !== 'string') return undefined;
    const normalized = sanitizeContext(value.normalize('NFKC'));
    const withoutUntrustedMarkers = Array.from(normalized)
        .map((character) => {
            const codePoint = character.codePointAt(0) ?? 0;
            return codePoint <= 31
                || codePoint === 127
                || '[]{}<>'.includes(character)
                ? ' '
                : character;
        })
        .join('');
    const providerSafe = projectProviderText(
        withoutUntrustedMarkers.replace(/\s+/g, ' ').trim(),
    );
    const sanitized = providerSafe
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLength);
    return sanitized || undefined;
}

/**
 * One short line of document-level context (title, description, linked
 * facility/system/part names) so a chunk can be tied to the asset the manual
 * describes even when the chunk text itself never names it. Every field takes
 * the same sanitizer and provider projection as source names and is bounded.
 */
function buildDocumentContextHeader(
    metadata: VectorSearchResult['metadata'],
    projectProviderText: ProviderContextProjection,
): string {
    const fields: Array<[string, unknown, number]> = [
        ['Document', metadata.documentTitle, 100],
        ['Description', metadata.documentDescription, 200],
        ['Facility', metadata.documentFacilityName, 60],
        ['System', metadata.documentSystemName, 60],
        ['Part', metadata.documentPartName, 60],
    ];
    const parts = fields.flatMap(([label, value, maxLength]) => {
        const safe = sanitizePromptSourceName(value, projectProviderText, maxLength);
        return safe ? [`${label}: ${safe}`] : [];
    });
    return parts.join(' | ');
}

function formatPromptPageMarker(pages: {
    pageNumber?: number;
    pageStart?: number;
    pageEnd?: number;
}): string {
    if (pages.pageStart !== undefined && pages.pageEnd !== undefined) {
        return pages.pageStart === pages.pageEnd
            ? ` (Page ${pages.pageStart})`
            : ` (Pages ${pages.pageStart}-${pages.pageEnd})`;
    }
    return '';
}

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
                        id, content, embedding, metadata, "documentId", "sourceKey", "chunkIndex", "companyId", "facilityId", "createdAt"
                    ) VALUES (
                        gen_random_uuid(),
                        ${chunk.content},
                        ${vectorString}::vector(1536),
                        ${JSON.stringify({
                            ...chunk.metadata,
                            sourceDocument: chunk.metadata.sourceDocument,
                            chunkIndex: chunk.metadata.chunkIndex,
                        })},
                        ${documentId},
                        ${sourceKey},
                        ${chunk.metadata.chunkIndex},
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
        similarityThreshold = 0.5,
        facilityId,
        documentIds,
        queryEmbedding,
    } = options;
    const topK = normalizeRequestedTopK(options.topK);
    const candidatePoolSize = Math.min(
        MAX_VECTOR_CANDIDATE_POOL_SIZE,
        Math.max(DEFAULT_VECTOR_CANDIDATE_POOL_SIZE, topK),
    );
    const boundedQuery = boundedRetrievalQuery(query);
    if (!boundedQuery) {
        throw new RAGPipelineError(
            'query must contain searchable text',
            ErrorCode.VALIDATION_ERROR,
        );
    }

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
        const embedding = queryEmbedding
            ? Array.from(queryEmbedding)
            : await generateEmbedding(boundedQuery);
        const vectorString = `[${embedding.join(',')}]`;

        // Build query with optional filters
        // Param positions: $1=vector, $2=companyId, $3=candidate cap, then filters extend
        let filterClause = '';
        const params: (string | number | string[] | null)[] = [
            vectorString,  // $1
            companyId,     // $2
            candidatePoolSize, // $3 -- bounded LIMIT references this
        ];

        // Facility isolation is mandatory for every vector query. NULL legacy
        // rows are quarantined by reconciliation and never enter a result set.
        params.push(facilityId);
        filterClause += ` AND de."facilityId" = $${params.length}`;

        // Document filter (push first, then reference post-push index)
        if (documentIds && documentIds.length > 0) {
            params.push(documentIds);
            filterClause += ` AND de."documentId" = ANY($${params.length}::text[])`;
        }

        const results = await db.$queryRawUnsafe<RawVectorSearchRow[]>(
            `SELECT
                de.id,
                de."sourceKey",
                de.content,
                de.metadata::text as metadata,
                d.title AS "documentTitle",
                d."fileName" AS "documentFileName",
                d.description AS "documentDescription",
                df.name AS "documentFacilityName",
                ds.name AS "documentSystemName",
                dp.name AS "documentPartName",
                1 - (de.embedding <=> $1::vector) as similarity
            FROM document_embeddings de
            LEFT JOIN documents d
                ON d.id = de."documentId"
                AND d."companyId" = de."companyId"
            LEFT JOIN facilities df
                ON df.id = d."facilityId"
                AND df."companyId" = de."companyId"
            LEFT JOIN systems ds
                ON ds.id = d."systemId"
                AND ds."companyId" = de."companyId"
            LEFT JOIN parts dp
                ON dp.id = d."partId"
                AND dp."companyId" = de."companyId"
            WHERE de."companyId" = $2
                AND de.embedding IS NOT NULL
                ${filterClause}
            ORDER BY de.embedding <=> $1::vector, de.id ASC
            LIMIT $3`,
            ...params
        );

        // Parse only the bounded dense candidate set. The query contributes
        // ranking signals but can never synthesize or inject a new candidate.
        const filteredResults = results
            .slice(0, candidatePoolSize)
            .filter(r => r.similarity >= similarityThreshold)
            .map(parseVectorSearchRow);
        const rankedDenseCandidatePool = rerankCandidates(
            boundedQuery,
            filteredResults,
            candidatePoolSize,
        );
        const anchorIds = suppressDuplicateContextCandidates(
            rankedDenseCandidatePool.map((result): PreparedContextCandidate => {
                const pages = normalizePageMetadata(result.metadata);
                const safeContent = sanitizeDocumentContext(result.content);
                return {
                    result,
                    safeContent,
                    pages,
                    dedupeScope: contextDedupeScope(result, pages),
                    dedupeFingerprint: buildDedupeFingerprint(safeContent),
                };
            }),
        )
            .slice(0, MAX_ADJACENCY_ANCHORS)
            .map(candidate => candidate.result.id);

        const adjacentResults: VectorSearchResult[] = [];
        const adjacencyDistances = new Map<string, number>();
        if (anchorIds.length > 0) {
            const adjacencyParams: (string | number | string[])[] = [
                vectorString, // $1
                companyId, // $2
                candidatePoolSize, // $3, retained for stable shared positions
                facilityId, // $4
                anchorIds, // $5
                MAX_ADJACENT_CHUNK_DISTANCE, // $6
                MAX_ADJACENT_CANDIDATES, // $7
                MAX_ADJACENT_CANDIDATES_PER_ANCHOR, // $8
            ];
            let anchorDocumentFilter = '';
            let candidateDocumentFilter = '';
            if (documentIds && documentIds.length > 0) {
                adjacencyParams.push(documentIds);
                const documentFilterPosition = adjacencyParams.length;
                anchorDocumentFilter =
                    ` AND a."documentId" = ANY($${documentFilterPosition}::text[])`;
                candidateDocumentFilter =
                    ` AND de."documentId" = ANY($${documentFilterPosition}::text[])`;
            }

            // The second pass expands only real chunk-index neighbours of the
            // bounded dense anchors. Stable source + document identity prevents
            // same-named or independently ingested manuals from being mixed.
            // Company/facility predicates are repeated for both anchor and
            // candidate rows so neither side can widen the tenant boundary.
            const adjacentRows = await db.$queryRawUnsafe<RawAdjacentVectorSearchRow[]>(
                `WITH scoped_anchors AS (
                    SELECT
                        a.id,
                        a."sourceKey",
                        a."documentId",
                        a."chunkIndex"
                    FROM document_embeddings a
                    WHERE a.id = ANY($5::text[])
                        AND a."companyId" = $2
                        AND a."facilityId" = $4
                        ${anchorDocumentFilter}
                ),
                ranked_per_anchor AS (
                    SELECT
                        de.id,
                        de."sourceKey",
                        de.content,
                        de.metadata::text AS metadata,
                        de."documentId",
                        a.id AS "anchorId",
                        ABS(de."chunkIndex" - a."chunkIndex")::int AS "anchorDistance",
                        1 - (de.embedding <=> $1::vector) AS similarity,
                        ROW_NUMBER() OVER (
                            PARTITION BY a.id
                            ORDER BY
                                ABS(de."chunkIndex" - a."chunkIndex"),
                                de.embedding <=> $1::vector,
                                de.id ASC
                        ) AS "anchorCandidateRank"
                    FROM document_embeddings de
                    INNER JOIN scoped_anchors a
                        ON de."sourceKey" = a."sourceKey"
                        AND de."documentId" IS NOT DISTINCT FROM a."documentId"
                        AND ABS(de."chunkIndex" - a."chunkIndex") BETWEEN 1 AND $6
                    WHERE de."companyId" = $2
                        AND de."facilityId" = $4
                        AND de.embedding IS NOT NULL
                        AND NOT (de.id = ANY($5::text[]))
                        ${candidateDocumentFilter}
                ),
                deduped_adjacency AS (
                    SELECT
                        ranked_per_anchor.*,
                        ROW_NUMBER() OVER (
                            PARTITION BY ranked_per_anchor.id
                            ORDER BY
                                ranked_per_anchor.similarity DESC,
                                ranked_per_anchor."anchorDistance",
                                ranked_per_anchor."anchorId" ASC
                        ) AS "candidateRank"
                    FROM ranked_per_anchor
                    WHERE ranked_per_anchor."anchorCandidateRank" <= $8
                )
                SELECT
                    ra.id,
                    ra."sourceKey",
                    ra.content,
                    ra.metadata,
                    ra.similarity,
                    ra."anchorId",
                    ra."anchorDistance",
                    d.title AS "documentTitle",
                    d."fileName" AS "documentFileName",
                    d.description AS "documentDescription",
                    df.name AS "documentFacilityName",
                    ds.name AS "documentSystemName",
                    dp.name AS "documentPartName"
                FROM deduped_adjacency ra
                LEFT JOIN documents d
                    ON d.id = ra."documentId"
                    AND d."companyId" = $2
                LEFT JOIN facilities df
                    ON df.id = d."facilityId"
                    AND df."companyId" = $2
                LEFT JOIN systems ds
                    ON ds.id = d."systemId"
                    AND ds."companyId" = $2
                LEFT JOIN parts dp
                    ON dp.id = d."partId"
                    AND dp."companyId" = $2
                WHERE ra."candidateRank" = 1
                ORDER BY
                    ra.similarity DESC,
                    ra."anchorDistance" ASC,
                    ra.id ASC
                LIMIT $7`,
                ...adjacencyParams,
            );

            for (const row of adjacentRows.slice(0, MAX_ADJACENT_CANDIDATES)) {
                const anchorDistance = positiveInteger(row.anchorDistance);
                if (
                    anchorDistance === undefined
                    || anchorDistance > MAX_ADJACENT_CHUNK_DISTANCE
                    || row.similarity < similarityThreshold
                ) {
                    continue;
                }
                const parsed = parseVectorSearchRow(row);
                adjacentResults.push(parsed);
                adjacencyDistances.set(parsed.id, anchorDistance);
            }
        }

        const candidatesById = new Map(
            filteredResults.map(result => [result.id, result] as const),
        );
        for (const adjacentResult of adjacentResults) {
            if (!candidatesById.has(adjacentResult.id)) {
                candidatesById.set(adjacentResult.id, adjacentResult);
            } else {
                adjacencyDistances.delete(adjacentResult.id);
            }
        }
        const combinedCandidates = [...candidatesById.values()];
        const rankedCandidatePool = rerankCandidates(
            boundedQuery,
            combinedCandidates,
            combinedCandidates.length,
            adjacencyDistances,
        );
        // Remove duplicates before final topK selection so a repeated chunk
        // cannot crowd a distinct lower-ranked candidate out of the context.
        // assembleContext repeats this check after provider projection because
        // masking/sanitization can make previously distinct text identical.
        const rerankedResults = suppressDuplicateContextCandidates(
            rankedCandidatePool.map((result): PreparedContextCandidate => {
                const pages = normalizePageMetadata(result.metadata);
                const safeContent = sanitizeDocumentContext(result.content);
                return {
                    result,
                    safeContent,
                    pages,
                    dedupeScope: contextDedupeScope(result, pages),
                    dedupeFingerprint: buildDedupeFingerprint(safeContent),
                };
            }),
        )
            .slice(0, topK)
            .map(candidate => candidate.result);

        logger.info('Vector search completed', {
            companyId,
            facilityId,
            provider,
            queryLength: boundedQuery.length,
            denseCandidateCount: filteredResults.length,
            adjacentCandidateCount: adjacentResults.length,
            candidateCount: combinedCandidates.length,
            resultCount: rerankedResults.length,
        });
        return rerankedResults;
    } catch {
        logger.error('Vector search failed', {
            companyId,
            facilityId,
            provider,
            queryLength: boundedQuery.length,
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
    maxLength: number = MAX_CONTEXT_LENGTH,
    projectProviderText?: ProviderContextProjection,
): RAGContext {
    const providerBoundaryApplied = projectProviderText !== undefined;
    const providerProjection = projectProviderText ?? (value => value);
    if (results.length === 0) {
        const emptyContext: RAGContext = {
            content: '',
            sources: [],
            totalTokens: 0,
        };
        return providerBoundaryApplied
            ? markProviderContextPrepared(emptyContext)
            : emptyContext;
    }

    const sources: RAGContext['sources'] = [];
    const contextParts: string[] = [];
    let currentLength = 0;
    const boundedMaxLength = Number.isFinite(maxLength)
        ? Math.max(0, Math.floor(maxLength))
        : MAX_CONTEXT_LENGTH;

    const preparedCandidates = results
        .slice(0, MAX_CONTEXT_CANDIDATES)
        .map((result): PreparedContextCandidate => {
            const pages = normalizePageMetadata(result.metadata);
            const safeSource = sanitizePromptSourceName(
                result.metadata.sourceDocument,
                providerProjection,
            );
            const safeContent = providerProjection(sanitizeDocumentContext(result.content));
            return {
                result,
                safeContent,
                safeSource,
                safeHeader: buildDocumentContextHeader(result.metadata, providerProjection),
                pages,
                dedupeScope: contextDedupeScope(result, pages),
                dedupeFingerprint: buildDedupeFingerprint(safeContent),
            };
        });
    const uniqueCandidates = suppressDuplicateContextCandidates(preparedCandidates);
    const headedDocuments = new Set<string>();

    for (let i = 0; i < uniqueCandidates.length; i++) {
        const {
            result,
            safeContent,
            safeSource,
            safeHeader,
            pages: normalizedPages,
        } = uniqueCandidates[i];
        const pageMarker = formatPromptPageMarker(normalizedPages);
        const sourceMarker = `[Source ${i + 1}${safeSource ? `: ${safeSource}` : ''}${pageMarker}]\n`;
        const separator = contextParts.length > 0 ? '\n\n' : '';
        const available = boundedMaxLength - currentLength - separator.length;
        // The header is shown once per document and only if the whole chunk still
        // fits beside it, so it never truncates evidence; it is context, never a citation.
        const documentKey = result.sourceKey ?? `result:${result.id}`;
        let header = safeHeader && !headedDocuments.has(documentKey)
            ? `${safeHeader}\n`
            : '';
        if (available < sourceMarker.length + header.length + safeContent.length) header = '';
        if (available <= sourceMarker.length) break;
        if (header) headedDocuments.add(documentKey);

        const includedContent = safeContent.slice(
            0,
            available - sourceMarker.length - header.length,
        );
        if (!includedContent) break;

        const part = `${sourceMarker}${header}${includedContent}`;
        contextParts.push(part);
        currentLength += separator.length + part.length;
        sources.push({
            content: includedContent,
            similarity: result.similarity,
            ...(safeSource ? { sourceDocument: safeSource } : {}),
            ...normalizedPages,
        });
        if (includedContent.length < safeContent.length) break;
    }

    const content = contextParts.join('\n\n');

    // Rough token estimate (4 chars per token is a common heuristic)
    const totalTokens = Math.ceil(content.length / 4);

    const assembledContext: RAGContext = {
        content,
        sources,
        totalTokens,
    };
    return providerBoundaryApplied
        ? markProviderContextPrepared(assembledContext)
        : assembledContext;
}

/**
 * Primary results keep their own reranked order; results from additional
 * queries are appended in their own order unless the chunk (id) or its
 * normalized content is already present. A chunk found by both keeps the
 * primary position with the higher similarity. topK applies last, so a
 * lexically promoted primary chunk is never evicted by a translated hit.
 */
function mergeVectorSearchResults(
    primaryResults: readonly VectorSearchResult[],
    additionalResultLists: readonly VectorSearchResult[][],
    requestedTopK: number | undefined,
): VectorSearchResult[] {
    const merged = [...primaryResults];
    const indexById = new Map(merged.map((result, index) => [result.id, index] as const));
    const seenContent = new Set(merged.map(result => normalizeDedupeText(result.content)));
    for (const result of additionalResultLists.flat()) {
        const index = indexById.get(result.id);
        if (index !== undefined) {
            if (result.similarity > merged[index].similarity) {
                merged[index] = { ...merged[index], similarity: result.similarity };
            }
            continue;
        }
        const contentKey = normalizeDedupeText(result.content);
        if (seenContent.has(contentKey)) continue;
        seenContent.add(contentKey);
        indexById.set(result.id, merged.length);
        merged.push(result);
    }
    return merged.slice(0, normalizeRequestedTopK(requestedTopK));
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
        /** Internal provider-bound projection issued by the chat service. */
        providerContextProjection?: ProviderContextProjection;
        /** Internal deterministic release-test seam; never populated from an HTTP request. */
        queryEmbedding?: readonly number[];
        /**
         * Extra retrieval queries (for example an English translation of a
         * non-English question). Each runs the full tenant-scoped search and the
         * results merge by chunk, keeping the higher similarity. A failing extra
         * query is skipped; only the primary query can fail the retrieval.
         */
        additionalQueries?: readonly string[];
    }
): Promise<RAGContext> {
    const {
        providerContextProjection,
        maxContextLength,
        additionalQueries = [],
        ...searchOptions
    } = options;
    const primarySearch = searchVectors(query, companyId, searchOptions);
    const additionalSearches = additionalQueries.map(additionalQuery => (
        searchVectors(additionalQuery, companyId, searchOptions)
            .catch((): VectorSearchResult[] => [])
    ));
    const primaryResults = await primarySearch;
    const results = additionalSearches.length === 0
        ? primaryResults
        : mergeVectorSearchResults(
            primaryResults,
            await Promise.all(additionalSearches),
            searchOptions.topK,
        );
    return assembleContext(
        results,
        maxContextLength,
        providerContextProjection,
    );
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
