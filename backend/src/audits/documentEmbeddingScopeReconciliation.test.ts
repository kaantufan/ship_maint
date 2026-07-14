import { describe, expect, it, vi } from 'vitest';
import { reconcileDocumentEmbeddingScopes } from './documentEmbeddingScopeReconciliation';

function document(id: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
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

function database() {
    const db = {
        document: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
        },
        documentEmbedding: {
            count: vi.fn().mockResolvedValue(0),
            groupBy: vi.fn().mockResolvedValue([]),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        facility: {
            findMany: vi.fn().mockResolvedValue([{ id: 'facility-a' }]),
            findFirst: vi.fn().mockResolvedValue({ id: 'facility-a' }),
        },
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked-row' }]),
        $transaction: vi.fn(),
    } as any;
    db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
    return db;
}

describe('document embedding scope reconciliation', () => {
    it('audits global, cross-tenant, stale, organization-wide, and invalid rows read-only', async () => {
        const db = database();
        db.documentEmbedding.count
            .mockResolvedValueOnce(1)
            .mockResolvedValueOnce(1);
        db.document.findMany.mockResolvedValue([
            document('document-a'),
            document('organization-wide', { facilityId: null }),
            document('invalid-parent', {
                facilityId: null,
                systemId: 'missing-system',
                system: null,
            }),
        ]);
        db.documentEmbedding.groupBy.mockResolvedValue([
            { documentId: 'document-a', facilityId: null, _count: { _all: 2 } },
            { documentId: 'organization-wide', facilityId: null, _count: { _all: 3 } },
            { documentId: 'invalid-parent', facilityId: 'facility-a', _count: { _all: 4 } },
        ]);

        const result = await reconcileDocumentEmbeddingScopes(db, 'company-1');

        expect(result).toMatchObject({
            mode: 'DRY_RUN',
            inspectedDocumentCount: 3,
            findingCount: 5,
            affectedEmbeddingCount: 11,
            repairedEmbeddingCount: 0,
            requeuedDocumentCount: 0,
        });
        expect(result.findings.map((finding) => finding.reason)).toEqual([
            'UNSCOPED_TEXT_EMBEDDING',
            'CROSS_TENANT_DOCUMENT_LINK',
            'STALE_FACILITY',
            'ORGANIZATION_WIDE_DOCUMENT',
            'INVALID_DOCUMENT_SCOPE',
        ]);
        expect(db.documentEmbedding.count).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                where: expect.objectContaining({ companyId: 'company-1' }),
            }),
        );
        expect(db.documentEmbedding.updateMany).not.toHaveBeenCalled();
        expect(db.documentEmbedding.deleteMany).not.toHaveBeenCalled();
    });

    it('repairs exact stale rows once, requeues once, then a second apply is a no-op', async () => {
        const db = database();
        const facilityDocument = document('document-a');
        const organizationWide = document('organization-wide', { facilityId: null });
        let unscopedCount = 1;
        let foreignIds = ['foreign-link-1'];
        let groups = [
            { documentId: 'document-a', facilityId: null as string | null, _count: { _all: 2 } },
            { documentId: 'document-a', facilityId: 'facility-a' as string | null, _count: { _all: 1 } },
            { documentId: 'organization-wide', facilityId: null as string | null, _count: { _all: 3 } },
        ];

        db.documentEmbedding.count.mockImplementation(async ({ where }: any) => (
            where.documentId === null ? unscopedCount : foreignIds.length
        ));
        db.document.findMany.mockImplementation(async () => {
            const idsWithEmbeddings = new Set(groups.map((group) => group.documentId));
            return [facilityDocument, organizationWide]
                .filter((item) => idsWithEmbeddings.has(item.id));
        });
        db.documentEmbedding.groupBy.mockImplementation(async ({ where }: any) => (
            groups.filter((group) => where.documentId.in.includes(group.documentId))
        ));
        db.document.findFirst.mockImplementation(async ({ where }: any) => (
            where.id === 'document-a' ? facilityDocument : organizationWide
        ));
        db.documentEmbedding.updateMany.mockImplementation(async ({ where }: any) => {
            const stale = groups
                .filter((group) => group.documentId === where.documentId)
                .filter((group) => group.facilityId !== 'facility-a')
                .reduce((total, group) => total + group._count._all, 0);
            groups = groups
                .filter((group) => group.documentId !== where.documentId)
                .concat({
                    documentId: where.documentId,
                    facilityId: 'facility-a',
                    _count: { _all: 3 },
                });
            return { count: stale };
        });
        db.documentEmbedding.deleteMany.mockImplementation(async ({ where }: any) => {
            if (where.documentId === null) {
                const count = unscopedCount;
                unscopedCount = 0;
                return { count };
            }
            if (where.documentId?.not === null) {
                const count = foreignIds.length;
                foreignIds = [];
                return { count };
            }
            const count = groups
                .filter((group) => group.documentId === where.documentId)
                .reduce((total, group) => total + group._count._all, 0);
            groups = groups.filter((group) => group.documentId !== where.documentId);
            return { count };
        });
        const enqueueDocument = vi.fn().mockResolvedValue(true);

        const first = await reconcileDocumentEmbeddingScopes(db, 'company-1', {
            apply: true,
            enqueueDocument,
        });
        const mutationCallsAfterFirst = db.documentEmbedding.updateMany.mock.calls.length
            + db.documentEmbedding.deleteMany.mock.calls.length;
        const second = await reconcileDocumentEmbeddingScopes(db, 'company-1', {
            apply: true,
            enqueueDocument,
        });

        expect(first).toMatchObject({
            mode: 'APPLY',
            repairedEmbeddingCount: 7,
            requeuedDocumentCount: 1,
        });
        expect(db.documentEmbedding.updateMany).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                documentId: 'document-a',
                OR: [
                    { facilityId: null },
                    { facilityId: { not: 'facility-a' } },
                ],
            },
            data: { facilityId: 'facility-a' },
        });
        expect(enqueueDocument).toHaveBeenCalledOnce();
        expect(enqueueDocument).toHaveBeenCalledWith('document-a', 'facility-a');
        expect(second).toMatchObject({
            findingCount: 0,
            affectedEmbeddingCount: 0,
            repairedEmbeddingCount: 0,
            requeuedDocumentCount: 0,
        });
        expect(
            db.documentEmbedding.updateMany.mock.calls.length
            + db.documentEmbedding.deleteMany.mock.calls.length,
        ).toBe(mutationCallsAfterFirst);
    });

    it('paginates documents and batch-loads embedding/facility state', async () => {
        const db = database();
        const documents = [document('d1'), document('d2'), document('d3')];
        db.document.findMany.mockImplementation(async ({ cursor }: any) => (
            cursor ? [documents[2]] : documents.slice(0, 2)
        ));
        db.documentEmbedding.groupBy.mockImplementation(async ({ where }: any) => (
            where.documentId.in.map((documentId: string) => ({
                documentId,
                facilityId: 'facility-a',
                _count: { _all: 1 },
            }))
        ));

        const result = await reconcileDocumentEmbeddingScopes(db, 'company-1', {
            batchSize: 2,
        });

        expect(result.inspectedDocumentCount).toBe(3);
        expect(result.findingCount).toBe(0);
        expect(db.document.findMany).toHaveBeenCalledTimes(2);
        expect(db.document.findMany.mock.calls[1][0]).toMatchObject({
            cursor: { id: 'd2' },
            skip: 1,
        });
        expect(db.documentEmbedding.groupBy).toHaveBeenCalledTimes(2);
        expect(db.facility.findMany).toHaveBeenCalledTimes(2);
    });
});
