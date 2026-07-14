import { Prisma } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import {
    DOCUMENT_FACILITY_INCLUDE,
    DocumentFacilityLinks,
    resolveDocumentFacilityScope,
} from '../services/facilityScopeService';

export type EmbeddingScopeFindingReason =
    | 'UNSCOPED_TEXT_EMBEDDING'
    | 'CROSS_TENANT_DOCUMENT_LINK'
    | 'STALE_FACILITY'
    | 'ORGANIZATION_WIDE_DOCUMENT'
    | 'INVALID_DOCUMENT_SCOPE'
    | 'INACTIVE_FACILITY';

export type EmbeddingScopeFinding = {
    documentId: string | null;
    reason: EmbeddingScopeFindingReason;
    embeddingCount: number;
    expectedFacilityId: string | null;
    action: 'RESCOPE' | 'QUARANTINE';
};

export type DocumentEmbeddingScopeReconciliationResult = {
    companyId: string;
    mode: 'DRY_RUN' | 'APPLY';
    inspectedDocumentCount: number;
    findingCount: number;
    affectedEmbeddingCount: number;
    repairedEmbeddingCount: number;
    requeuedDocumentCount: number;
    findings: EmbeddingScopeFinding[];
};

type AuditedDocument = DocumentFacilityLinks & { id: string };

type RepairOutcome = {
    repairedEmbeddingCount: number;
    facilityId: string | null;
};

async function lockCurrentDocumentGraph(
    tx: any,
    companyId: string,
    documentId: string,
): Promise<DocumentFacilityLinks | null> {
    const locked = await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "documents"
        WHERE "id" = ${documentId} AND "companyId" = ${companyId}
        FOR UPDATE
    `) as Array<{ id: string }>;
    if (locked.length === 0) return null;

    const ids = await tx.document.findFirst({
        where: { id: documentId },
        select: {
            systemId: true,
            partId: true,
            maintenanceRecordId: true,
            workOrderId: true,
        },
    });
    if (!ids) return null;

    if (ids.systemId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "systems"
            WHERE "id" = ${ids.systemId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
    if (ids.partId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "parts"
            WHERE "id" = ${ids.partId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
    if (ids.maintenanceRecordId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "maintenance_records"
            WHERE "id" = ${ids.maintenanceRecordId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }
    if (ids.workOrderId) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "work_orders"
            WHERE "id" = ${ids.workOrderId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
    }

    return tx.document.findFirst({
        where: { id: documentId },
        include: DOCUMENT_FACILITY_INCLUDE,
    });
}

async function applyDocumentRepair(
    db: TenantPrismaClient,
    companyId: string,
    documentId: string,
): Promise<RepairOutcome> {
    return db.$transaction(async (tx) => {
        const currentDocument = await lockCurrentDocumentGraph(tx, companyId, documentId);
        if (!currentDocument) return { repairedEmbeddingCount: 0, facilityId: null };

        const scope = resolveDocumentFacilityScope(currentDocument);
        if (scope.kind !== 'facility') {
            const deleted = await tx.documentEmbedding.deleteMany({
                where: { companyId, documentId },
            });
            return { repairedEmbeddingCount: deleted.count, facilityId: null };
        }

        await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "facilities"
            WHERE "id" = ${scope.facilityId} AND "companyId" = ${companyId}
            FOR UPDATE
        `);
        const activeFacility = await tx.facility.findFirst({
            where: { id: scope.facilityId, deletedAt: null, isActive: true },
            select: { id: true },
        });
        if (!activeFacility) {
            const deleted = await tx.documentEmbedding.deleteMany({
                where: { companyId, documentId },
            });
            return { repairedEmbeddingCount: deleted.count, facilityId: null };
        }

        const updated = await tx.documentEmbedding.updateMany({
            where: {
                companyId,
                documentId,
                OR: [
                    { facilityId: null },
                    { facilityId: { not: scope.facilityId } },
                ],
            },
            data: { facilityId: scope.facilityId },
        });
        return {
            repairedEmbeddingCount: updated.count,
            facilityId: scope.facilityId,
        };
    });
}

/**
 * Audit and optionally repair legacy document embeddings for one tenant.
 * Dry-run is the default. Quarantine means deleting only regenerable vector
 * rows; the source document and its protected file are never modified.
 */
export async function reconcileDocumentEmbeddingScopes(
    db: TenantPrismaClient,
    companyId: string,
    options: {
        apply?: boolean;
        batchSize?: number;
        enqueueDocument?: (documentId: string, facilityId: string) => Promise<boolean>;
    } = {},
): Promise<DocumentEmbeddingScopeReconciliationResult> {
    const apply = options.apply === true;
    const batchSize = Math.min(Math.max(options.batchSize ?? 100, 1), 500);
    const findings: EmbeddingScopeFinding[] = [];
    let inspectedDocumentCount = 0;

    // documentId is intentionally nullable for generated/manual text. Keep
    // valid facility-scoped text rows; quarantine only legacy global NULLs.
    const detachedCount = await db.documentEmbedding.count({
        where: { companyId, documentId: null, facilityId: null },
    });
    if (detachedCount > 0) {
        findings.push({
            documentId: null,
            reason: 'UNSCOPED_TEXT_EMBEDDING',
            embeddingCount: detachedCount,
            expectedFacilityId: null,
            action: 'QUARANTINE',
        });
    }

    // A plain FK does not enforce that DocumentEmbedding.companyId matches the
    // linked Document.companyId. Detect corrupted cross-tenant links explicitly
    // before document-scoped batching and redact the foreign document id.
    const crossTenantWhere: Prisma.DocumentEmbeddingWhereInput = {
        companyId,
        documentId: { not: null },
        OR: [
            { document: { is: null } },
            { document: { is: { companyId: { not: companyId } } } },
        ],
    };
    const foreignEmbeddingCount = await db.documentEmbedding.count({
        where: crossTenantWhere,
    });
    if (foreignEmbeddingCount > 0) {
        findings.push({
            documentId: null,
            reason: 'CROSS_TENANT_DOCUMENT_LINK',
            embeddingCount: foreignEmbeddingCount,
            expectedFacilityId: null,
            action: 'QUARANTINE',
        });
    }

    let documentCursor: string | undefined;
    while (true) {
        const documents = await db.document.findMany({
            where: { embeddings: { some: { companyId } } },
            include: DOCUMENT_FACILITY_INCLUDE,
            orderBy: { id: 'asc' },
            take: batchSize,
            ...(documentCursor ? { cursor: { id: documentCursor }, skip: 1 } : {}),
        }) as unknown as AuditedDocument[];
        if (documents.length === 0) break;
        inspectedDocumentCount += documents.length;

        const documentIds = documents.map(({ id }) => id);
        const embeddingGroups = await db.documentEmbedding.groupBy({
            by: ['documentId', 'facilityId'],
            where: { companyId, documentId: { in: documentIds } },
            _count: { _all: true },
        }) as Array<{
            documentId: string | null;
            facilityId: string | null;
            _count: { _all: number };
        }>;
        const groupsByDocument = new Map<string, typeof embeddingGroups>();
        for (const group of embeddingGroups) {
            if (!group.documentId) continue;
            const current = groupsByDocument.get(group.documentId) ?? [];
            current.push(group);
            groupsByDocument.set(group.documentId, current);
        }

        const scopes = new Map(documents.map((document) => [
            document.id,
            resolveDocumentFacilityScope(document),
        ]));
        const candidateFacilityIds = [...new Set(
            [...scopes.values()]
                .filter((scope) => scope.kind === 'facility')
                .map((scope) => scope.facilityId),
        )];
        const activeFacilities = candidateFacilityIds.length > 0
            ? await db.facility.findMany({
                where: {
                    id: { in: candidateFacilityIds },
                    deletedAt: null,
                    isActive: true,
                },
                select: { id: true },
            })
            : [];
        const activeFacilityIds = new Set(activeFacilities.map(({ id }) => id));

        for (const document of documents) {
            const scope = scopes.get(document.id)!;
            const groups = groupsByDocument.get(document.id) ?? [];
            const totalCount = groups.reduce((total, group) => total + group._count._all, 0);
            if (totalCount === 0) continue;

            if (scope.kind === 'organization-wide') {
                findings.push({
                    documentId: document.id,
                    reason: 'ORGANIZATION_WIDE_DOCUMENT',
                    embeddingCount: totalCount,
                    expectedFacilityId: null,
                    action: 'QUARANTINE',
                });
                continue;
            }
            if (scope.kind === 'invalid') {
                findings.push({
                    documentId: document.id,
                    reason: 'INVALID_DOCUMENT_SCOPE',
                    embeddingCount: totalCount,
                    expectedFacilityId: null,
                    action: 'QUARANTINE',
                });
                continue;
            }
            if (!activeFacilityIds.has(scope.facilityId)) {
                findings.push({
                    documentId: document.id,
                    reason: 'INACTIVE_FACILITY',
                    embeddingCount: totalCount,
                    expectedFacilityId: null,
                    action: 'QUARANTINE',
                });
                continue;
            }

            const staleCount = groups
                .filter((group) => group.facilityId !== scope.facilityId)
                .reduce((total, group) => total + group._count._all, 0);
            if (staleCount > 0) {
                findings.push({
                    documentId: document.id,
                    reason: 'STALE_FACILITY',
                    embeddingCount: staleCount,
                    expectedFacilityId: scope.facilityId,
                    action: 'RESCOPE',
                });
            }
        }

        if (documents.length < batchSize) break;
        documentCursor = documents[documents.length - 1].id;
    }

    let repairedEmbeddingCount = 0;
    let requeuedDocumentCount = 0;
    if (apply) {
        if (detachedCount > 0) {
            const deleted = await db.documentEmbedding.deleteMany({
                where: { companyId, documentId: null, facilityId: null },
            });
            repairedEmbeddingCount += deleted.count;
        }
        if (foreignEmbeddingCount > 0) {
            const deleted = await db.documentEmbedding.deleteMany({
                where: crossTenantWhere,
            });
            repairedEmbeddingCount += deleted.count;
        }
        for (const documentId of new Set(
            findings.flatMap((finding) => finding.documentId ? [finding.documentId] : []),
        )) {
            const finding = findings.find((candidate) => candidate.documentId === documentId)!;
            if (
                finding.action === 'RESCOPE'
                && finding.expectedFacilityId
                && options.enqueueDocument
            ) {
                const queued = await options.enqueueDocument(
                    documentId,
                    finding.expectedFacilityId,
                );
                if (!queued) {
                    throw new Error(`Failed to enqueue document ${documentId} for re-embedding`);
                }
                requeuedDocumentCount += 1;
            }
            const outcome = await applyDocumentRepair(db, companyId, documentId);
            repairedEmbeddingCount += outcome.repairedEmbeddingCount;
        }
    }

    return {
        companyId,
        mode: apply ? 'APPLY' : 'DRY_RUN',
        inspectedDocumentCount,
        findingCount: findings.length,
        affectedEmbeddingCount: findings.reduce(
            (total, finding) => total + finding.embeddingCount,
            0,
        ),
        repairedEmbeddingCount,
        requeuedDocumentCount,
        findings,
    };
}
