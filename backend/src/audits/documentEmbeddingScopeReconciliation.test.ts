import { describe, expect, it, vi } from 'vitest';
import { reconcileDocumentEmbeddingScopes } from './documentEmbeddingScopeReconciliation';

function facilityDocument(id: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
        companyId: 'company-1',
        facilityId: 'facility-a',
        systemId: null,
        system: null,
        partId: null,
        part: null,
        maintenanceRecordId: null,
        maintenanceRecord: null,
        workOrderId: null,
        workOrder: null,
        ...overrides,
    };
}

function database(rows: any[] = []) {
    const activeFacilities = new Map<string, boolean>([
        ['facility-a', true],
        ['facility-b', true],
        ['facility-inactive', false],
    ]);
    const db: any = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked' }]),
        $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => {
            const snapshot = rows.map((entry) => ({ ...entry }));
            try {
                return await callback(db);
            } catch (error) {
                rows.splice(0, rows.length, ...snapshot);
                throw error;
            }
        }),
        documentEmbedding: {
            findMany: vi.fn().mockResolvedValue(rows),
            findFirst: vi.fn().mockImplementation(async ({ where }: any) =>
                rows.find((candidate) => candidate.id === where.id && candidate.companyId !== 'company-2') ?? null
            ),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        facility: {
            findFirst: vi.fn().mockImplementation(async ({ where }: any) => {
                const isActive = activeFacilities.get(where.id);
                if (isActive === undefined) return null;
                return {
                    id: where.id,
                    companyId: where.companyId,
                    isActive,
                    deletedAt: null,
                };
            }),
        },
    } as any;
    return db;
}

function row(id: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
        documentId: null,
        sourceKey: `manual:${id}`,
        facilityId: 'facility-a',
        chunkIndex: 0,
        document: null,
        facility: null,
        ...overrides,
    };
}

describe('document embedding scope reconciliation', () => {
    it('reports every blocking category without deleting or merging rows', async () => {
        const rows = [
            row('doc-source-null', {
                documentId: 'document-a',
                sourceKey: null,
                document: facilityDocument('document-a'),
            }),
            row('manual-source-null', { sourceKey: null }),
            row('manual-facility-null', { facilityId: null }),
            row('detached', { documentId: 'missing-document', sourceKey: 'doc:missing-document' }),
            row('cross-tenant', {
                documentId: 'foreign-document',
                sourceKey: 'doc:foreign-document',
                document: facilityDocument('foreign-document', { companyId: 'company-2' }),
            }),
            row('ambiguous', {
                documentId: 'ambiguous-document',
                sourceKey: 'doc:ambiguous-document',
                document: facilityDocument('ambiguous-document', {
                    facilityId: null,
                    systemId: 'system-a',
                    system: null,
                }),
            }),
            row('inactive', { facilityId: 'facility-inactive', sourceKey: 'manual:inactive' }),
            row('canonical-mismatch', {
                documentId: 'document-b',
                facilityId: 'facility-b',
                sourceKey: 'old-source',
                document: facilityDocument('document-b'),
            }),
            row('invalid-source', { sourceKey: 'not-a-manual-key' }),
            row('duplicate-1', { sourceKey: 'manual:duplicate', chunkIndex: 4 }),
            row('duplicate-2', { sourceKey: 'manual:duplicate', chunkIndex: 4 }),
        ];
        const db = database(rows);

        const result = await reconcileDocumentEmbeddingScopes(db, 'company-1');

        expect(result.mode).toBe('DRY_RUN');
        expect(result.inspectedEmbeddingCount).toBe(rows.length);
        expect(result.counts).toMatchObject({
            NULL_SOURCE_KEY: 2,
            NULL_FACILITY: 1,
            DETACHED_DOCUMENT: 1,
            CROSS_TENANT_DOCUMENT_LINK: 1,
            AMBIGUOUS_DOCUMENT_SCOPE: 1,
            INACTIVE_OR_DELETED_FACILITY: 1,
            CANONICAL_SCOPE_MISMATCH: 1,
            INVALID_SOURCE_KEY: 4,
            DUPLICATE_MANUAL_SOURCE: 2,
        });
        expect(result.blockingFindingCount).toBeGreaterThan(0);
        expect(db.documentEmbedding.updateMany).not.toHaveBeenCalled();
    });

    it('repairs only deterministic rows, preserves manual sources, and is idempotent', async () => {
        const rows = [
            row('manual-legacy', { sourceKey: null }),
            row('manual-invalid', { sourceKey: 'manual:not-a-uuid' }),
            row('document-legacy', {
                documentId: 'document-a',
                sourceKey: null,
                document: facilityDocument('document-a'),
            }),
            row('document-rescope', {
                documentId: 'document-b',
                facilityId: 'facility-b',
                sourceKey: 'doc:document-b',
                document: facilityDocument('document-b'),
            }),
        ];
        const db = database(rows);
        db.documentEmbedding.updateMany.mockImplementation(async ({ where, data }: any) => {
            const target = rows.find((candidate) => candidate.id === where.id);
            if (target) Object.assign(target, data);
            return { count: target ? 1 : 0 };
        });
        const enqueueDocument = vi.fn().mockResolvedValue(true);

        const first = await reconcileDocumentEmbeddingScopes(db, 'company-1', {
            apply: true,
            confirmCompanyId: 'company-1',
            enqueueDocument,
        });

        expect(first.repairedEmbeddingCount).toBe(4);
        expect(first.requeuedDocumentCount).toBe(1);
        expect(rows[0]).toMatchObject({ sourceKey: 'manual:legacy:manual-legacy', facilityId: 'facility-a' });
        expect(rows[1]).toMatchObject({ sourceKey: 'manual:legacy:manual-invalid', facilityId: 'facility-a' });
        expect(rows[2]).toMatchObject({ sourceKey: 'doc:document-a', facilityId: 'facility-a' });
        expect(rows[3]).toMatchObject({ sourceKey: 'doc:document-b', facilityId: 'facility-a' });
        expect(db.documentEmbedding.updateMany).toHaveBeenCalledTimes(4);

        db.documentEmbedding.findMany.mockResolvedValue(rows);
        const second = await reconcileDocumentEmbeddingScopes(db, 'company-1', {
            apply: true,
            confirmCompanyId: 'company-1',
            enqueueDocument,
        });

        expect(second.findingCount).toBe(0);
        expect(second.repairedEmbeddingCount).toBe(0);
        expect(second.requeuedDocumentCount).toBe(0);
        expect(db.documentEmbedding.updateMany).toHaveBeenCalledTimes(4);
    });

    it('paginates with an opaque id cursor and never uses destructive delegates', async () => {
        const db = database();
        const pages = [[row('d1')], [row('d2')], []];
        db.documentEmbedding.findMany.mockImplementation(async ({ cursor }: any) => (
            pages[cursor ? Number(cursor.id.slice(1)) : 0]
        ));

        const result = await reconcileDocumentEmbeddingScopes(db, 'company-1', { batchSize: 1 });

        expect(result.inspectedEmbeddingCount).toBe(2);
        expect(db.documentEmbedding.findMany).toHaveBeenCalledTimes(3);
        expect(db.documentEmbedding.findMany.mock.calls[1][0]).toMatchObject({
            cursor: { id: 'd1' },
            skip: 1,
        });
        expect(db.documentEmbedding).not.toHaveProperty('deleteMany');
    });

    it('requires exact tenant confirmation before APPLY', async () => {
        const db = database([row('manual-legacy', { sourceKey: null })]);

        await expect(reconcileDocumentEmbeddingScopes(db, 'company-1', { apply: true }))
            .rejects.toThrow('confirmCompanyId');
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.documentEmbedding.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a canonical rescope without a re-embedding queue and leaves rows unchanged', async () => {
        const rows = [row('document-rescope', {
            documentId: 'document-a',
            facilityId: 'facility-b',
            sourceKey: 'doc:document-a',
            document: facilityDocument('document-a'),
        })];
        const db = database(rows);

        await expect(reconcileDocumentEmbeddingScopes(db, 'company-1', {
            apply: true,
            confirmCompanyId: 'company-1',
        })).rejects.toThrow('Re-embedding queue is required');

        expect(rows[0]).toMatchObject({ facilityId: 'facility-b', sourceKey: 'doc:document-a' });
        expect(db.documentEmbedding.updateMany).not.toHaveBeenCalled();
    });

    it('rolls back all repairs when a later re-embedding enqueue fails', async () => {
        const rows = [
            row('document-a-repair', {
                documentId: 'document-a',
                facilityId: 'facility-b',
                sourceKey: 'legacy-a',
                document: facilityDocument('document-a'),
            }),
            row('document-b-repair', {
                documentId: 'document-b',
                facilityId: 'facility-b',
                sourceKey: 'legacy-b',
                document: facilityDocument('document-b'),
            }),
        ];
        const db = database(rows);
        const enqueueDocument = vi.fn()
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false);

        await expect(reconcileDocumentEmbeddingScopes(db, 'company-1', {
            apply: true,
            confirmCompanyId: 'company-1',
            enqueueDocument,
        })).rejects.toThrow('Failed to enqueue document');

        expect(rows).toMatchObject([
            { facilityId: 'facility-b', sourceKey: 'legacy-a' },
            { facilityId: 'facility-b', sourceKey: 'legacy-b' },
        ]);
        expect(db.documentEmbedding.updateMany).toHaveBeenCalledTimes(1);
    });
});
