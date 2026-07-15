/**
 * Task 2.3 — vectorSearch tenant isolation tests (R5 / CO-1)
 *
 * Covers:
 *  1. getNearestNeighbors — CO-1 regression: cross-tenant documentEmbeddingId is blocked
 *  2. getNearestNeighbors — same-tenant lookup succeeds, companyId is in WHERE
 *  3. searchSimilarDocuments — companyId is present in WHERE clause
 *  4. hybridSearch — companyId is present in WHERE clause
 *
 * All tests mock prisma.$queryRawUnsafe and assert that the SQL and params
 * passed through include the caller's companyId as a parameter.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    searchSimilarDocuments,
    hybridSearch,
    getNearestNeighbors,
    toPgVector,
} from '../utils/vectorSearch';

const COMPANY_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const COMPANY_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

const MOCK_EMBEDDING_STR = '[' + Array(1536).fill('0.1').join(',') + ']';
const MOCK_EMBEDDING_ARR = Array(1536).fill(0.1);

const MOCK_REFERENCE_ROW = {
    embedding: MOCK_EMBEDDING_STR,
    companyId: COMPANY_A,
    facilityId: 'facility-a',
};

const MOCK_RESULT_ROW = {
    id: 'chunk-1',
    documentId: 'doc-1',
    chunkIndex: 0,
    content: 'Some maintenance procedure',
    metadata: null,
    similarity: 0.9,
};

function buildMockPrisma(queryRawResults: unknown[][]) {
    let callIndex = 0;
    return {
        facility: {
            findFirst: vi.fn().mockResolvedValue({ id: 'facility-active' }),
        },
        $queryRawUnsafe: vi.fn(async (..._args: unknown[]) => {
            return queryRawResults[callIndex++] ?? [];
        }),
    } as any;
}

describe('vectorSearch — tenant isolation (R5)', () => {
    // ─── getNearestNeighbors — CO-1 regression ────────────────────────────
    describe('getNearestNeighbors', () => {
        it('CO-1 regression: initial lookup includes callerCompanyId in WHERE', async () => {
            // Mock: first call (reference lookup) returns the reference row
            //       second call (similarity search) returns one result
            const mockPrisma = buildMockPrisma([
                [MOCK_REFERENCE_ROW],
                [MOCK_RESULT_ROW],
            ]);

            await getNearestNeighbors(mockPrisma, 'embed-1', COMPANY_A, 3);

            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(2);

            // First call: the reference lookup
            const [refSql, refId, refCompanyId] = mockPrisma.$queryRawUnsafe.mock.calls[0];
            expect(refSql).toContain('"companyId" = $2');
            expect(refId).toBe('embed-1');
            expect(refCompanyId).toBe(COMPANY_A);
        });

        it('CO-1 regression: cross-tenant documentEmbeddingId throws "not found" (no disclosure)', async () => {
            // Mock: first call returns empty (simulates the cross-tenant document
            // not being visible to COMPANY_A's query since WHERE includes AND "companyId" = $2)
            const mockPrisma = buildMockPrisma([
                [], // reference lookup returns nothing for COMPANY_A
            ]);

            await expect(
                getNearestNeighbors(mockPrisma, 'embed-from-company-b', COMPANY_A, 3)
            ).rejects.toThrow('Document embedding not found');

            // Only the first query should have run — no similarity search leaked
            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
        });

        it('same-tenant lookup succeeds and returns results', async () => {
            const mockPrisma = buildMockPrisma([
                [MOCK_REFERENCE_ROW],
                [MOCK_RESULT_ROW],
            ]);

            const results = await getNearestNeighbors(mockPrisma, 'embed-1', COMPANY_A, 3);
            expect(results).toHaveLength(1);
            expect(results[0].id).toBe('chunk-1');
        });

        it('throws when callerCompanyId is empty string', async () => {
            const mockPrisma = buildMockPrisma([]);
            await expect(
                getNearestNeighbors(mockPrisma, 'embed-1', '', 3)
            ).rejects.toThrow('callerCompanyId is required');
        });
    });

    // ─── searchSimilarDocuments — companyId present in WHERE ──────────────
    describe('searchSimilarDocuments', () => {
        it('companyId is the first positional param and appears in WHERE', async () => {
            const mockPrisma = buildMockPrisma([[MOCK_RESULT_ROW]]);

            await searchSimilarDocuments(mockPrisma, {
                queryEmbedding: MOCK_EMBEDDING_ARR,
                companyId: COMPANY_A,
                facilityId: 'facility-a',
                limit: 5,
                threshold: 0.7,
            });

            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
            const callArgs = mockPrisma.$queryRawUnsafe.mock.calls[0];
            const sql = callArgs[0] as string;
            // searchSimilarDocuments params: [companyId($1), vectorString($2), distanceThreshold($3), ...]
            const companyIdParam = callArgs[1]; // $1 = companyId
            expect(sql).toContain('"companyId" = $1');
            expect(companyIdParam).toBe(COMPANY_A);
        });

        it('throws if companyId is missing', async () => {
            const mockPrisma = buildMockPrisma([[MOCK_RESULT_ROW]]);
            await expect(
                searchSimilarDocuments(mockPrisma, {
                    queryEmbedding: MOCK_EMBEDDING_ARR,
                    companyId: '',
                    facilityId: 'facility-a',
                })
            ).rejects.toThrow('companyId is required');
        });

        it('two companies never see each other\'s data (mock isolation check)', async () => {
            // Both companies' queries filter by companyId; we verify the param value
            const mockA = buildMockPrisma([[{ ...MOCK_RESULT_ROW, id: 'a-chunk' }]]);
            const mockB = buildMockPrisma([[{ ...MOCK_RESULT_ROW, id: 'b-chunk' }]]);

            const resultsA = await searchSimilarDocuments(mockA, {
                queryEmbedding: MOCK_EMBEDDING_ARR,
                companyId: COMPANY_A,
                facilityId: 'facility-a',
            });
            const resultsB = await searchSimilarDocuments(mockB, {
                queryEmbedding: MOCK_EMBEDDING_ARR,
                companyId: COMPANY_B,
                facilityId: 'facility-b',
            });

            expect(resultsA[0].id).toBe('a-chunk');
            expect(resultsB[0].id).toBe('b-chunk');

            const companyIdParamA = mockA.$queryRawUnsafe.mock.calls[0][1];
            const companyIdParamB = mockB.$queryRawUnsafe.mock.calls[0][1];
            expect(companyIdParamA).toBe(COMPANY_A);
            expect(companyIdParamB).toBe(COMPANY_B);
        });

        it('rejects an inactive facility before running vector SQL', async () => {
            const mockPrisma = buildMockPrisma([[MOCK_RESULT_ROW]]);
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            await expect(searchSimilarDocuments(mockPrisma, {
                queryEmbedding: MOCK_EMBEDDING_ARR,
                companyId: COMPANY_A,
                facilityId: 'facility-inactive',
            })).rejects.toThrow('active facility');
            expect(mockPrisma.$queryRawUnsafe).not.toHaveBeenCalled();
        });

        it('rejects a missing facility instead of running a tenant-wide query', async () => {
            const mockPrisma = buildMockPrisma([]);

            await expect(searchSimilarDocuments(mockPrisma, {
                queryEmbedding: MOCK_EMBEDDING_ARR,
                companyId: COMPANY_A,
            } as any)).rejects.toThrow('facilityId is required');

            expect(mockPrisma.$queryRawUnsafe).not.toHaveBeenCalled();
        });
    });

    // ─── hybridSearch — companyId present in WHERE ────────────────────────
    describe('hybridSearch', () => {
        it('companyId appears in WHERE for vector branch', async () => {
            // With textQuery provided, hybridSearch issues its own raw query
            const mockPrisma = buildMockPrisma([[MOCK_RESULT_ROW]]);

            await hybridSearch(mockPrisma, {
                queryEmbedding: MOCK_EMBEDDING_ARR,
                companyId: COMPANY_A,
                facilityId: 'facility-a',
                textQuery: 'maintenance procedure',
                limit: 5,
                threshold: 0.7,
            });

            expect(mockPrisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
            const callArgs = mockPrisma.$queryRawUnsafe.mock.calls[0];
            const sql = callArgs[0] as string;
            // hybridSearch params order: [companyId($1), vectorString($2), distanceThreshold($3), ...]
            const companyIdParam = callArgs[1]; // $1 = companyId
            expect(sql).toContain('"companyId" = $1');
            expect(sql).toContain('"facilityId" = $4');
            expect(sql).not.toContain('IS NULL');
            expect(companyIdParam).toBe(COMPANY_A);
        });
    });
});
