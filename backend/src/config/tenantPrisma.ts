import { prisma } from './database';

/**
 * Models that are scoped to a tenant (have companyId field).
 * These get automatic where filtering and create injection.
 */
export const TENANT_SCOPED_MODELS = new Set([
    'user',
    'rank',
    'facility',
    'facilityType',
    'facilityAssignment',
    'partAssignment',
    'system',
    'part',
    'maintenanceType',
    'maintenanceRecord',
    'workOrder',
    'workOrderChecklist',
    'inventoryItem',
    'stockMovement',
    'inventoryCommand',
    'workOrderMaterialLine',
    'materialRequest',
    'materialRequestItem',
    'procurementCommand',
    'procurementAudit',
    'notificationOutbox',
    'emailDeliveryEvent',
    'storageDeletionOutbox',
    'protectedMediaMigration',
    'purchaseReceipt',
    'purchaseReceiptLine',
    'purchaseOrderItem',
    'supplier',
    'document',
    'photo',
    'notification',
    'activityLog',
    'tenantDomain',
    'refreshToken',
    'runningHoursLog',
    'billOfMaterial',
    'certificate',
    'survey',
    'surveyFinding',
    'complianceFramework',
    'complianceCheck',
    'apiKey',
    'webhookSubscription',
    'feedback',
    // No companyId column: listed on purpose so a tenant client can never read or write the
    // platform audit log (Prisma rejects the injected companyId). Platform code uses the base client.
    'godAuditLog',
    'errorTrackingLog',
    'externalIntegration',
    'externalWorkOrderMapping',
    'notificationPreference',
    'ragConversation',
    // V7.2 tenant-isolation hardening additions
    'workOrderComment',
    'workOrderAudit',
    'workOrderSla',
    'slaConfig',
    'checklistTemplate',
    'checklistResponse',
    'pmThreshold',
    'timeEntry',
    'purchaseOrder',
    'deviceSession',
    'mobileDevice',
    'mobilePushToken',
    'mobileSyncBatch',
    'mobileSyncOperation',
    'mobileSyncRecoveryReceipt',
    'mobileWorkOrderReviewReceipt',
    'mobileChangeEvent',
    'mobileSyncSnapshot',
    'mobileSyncSnapshotItem',
    'mobileAttachmentUpload',
    'mobileDeletionRequest',
    'report',
    'documentTemplate',
    'documentEmbedding',
    'sensorReading',
    'sensorThreshold',
    'anomalyLog',
    'predictionLog',
    'shift',
    'shiftHandover',
    'shiftHandoverAudit',
    'aiCostLog',
    'usageMeteringBucket',
    'aiUsageQuota',
    'supportThread',
    'supportMessage',
    // Commercial and usage records. Platform jobs and the operator plane read them across
    // tenants through the base client; tenant-client callers already filter by companyId.
    'subscription',
    'subscriptionEvent',
    'subscriptionUsageSnapshot',
    'selfServiceEnrollment',
    'inventoryBalanceCheckpoint',
    'usageThreshold',
    'usageAlert',
    // LoginAttempt.companyId is nullable (unknown-tenant attempts), so it cannot be auto-scoped;
    // it is only ever queried through the base client. Keep in sync with tenantPrisma.schemaSync.test.ts.
].map((name) => name.toLowerCase()));

/**
 * Models that support soft delete (have deletedAt field).
 * Queries automatically filter out soft-deleted records unless explicitly requested.
 */
const SOFT_DELETE_MODELS = new Set([
    'user',
    'facility',
    'system',
    'part',
    'workOrder',
    'inventoryItem',
    'supplier',
].map((name) => name.toLowerCase()));

/** Every model operation Prisma 5.22 exposes for PostgreSQL; each has a handler below. */
const SCOPED_OPERATIONS = new Set([
    'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
    'create', 'createMany', 'createManyAndReturn', 'update', 'updateMany',
    'upsert', 'delete', 'deleteMany', 'count', 'aggregate', 'groupBy',
]);

/**
 * Prisma passes schema model names (for example `PMThreshold`, `SLAConfig`,
 * and `WorkOrderSLA`) to extension callbacks. A lower-first conversion is not
 * sufficient for acronym-prefixed models (`PMThreshold` -> `pMThreshold`).
 * Comparing case-insensitively keeps the allowlist stable for every model name.
 */
function modelKey(model: string): string {
    return model.toLowerCase();
}

/** Return the actual Prisma delegate property for a schema model name. */
function delegateName(model: string): string {
    return model.charAt(0).toLowerCase() + model.slice(1);
}

/**
 * Creates a tenant-scoped Prisma client using Prisma Client Extensions.
 * 
 * This provides defence-in-depth:
 * 1. Auto-injects `companyId` filter on all read queries for tenant-scoped models
 * 2. Auto-injects `companyId` on create for tenant-scoped models
 * 3. Auto-filters soft-deleted records (deletedAt IS NULL)
 * 
 * Usage:
 *   const tenantDb = getTenantPrisma(req.user!.companyId);
 *   const facilities = await tenantDb.facility.findMany(); // auto-scoped to tenant
 */
/** Confirm that a simple or compound unique selector carries this tenant exactly. */
function whereCarriesMatchingCompanyId(where: unknown, companyId: string): boolean {
    if (!where || typeof where !== 'object') return false;
    const record = where as Record<string, unknown>;
    if ('companyId' in record) return record.companyId === companyId;
    return Object.values(record).some((value) =>
        whereCarriesMatchingCompanyId(value, companyId)
    );
}

export function getTenantPrisma(companyId: string) {
    /** Scope a findMany/findFirst-style `where` to the tenant and hide soft-deleted rows. */
    const scopeReadWhere = (key: string, args: { where?: Record<string, unknown> }): void => {
        if (TENANT_SCOPED_MODELS.has(key)) {
            args.where = { ...args.where, companyId };
        }
        if (SOFT_DELETE_MODELS.has(key)) {
            if (!args.where?._includeDeleted) {
                args.where = { ...args.where, deletedAt: null };
            } else {
                const rest = { ...args.where };
                delete rest._includeDeleted;
                args.where = rest;
            }
        }
    };

    return prisma.$extends({
        query: {
            $allModels: {
                async findMany({ model, args, query }) {
                    scopeReadWhere(modelKey(model), args);
                    return query(args);
                },
                async findFirst({ model, args, query }) {
                    scopeReadWhere(modelKey(model), args);
                    return query(args);
                },
                // *OrThrow variants are separate Prisma operations: a findFirst /
                // findUnique handler does not run for them.
                async findFirstOrThrow({ model, args, query }) {
                    scopeReadWhere(modelKey(model), args);
                    return query(args);
                },
                async findUniqueOrThrow({ model, args, query }) {
                    const key = modelKey(model);
                    if (TENANT_SCOPED_MODELS.has(key)) {
                        // Prisma >=5 accepts extra scalar filters beside the unique field,
                        // so the tenant predicate rides in the same SQL statement and the
                        // call stays on the caller's transaction connection.
                        const where: Record<string, unknown> = { ...args.where, companyId };
                        if (SOFT_DELETE_MODELS.has(key)) where.deletedAt = null;
                        args.where = where as typeof args.where;
                    }
                    return query(args);
                },
                async findUnique({ model, args, query }) {
                    const key = modelKey(model);
                    if (TENANT_SCOPED_MODELS.has(key)) {
                        // Execute as findFirst on the base client so tenant ownership is
                        // part of the SQL predicate. Post-query checks are unsafe when a
                        // caller's `select` omits companyId/deletedAt.
                        // Prisma compound-unique wrappers (for example
                        // `{ username_companyId: { username, companyId } }`) are
                        // valid for findUnique but not for findFirst. Flatten the
                        // wrapper into scalar predicates before adding our scope.
                        const uniqueWhere = (args.where ?? {}) as Record<string, unknown>;
                        const where: Record<string, unknown> = {};
                        for (const [field, value] of Object.entries(uniqueWhere)) {
                            if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
                                Object.assign(where, value);
                            } else {
                                where[field] = value;
                            }
                        }
                        where.companyId = companyId;
                        if (SOFT_DELETE_MODELS.has(key)) where.deletedAt = null;
                        return (prisma as any)[delegateName(model)].findFirst({
                            ...args,
                            where,
                        });
                    }
                    return query(args);
                },
                async count({ model, args, query }) {
                    const key = modelKey(model);
                    if (TENANT_SCOPED_MODELS.has(key)) {
                        args.where = { ...args.where, companyId };
                    }
                    if (SOFT_DELETE_MODELS.has(key)) {
                        args.where = { ...args.where, deletedAt: null } as any;
                    }
                    return query(args);
                },
                async aggregate({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        args.where = { ...args.where, companyId };
                    }
                    return query(args);
                },
                async groupBy({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        args.where = { ...args.where, companyId };
                    }
                    return query(args);
                },
                async update({ model, args, query }) {
                    const key = modelKey(model);
                    const prismaDelegate = delegateName(model);
                    if (TENANT_SCOPED_MODELS.has(key)) {
                        // Ownership is immutable. Without this, a caller could move a
                        // globally identified row into another tenant after the guard.
                        if (args.data && typeof args.data === 'object') {
                            delete (args.data as any).companyId;
                        }
                        // R3 defense-in-depth: a non-id update must carry companyId in its
                        // unique selector; otherwise refuse rather than risk a cross-tenant
                        // write through a globally-unique field.
                        if (!(args.where as any)?.id && !whereCarriesMatchingCompanyId(args.where, companyId)) {
                            throw new Error(`Cross-tenant guard: ${prismaDelegate}.update requires 'id' or a companyId-scoped unique selector`);
                        }
                        // Keep the mutation on Prisma's provided query callback so an
                        // interactive transaction retains its connection and visibility.
                        // Filtering the unique update by tenant in the same SQL statement
                        // is atomic and removes the ownership-check TOCTOU window.
                        if ((args.where as any)?.id) {
                            args.where = {
                                ...args.where,
                                companyId,
                            };
                            if (SOFT_DELETE_MODELS.has(key)) {
                                (args.where as any).deletedAt = null;
                            }
                            return query(args);
                        }

                        // A compound selector that contains the caller's exact companyId
                        // is intrinsically tenant-scoped and safe to execute directly.
                        return query(args);
                    }
                    return query(args);
                },
                async updateMany({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        args.where = { ...args.where, companyId };
                        if (args.data && typeof args.data === 'object') {
                            delete (args.data as any).companyId;
                        }
                    }
                    return query(args);
                },
                async delete({ model, args, query }) {
                    const key = modelKey(model);
                    const prismaDelegate = delegateName(model);
                    if (TENANT_SCOPED_MODELS.has(key)) {
                        // R3 defense-in-depth: a non-id delete must carry companyId in its
                        // unique selector; otherwise refuse rather than fall through to an
                        // unscoped delete.
                        if (!(args.where as any)?.id && !whereCarriesMatchingCompanyId(args.where, companyId)) {
                            throw new Error(`Cross-tenant guard: ${prismaDelegate}.delete requires 'id' or a companyId-scoped unique selector`);
                        }
                        // Scope the unique delete in the mutation itself. Using Prisma's
                        // provided query callback preserves any caller transaction instead
                        // of escaping to the base client on a separate connection.
                        if (args.where && (args.where as any).id) {
                            args.where = {
                                ...args.where,
                                companyId,
                            };
                            return query(args);
                        }
                        return query(args);
                    }
                    return query(args);
                },
                async deleteMany({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        args.where = { ...args.where, companyId };
                    }
                    return query(args);
                },
                async create({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        (args.data as any).companyId = companyId;
                    }
                    return query(args);
                },
                async createMany({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        if (Array.isArray(args.data)) {
                            args.data = args.data.map((d: any) => ({ ...d, companyId }));
                        } else {
                            (args.data as any).companyId = companyId;
                        }
                    }
                    return query(args);
                },
                async createManyAndReturn({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        if (Array.isArray(args.data)) {
                            args.data = args.data.map((d: Record<string, unknown>) => ({ ...d, companyId }));
                        } else {
                            (args.data as Record<string, unknown>).companyId = companyId;
                        }
                    }
                    return query(args);
                },
                async upsert({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model))) {
                        // Inject companyId into create block — the record must belong to this tenant
                        (args.create as any).companyId = companyId;

                        // Inject companyId into where block.
                        // Handle BOTH flat {id: ...} and compound unique inputs
                        // like {name_companyId: { name: 'x', companyId: '...' }}.
                        if (args.where && typeof args.where === 'object') {
                            for (const k of Object.keys(args.where as object)) {
                                const v = (args.where as any)[k];
                                if (v && typeof v === 'object' && 'companyId' in v) {
                                    // Compound unique key: inner companyId must match caller's tenant
                                    if (v.companyId !== companyId) {
                                        throw new Error(
                                            `Cross-tenant upsert blocked: where.${k}.companyId mismatch`
                                        );
                                    }
                                }
                            }
                            // Set top-level companyId on where (for simple unique lookups like {id})
                            // only if not already present (compound keys already have it inside)
                            if (!('companyId' in (args.where as object))) {
                                (args.where as any).companyId = companyId;
                            }
                        }

                        // Strip companyId from update block — callers must not change owning tenant
                        if (args.update && typeof args.update === 'object') {
                            delete (args.update as any).companyId;
                        }
                    }
                    return query(args);
                },
                // Fail closed. Prisma chains this AFTER the named handler of the same
                // operation, so it must only refuse operations without a handler (for
                // example one added by a Prisma upgrade) instead of running them unscoped.
                async $allOperations({ model, operation, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(modelKey(model)) && !SCOPED_OPERATIONS.has(operation)) {
                        throw new Error(`Cross-tenant guard: ${delegateName(model)}.${operation} is not supported by the tenant client`);
                    }
                    return query(args);
                },
            },
        },
    });
}

/** Type alias for the tenant-scoped Prisma client */
export type TenantPrismaClient = ReturnType<typeof getTenantPrisma>;

/**
 * Soft delete a record by setting deletedAt timestamp.
 * Use this instead of hard delete for models in SOFT_DELETE_MODELS.
 */
export async function softDelete(
    model: string,
    id: string,
    companyId: string
): Promise<any> {
    const db = getTenantPrisma(companyId);

    // Use dynamic access to update the record
    return (db as any)[model].update({
        where: { id },
        data: { deletedAt: new Date() },
    });
}
