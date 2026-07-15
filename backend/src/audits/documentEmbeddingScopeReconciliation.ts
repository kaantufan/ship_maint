import { Prisma } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import {
    DOCUMENT_FACILITY_INCLUDE,
    DocumentFacilityLinks,
    resolveDocumentFacilityScope,
} from '../services/facilityScopeService';

/** Reasons which block the CP4-E NOT NULL/FK contract. */
export type EmbeddingScopeFindingReason =
    | 'NULL_SOURCE_KEY'
    | 'NULL_FACILITY'
    | 'DETACHED_DOCUMENT'
    | 'CROSS_TENANT_DOCUMENT_LINK'
    | 'CROSS_TENANT_FACILITY_LINK'
    | 'AMBIGUOUS_DOCUMENT_SCOPE'
    | 'INACTIVE_OR_DELETED_FACILITY'
    | 'CANONICAL_SCOPE_MISMATCH'
    | 'INVALID_SOURCE_KEY'
    | 'DUPLICATE_MANUAL_SOURCE';

export type EmbeddingScopeFinding = {
    embeddingId: string | null;
    documentId: string | null;
    reason: EmbeddingScopeFindingReason;
    embeddingCount: number;
    expectedFacilityId: string | null;
    action: 'REPAIR' | 'BLOCK';
};

export type EmbeddingScopeCounts = Record<EmbeddingScopeFindingReason, number>;

export type DocumentEmbeddingScopeReconciliationResult = {
    companyId: string;
    mode: 'DRY_RUN' | 'APPLY';
    inspectedEmbeddingCount: number;
    /** Kept for compatibility with the earlier document-batched audit output. */
    inspectedDocumentCount: number;
    findingCount: number;
    affectedEmbeddingCount: number;
    repairedEmbeddingCount: number;
    requeuedDocumentCount: number;
    blockingFindingCount: number;
    blockingEmbeddingCount: number;
    counts: EmbeddingScopeCounts;
    findings: EmbeddingScopeFinding[];
};

type EmbeddingRow = {
    id: string;
    documentId: string | null;
    sourceKey: string | null;
    facilityId: string | null;
    chunkIndex: number;
    companyId?: string;
    document?: (DocumentFacilityLinks & { id: string; companyId?: string | null }) | null;
    facility?: { id: string; companyId?: string | null; isActive?: boolean; deletedAt?: Date | null } | null;
};

const REASONS: EmbeddingScopeFindingReason[] = [
    'NULL_SOURCE_KEY',
    'NULL_FACILITY',
    'DETACHED_DOCUMENT',
    'CROSS_TENANT_DOCUMENT_LINK',
    'CROSS_TENANT_FACILITY_LINK',
    'AMBIGUOUS_DOCUMENT_SCOPE',
    'INACTIVE_OR_DELETED_FACILITY',
    'CANONICAL_SCOPE_MISMATCH',
    'INVALID_SOURCE_KEY',
    'DUPLICATE_MANUAL_SOURCE',
];

function emptyCounts(): EmbeddingScopeCounts {
    return Object.fromEntries(REASONS.map((reason) => [reason, 0])) as EmbeddingScopeCounts;
}

function addFinding(
    findings: EmbeddingScopeFinding[],
    counts: EmbeddingScopeCounts,
    row: EmbeddingRow,
    reason: EmbeddingScopeFindingReason,
    action: EmbeddingScopeFinding['action'],
    expectedFacilityId: string | null = null,
): void {
    findings.push({
        embeddingId: row.id ?? null,
        documentId: row.documentId ?? null,
        reason,
        embeddingCount: 1,
        expectedFacilityId,
        action,
    });
    counts[reason] += 1;
}

function isManualSourceKey(sourceKey: string | null): boolean {
    return typeof sourceKey === 'string'
        && (/^manual:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sourceKey)
            || /^manual:legacy:[^\s:]+$/.test(sourceKey));
}

function legacyManualSourceKey(embeddingId: string): string {
    return `manual:legacy:${embeddingId}`;
}

async function loadRows(
    db: TenantPrismaClient,
    companyId: string,
    batchSize: number,
): Promise<EmbeddingRow[]> {
    const rows: EmbeddingRow[] = [];
    let cursor: string | undefined;
    while (true) {
        const page = await (db.documentEmbedding as any).findMany({
            where: { companyId },
            include: {
                document: { include: DOCUMENT_FACILITY_INCLUDE },
                facility: {
                    select: { id: true, companyId: true, isActive: true, deletedAt: true },
                },
            },
            orderBy: { id: 'asc' },
            take: batchSize,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        }) as EmbeddingRow[];
        rows.push(...page);
        if (page.length < batchSize) break;
        cursor = page[page.length - 1]?.id;
        if (!cursor) break;
    }
    return rows;
}

async function isActiveFacility(
    db: TenantPrismaClient,
    companyId: string,
    facilityId: string | null,
): Promise<boolean> {
    if (!facilityId) return false;
    const facility = await (db.facility as any).findFirst({
        where: { id: facilityId, companyId, _includeDeleted: true },
        select: { id: true, companyId: true, isActive: true, deletedAt: true },
    }) as { id: string; companyId?: string; isActive?: boolean; deletedAt?: Date | null } | null;
    return Boolean(
        facility
        && facility.companyId === companyId
        && facility.isActive !== false
        && facility.deletedAt == null,
    );
}

/**
 * Reconcile embedding scope without destructive cleanup.
 *
 * The old audit deleted rows that it could not safely scope. That is not an
 * acceptable migration strategy: vectors are derived data, but a source row
 * can still be the only evidence needed for a later repair. This audit only
 * writes deterministic sourceKey/facility repairs; every ambiguous, detached,
 * cross-tenant, or inactive row remains in place and blocks the contract.
 */
export async function reconcileDocumentEmbeddingScopes(
    db: TenantPrismaClient,
    companyId: string,
    options: {
        apply?: boolean;
        /** APPLY is an operator action and requires an exact tenant confirmation. */
        confirmCompanyId?: string;
        batchSize?: number;
        enqueueDocument?: (documentId: string, facilityId: string) => Promise<boolean>;
    } = {},
): Promise<DocumentEmbeddingScopeReconciliationResult> {
    const apply = options.apply === true;
    if (apply && options.confirmCompanyId !== companyId) {
        throw new Error('APPLY requires confirmCompanyId to exactly match companyId');
    }
    const batchSize = Math.min(Math.max(options.batchSize ?? 100, 1), 500);
    const rows = await loadRows(db, companyId, batchSize);
    const findings: EmbeddingScopeFinding[] = [];
    const counts = emptyCounts();
    const safeRepairs = new Map<string, {
        sourceKey: string;
        facilityId: string;
        documentId: string | null;
        rescope: boolean;
        originalSourceKey: string | null;
        originalFacilityId: string | null;
    }>();
    const activeFacilityCache = new Map<string, boolean>();

    const active = async (facilityId: string | null): Promise<boolean> => {
        if (!facilityId) return false;
        const cached = activeFacilityCache.get(facilityId);
        if (cached !== undefined) return cached;
        const value = await isActiveFacility(db, companyId, facilityId);
        activeFacilityCache.set(facilityId, value);
        return value;
    };

    for (const row of rows) {
        const document = row.document;

        if (row.documentId && !document) {
            addFinding(findings, counts, row, 'DETACHED_DOCUMENT', 'BLOCK');
            continue;
        }
        if (document?.companyId && document.companyId !== companyId) {
            addFinding(findings, counts, row, 'CROSS_TENANT_DOCUMENT_LINK', 'BLOCK');
            continue;
        }
        if (row.facility?.companyId && row.facility.companyId !== companyId) {
            addFinding(findings, counts, row, 'CROSS_TENANT_FACILITY_LINK', 'BLOCK');
            continue;
        }
        if (!row.facilityId) {
            addFinding(findings, counts, row, 'NULL_FACILITY', 'BLOCK');
        }

        if (document) {
            const scope = resolveDocumentFacilityScope(document);
            if (scope.kind !== 'facility') {
                addFinding(findings, counts, row, 'AMBIGUOUS_DOCUMENT_SCOPE', 'BLOCK');
                continue;
            }

            const expectedFacilityId = scope.facilityId;
            if (!(await active(expectedFacilityId))) {
                addFinding(
                    findings,
                    counts,
                    row,
                    'INACTIVE_OR_DELETED_FACILITY',
                    'BLOCK',
                    expectedFacilityId,
                );
                continue;
            }

            const expectedSourceKey = `doc:${document.id}`;
            const needsRescope = row.facilityId !== expectedFacilityId;
            if (needsRescope) {
                addFinding(
                    findings,
                    counts,
                    row,
                    'CANONICAL_SCOPE_MISMATCH',
                    'REPAIR',
                    expectedFacilityId,
                );
            }
            if (row.sourceKey == null) {
                addFinding(findings, counts, row, 'NULL_SOURCE_KEY', 'REPAIR', expectedFacilityId);
            } else if (row.sourceKey !== expectedSourceKey) {
                addFinding(findings, counts, row, 'INVALID_SOURCE_KEY', 'REPAIR', expectedFacilityId);
            }
            if (needsRescope || row.sourceKey !== expectedSourceKey) {
                safeRepairs.set(row.id, {
                    sourceKey: expectedSourceKey,
                    facilityId: expectedFacilityId,
                    documentId: document.id,
                    rescope: needsRescope,
                    originalSourceKey: row.sourceKey,
                    originalFacilityId: row.facilityId,
                });
            }
            continue;
        }

        // Manual text is supported only when it already has a concrete active
        // facility. A null facility is retained and blocks the contract.
        if (!(await active(row.facilityId))) {
            if (row.facilityId) {
                addFinding(findings, counts, row, 'INACTIVE_OR_DELETED_FACILITY', 'BLOCK');
            }
            continue;
        }

        const expectedSourceKey = row.sourceKey && isManualSourceKey(row.sourceKey)
            ? row.sourceKey
            : legacyManualSourceKey(row.id);
        if (row.sourceKey == null) {
            addFinding(findings, counts, row, 'NULL_SOURCE_KEY', 'REPAIR', row.facilityId);
        } else if (!isManualSourceKey(row.sourceKey)) {
            addFinding(findings, counts, row, 'INVALID_SOURCE_KEY', 'REPAIR', row.facilityId);
        }
        if (row.sourceKey !== expectedSourceKey) {
            safeRepairs.set(row.id, {
                sourceKey: expectedSourceKey,
                facilityId: row.facilityId!,
                documentId: null,
                rescope: false,
                originalSourceKey: row.sourceKey,
                originalFacilityId: row.facilityId,
            });
        }
    }

    // Detect manual duplicates before attempting a unique-index contract. No
    // row is merged or deleted; an operator must decide which source is valid.
    const manualKeys = new Map<string, EmbeddingRow[]>();
    for (const row of rows) {
        if (row.documentId !== null || !row.facilityId) continue;
        const key = `${companyId}\u0000${row.facilityId}\u0000${row.sourceKey ?? legacyManualSourceKey(row.id)}\u0000${row.chunkIndex}`;
        const group = manualKeys.get(key) ?? [];
        group.push(row);
        manualKeys.set(key, group);
    }
    for (const group of manualKeys.values()) {
        if (group.length < 2) continue;
        for (const row of group) {
            addFinding(findings, counts, row, 'DUPLICATE_MANUAL_SOURCE', 'BLOCK', row.facilityId);
        }
    }

    let repairedEmbeddingCount = 0;
    let requeuedDocumentCount = 0;
    const requeued = new Set<string>();
    if (apply && safeRepairs.size > 0) {
        await db.$transaction(async (tx: any) => {
            // Serialize reconciliation APPLY per tenant. The lock is released
            // automatically by PostgreSQL on commit or rollback.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`document-embedding-scope:${companyId}`}, 0))`;

            for (const [embeddingId, repair] of safeRepairs) {
                // Lock the canonical parent rows as well as the embedding. A
                // facility move/document edit that participates in the same
                // row locks must wait, so a dry-run scope cannot be committed
                // over a concurrent parent change.
                if (repair.documentId) {
                    const lockedDocument = await tx.$queryRaw(Prisma.sql`
                        SELECT "id"
                        FROM "documents"
                        WHERE "id" = ${repair.documentId}
                          AND "companyId" = ${companyId}
                        FOR UPDATE
                    `) as Array<{ id: string }>;
                    if (lockedDocument.length === 0) {
                        throw new Error(`Document ${repair.documentId} disappeared during APPLY`);
                    }
                }
                const lockedFacility = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "facilities"
                    WHERE "id" = ${repair.facilityId}
                      AND "companyId" = ${companyId}
                    FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedFacility.length === 0) {
                    throw new Error(`Facility ${repair.facilityId} disappeared during APPLY`);
                }

                // Keep parent-before-child lock ordering consistent with the
                // document worker, avoiding a document/embedding deadlock when
                // an APPLY races a queued re-embedding job.
                const locked = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "document_embeddings"
                    WHERE "id" = ${embeddingId}
                      AND "companyId" = ${companyId}
                    FOR UPDATE
                `) as Array<{ id: string }>;
                if (locked.length === 0) {
                    throw new Error(`Embedding ${embeddingId} disappeared during APPLY`);
                }

                const current = await tx.documentEmbedding.findFirst({
                    where: { id: embeddingId, companyId },
                    include: {
                        document: { include: DOCUMENT_FACILITY_INCLUDE },
                        facility: {
                            select: { id: true, companyId: true, isActive: true, deletedAt: true },
                        },
                    },
                }) as EmbeddingRow | null;
                if (!current) {
                    throw new Error(`Embedding ${embeddingId} disappeared during APPLY`);
                }

                // A concurrent repair may have already produced the exact
                // target. Treat that as idempotent; never enqueue twice.
                if (current.sourceKey === repair.sourceKey && current.facilityId === repair.facilityId) {
                    continue;
                }
                if (current.sourceKey !== repair.originalSourceKey || current.facilityId !== repair.originalFacilityId) {
                    throw new Error(`Embedding ${embeddingId} changed since the dry-run; rerun reconciliation`);
                }

                if (repair.documentId) {
                    if (!current.document || current.document.id !== repair.documentId) {
                        throw new Error(`Embedding ${embeddingId} document scope changed; rerun reconciliation`);
                    }
                    const scope = resolveDocumentFacilityScope(current.document);
                    if (scope.kind !== 'facility' || scope.facilityId !== repair.facilityId) {
                        throw new Error(`Embedding ${embeddingId} canonical facility changed; rerun reconciliation`);
                    }
                    if (!(await isActiveFacility(tx as TenantPrismaClient, companyId, scope.facilityId))) {
                        throw new Error(`Embedding ${embeddingId} canonical facility is inactive; rerun reconciliation`);
                    }
                } else if (!(await isActiveFacility(tx as TenantPrismaClient, companyId, repair.facilityId))) {
                    throw new Error(`Embedding ${embeddingId} facility is inactive; rerun reconciliation`);
                }

                // A rescope is not safe until a deterministic re-embedding job
                // has been accepted. Calling the queue inside the transaction
                // means a false/throwing callback rolls back every prior repair.
                if (repair.rescope && repair.documentId && !options.enqueueDocument) {
                    throw new Error(`Re-embedding queue is required for document ${repair.documentId} rescope`);
                }
                if (repair.rescope && repair.documentId && !requeued.has(repair.documentId)) {
                    const queued = await options.enqueueDocument!(repair.documentId, repair.facilityId);
                    if (!queued) {
                        throw new Error(`Failed to enqueue document ${repair.documentId} for re-embedding`);
                    }
                    requeued.add(repair.documentId);
                    requeuedDocumentCount += 1;
                }

                const result = await tx.documentEmbedding.updateMany({
                    where: {
                        id: embeddingId,
                        companyId,
                        sourceKey: repair.originalSourceKey,
                        facilityId: repair.originalFacilityId,
                    },
                    data: {
                        sourceKey: repair.sourceKey,
                        facilityId: repair.facilityId,
                    },
                }) as { count: number };
                if (result.count !== 1) {
                    throw new Error(`Embedding ${embeddingId} changed during APPLY; rerun reconciliation`);
                }
                repairedEmbeddingCount += result.count;
            }
        });
    }

    const blockingFindings = findings.filter((finding) => finding.action === 'BLOCK');
    return {
        companyId,
        mode: apply ? 'APPLY' : 'DRY_RUN',
        inspectedEmbeddingCount: rows.length,
        inspectedDocumentCount: new Set(rows.map((row) => row.documentId).filter(Boolean)).size,
        findingCount: findings.length,
        affectedEmbeddingCount: findings.reduce((total, finding) => total + finding.embeddingCount, 0),
        repairedEmbeddingCount,
        requeuedDocumentCount,
        blockingFindingCount: blockingFindings.length,
        blockingEmbeddingCount: blockingFindings.reduce((total, finding) => total + finding.embeddingCount, 0),
        counts,
        findings,
    };
}
