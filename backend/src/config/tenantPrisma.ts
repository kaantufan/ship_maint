import { PrismaClient, Prisma } from '@prisma/client';
import { prisma } from './database';

/**
 * Models that are scoped to a tenant (have companyId field).
 * These get automatic where filtering and create injection.
 */
const TENANT_SCOPED_MODELS = new Set([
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
    'complianceFramework',
    'complianceCheck',
    'apiKey',
    'webhookSubscription',
    'feedback',
    'godAuditLog',
    'errorTrackingLog',
    'externalIntegration',
    'externalWorkOrderMapping',
    'notificationPreference',
    'ragConversation',
    // Faz 2 — Tenant isolation hardening (19 eksik model eklendi)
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
    'report',
    'documentTemplate',
    'documentEmbedding',
    'sensorReading',
    'sensorThreshold',
    'anomalyLog',
    'predictionLog',
    'aiCostLog',
    // NOT: purchaseOrderItem scope disi — companyId yok, parent PurchaseOrder FK ile korunur
    // NOT: loginAttempt.companyId nullable oldugu icin scope disinda (kayit kaybi riski)
]);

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
]);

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
/**
 * R3 defense-in-depth helper: does this `where` selector already carry companyId?
 * True for a top-level `companyId` or a compound-unique wrapper like
 * `{ name_companyId: { name, companyId } }`. Used to refuse non-id tenant
 * mutations that aren't provably scoped to the caller's tenant.
 */
function whereCarriesCompanyId(where: unknown): boolean {
    if (!where || typeof where !== 'object') return false;
    const w = where as Record<string, unknown>;
    if ('companyId' in w) return true;
    return Object.values(w).some(
        (v) => v !== null && typeof v === 'object' && 'companyId' in (v as Record<string, unknown>)
    );
}

export function getTenantPrisma(companyId: string) {
    return prisma.$extends({
        query: {
            $allModels: {
                async findMany({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, companyId };
                    }
                    if (SOFT_DELETE_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        if (!(args.where as any)?._includeDeleted) {
                            args.where = { ...args.where, deletedAt: null } as any;
                        } else {
                            const { _includeDeleted, ...rest } = args.where as any;
                            args.where = rest;
                        }
                    }
                    return query(args);
                },
                async findFirst({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, companyId };
                    }
                    if (SOFT_DELETE_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        if (!(args.where as any)?._includeDeleted) {
                            args.where = { ...args.where, deletedAt: null } as any;
                        } else {
                            const { _includeDeleted, ...rest } = args.where as any;
                            args.where = rest;
                        }
                    }
                    return query(args);
                },
                async findUnique({ model, args, query }) {
                    // findUnique can't add arbitrary where — convert to findFirst
                    const modelName = model.charAt(0).toLowerCase() + model.slice(1);
                    if (TENANT_SCOPED_MODELS.has(modelName)) {
                        // We can't modify findUnique's where (it must use unique fields)
                        // But we verify the result belongs to this tenant
                        const result = await query(args);
                        if (result && (result as any).companyId && (result as any).companyId !== companyId) {
                            return null; // Cross-tenant access blocked
                        }
                        if (SOFT_DELETE_MODELS.has(modelName) && result && (result as any).deletedAt) {
                            return null; // Soft-deleted record blocked
                        }
                        return result;
                    }
                    return query(args);
                },
                async count({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, companyId };
                    }
                    if (SOFT_DELETE_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, deletedAt: null } as any;
                    }
                    return query(args);
                },
                async aggregate({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, companyId };
                    }
                    return query(args);
                },
                async groupBy({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, companyId };
                    }
                    return query(args);
                },
                async update({ model, args, query }) {
                    const modelName = model.charAt(0).toLowerCase() + model.slice(1);
                    if (TENANT_SCOPED_MODELS.has(modelName)) {
                        // R3 defense-in-depth: a non-id update must carry companyId in its
                        // unique selector; otherwise refuse rather than risk a cross-tenant
                        // write through a globally-unique field.
                        if (!(args.where as any)?.id && !whereCarriesCompanyId(args.where)) {
                            throw new Error(`Cross-tenant guard: ${modelName}.update requires 'id' or a companyId-scoped unique selector`);
                        }
                        // Build the same where clause used previously, then wrap both
                        // the verification check and the mutation in a single DB transaction
                        // to eliminate the TOCTOU window between check and write (R2).
                        const whereClause: Record<string, unknown> = { companyId };
                        if (args.where && (args.where as any).id) {
                            whereClause.id = (args.where as any).id;
                        }
                        if (SOFT_DELETE_MODELS.has(modelName)) {
                            whereClause.deletedAt = null;
                        }
                        const [, result] = await prisma.$transaction([
                            (prisma as any)[modelName].findFirstOrThrow({
                                where: whereClause,
                                select: { id: true },
                            }),
                            (prisma as any)[modelName].update(args),
                        ]);
                        return result;
                    }
                    return query(args);
                },
                async updateMany({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, companyId };
                    }
                    return query(args);
                },
                async delete({ model, args, query }) {
                    const modelName = model.charAt(0).toLowerCase() + model.slice(1);
                    if (TENANT_SCOPED_MODELS.has(modelName)) {
                        // R3 defense-in-depth: a non-id delete must carry companyId in its
                        // unique selector; otherwise refuse rather than fall through to an
                        // unscoped delete.
                        if (!(args.where as any)?.id && !whereCarriesCompanyId(args.where)) {
                            throw new Error(`Cross-tenant guard: ${modelName}.delete requires 'id' or a companyId-scoped unique selector`);
                        }
                        // Verify the record belongs to this tenant AND perform the delete in a
                        // single DB transaction to eliminate the TOCTOU window (R2).
                        if (args.where && (args.where as any).id) {
                            const [, result] = await prisma.$transaction([
                                (prisma as any)[modelName].findFirstOrThrow({
                                    where: { id: (args.where as any).id, companyId },
                                    select: { id: true },
                                }),
                                (prisma as any)[modelName].delete(args),
                            ]);
                            return result;
                        }
                    }
                    return query(args);
                },
                async deleteMany({ model, args, query }) {
                    if (TENANT_SCOPED_MODELS.has(model.charAt(0).toLowerCase() + model.slice(1))) {
                        args.where = { ...args.where, companyId };
                    }
                    return query(args);
                },
                async create({ model, args, query }) {
                    const modelName = model.charAt(0).toLowerCase() + model.slice(1);
                    if (TENANT_SCOPED_MODELS.has(modelName)) {
                        (args.data as any).companyId = companyId;
                    }
                    return query(args);
                },
                async createMany({ model, args, query }) {
                    const modelName = model.charAt(0).toLowerCase() + model.slice(1);
                    if (TENANT_SCOPED_MODELS.has(modelName)) {
                        if (Array.isArray(args.data)) {
                            args.data = args.data.map((d: any) => ({ ...d, companyId }));
                        } else {
                            (args.data as any).companyId = companyId;
                        }
                    }
                    return query(args);
                },
                async upsert({ model, args, query }) {
                    const modelName = model.charAt(0).toLowerCase() + model.slice(1);
                    if (TENANT_SCOPED_MODELS.has(modelName)) {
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
    const modelName = model as keyof typeof db;
    
    // Use dynamic access to update the record
    return (db as any)[model].update({
        where: { id },
        data: { deletedAt: new Date() },
    });
}

/**
 * Set tenant context at PostgreSQL session level for RLS.
 * Must be called INSIDE a transaction (SET LOCAL is transaction-scoped).
 * 
 * Usage with $transaction:
 *   await db.$transaction(async (tx) => {
 *     await setTenantContext(companyId);
 *     // ... your queries here — RLS will enforce tenant isolation
 *   });
 * 
 * For most queries, the Prisma Extension (getTenantPrisma) is the primary
 * defense. RLS + setTenantContext adds database-level defense-in-depth.
 */
export async function setTenantContext(companyId: string): Promise<void> {
    // Validate to prevent SQL injection in the raw query
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(companyId)) {
        throw new Error('Invalid companyId format for tenant context');
    }
    await prisma.$executeRaw`SELECT set_tenant_context(${companyId})`;
}

/**
 * Execute a callback inside a transaction with RLS tenant context set.
 * Combines Prisma extension scoping (application layer) with
 * PostgreSQL RLS (database layer) for defense-in-depth.
 *
 * Usage:
 *   const result = await tenantTransaction(companyId, async (tx) => {
 *     return tx.facility.findMany();
 *   });
 */
export async function tenantTransaction<T>(
    companyId: string,
    callback: (tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>) => Promise<T>
): Promise<T> {
    return prisma.$transaction(async (tx) => {
        // Set RLS context at database level
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidRegex.test(companyId)) {
            throw new Error('Invalid companyId format for tenant context');
        }
        await tx.$executeRaw`SELECT set_tenant_context(${companyId})`;
        return callback(tx);
    });
}
