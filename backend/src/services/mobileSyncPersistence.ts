import crypto from 'crypto';
import { Prisma, type MobileSyncOperation } from '@prisma/client';
import { canonicalMobileJson, type CanonicalJsonValue, type MobileOperationEnvelope } from '@neryth/shared/mobile';
import { MobileApiError } from './mobileAuthService';

export type MobileSyncTrustedScope = Readonly<{
    companyId: string;
    facilityId: string;
    userId: string;
    deviceId: string;
    batchId: string;
}>;
const SCOPE_KEYS = ['companyId', 'facilityId', 'userId', 'deviceId', 'batchId'] as const;
type OperationTransaction = Pick<Prisma.TransactionClient, '$queryRaw'>;
type RawOperation = Record<string, unknown>;
const COLUMNS = [
    'id','opId','batchId','companyId','facilityId','userId','deviceId','idempotencyKey','payloadHash',
    'operationType','entityType','entityId','correctionForOperationId','baseVersion','batchOrder',
    'dependencyIds','payload','clientTimestamp','status','attemptCount','availableAt','lockedAt','lockToken',
    'processedAt','retryAfterSeconds','serverVersion','errorCode','errorMessage','createdAt','updatedAt',
] as const;
const COLUMN_SQL = Prisma.raw(COLUMNS.map((column) => {
    if (column === 'status') return '"status"::text AS "status"';
    if (column === 'dependencyIds' || column === 'payload') return `"${column}"::text AS "${column}"`;
    return `"${column}"`;
}).join(', '));
const INITIAL_TYPES = new Set([
    'WORK_ORDER_START','WORK_ORDER_PAUSE','WORK_ORDER_COMPLETION_SUBMIT','CHECKLIST_ITEM_CAS',
    'MEASUREMENT_APPEND','COMMENT_APPEND','TIME_ENTRY_APPEND','EVIDENCE_DESCRIPTOR_APPEND',
    'INVENTORY_CONSUMPTION_APPEND',
]);

function invalidRow(): never {
    throw new MobileApiError(500, 'MOBILE_PERSISTENCE_INVALID', 'Durable mobile operation persistence returned an invalid row');
}

function asDate(value: unknown): value is Date {
    return value instanceof Date && Number.isFinite(value.getTime());
}

function parseRow(value: unknown, scope: MobileSyncTrustedScope, operation: MobileOperationEnvelope, batchOrder: number,
    expected: { id: string; payloadText: string; dependencyText: string; clientTimestamp: Date }): MobileSyncOperation {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidRow();
    const row = value as RawOperation;
    const strings = ['id','opId','batchId','companyId','facilityId','userId','deviceId','idempotencyKey','payloadHash','operationType','entityType','entityId'];
    if (Object.keys(row).length !== COLUMNS.length || COLUMNS.some((key) => !Object.prototype.hasOwnProperty.call(row, key))
        || strings.some((key) => typeof row[key] !== 'string')
        || row.id !== expected.id || row.idempotencyKey !== operation.idempotencyKey
        || row.opId !== operation.opId || row.batchId !== scope.batchId || row.companyId !== scope.companyId
        || row.facilityId !== scope.facilityId || row.userId !== scope.userId || row.deviceId !== scope.deviceId
        || row.payloadHash !== operation.payloadHash || row.operationType !== operation.operationType
        || row.entityType !== operation.entityType || row.entityId !== operation.entityId
        || row.correctionForOperationId !== (operation.correctionForOperationId ?? null)
        || row.baseVersion !== (operation.baseVersion ?? null) || row.batchOrder !== batchOrder
        || !INITIAL_TYPES.has(String(row.operationType))
        || typeof row.dependencyIds !== 'string' || typeof row.payload !== 'string'
        || row.status !== 'ACCEPTED' || row.attemptCount !== 0
        || !asDate(row.clientTimestamp) || row.clientTimestamp.getTime() !== expected.clientTimestamp.getTime()
        || !asDate(row.availableAt) || !asDate(row.createdAt) || !asDate(row.updatedAt)
        || row.lockedAt !== null || row.lockToken !== null || row.processedAt !== null
        || row.retryAfterSeconds !== null || row.serverVersion !== null
        || row.errorCode !== null || row.errorMessage !== null) return invalidRow();
    let dependencies: unknown;
    let payload: unknown;
    try {
        dependencies = JSON.parse(row.dependencyIds);
        payload = JSON.parse(row.payload);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)
            || canonicalMobileJson(payload as CanonicalJsonValue) !== expected.payloadText
            || canonicalMobileJson(dependencies as CanonicalJsonValue) !== expected.dependencyText) return invalidRow();
    } catch { return invalidRow(); }
    if (!Array.isArray(dependencies) || dependencies.some((id) => typeof id !== 'string')) return invalidRow();
    return { ...row, dependencyIds: dependencies, payload } as unknown as MobileSyncOperation;
}

// Call only after acceptance authority/signature/lineage checks, using that same
// tenant transaction. JSON text parameters avoid Prisma5's numeric JSON coercion.
export async function insertMobileSyncOperation(
    tx: OperationTransaction,
    scope: MobileSyncTrustedScope,
    operation: MobileOperationEnvelope,
    batchOrder: number,
): Promise<MobileSyncOperation> {
    let payloadText: string;
    let dependencyText: string;
    try {
        payloadText = canonicalMobileJson(operation.payload);
        dependencyText = canonicalMobileJson(operation.dependencyIds);
    } catch {
        throw new MobileApiError(400, 'MOBILE_PERSISTENCE_INVALID', 'Mobile operation scope or payload is invalid');
    }
    if (!scope || SCOPE_KEYS.some((key) => typeof scope[key] !== 'string' || scope[key].length === 0)
        || operation.companyId !== scope.companyId || operation.facilityId !== scope.facilityId
        || operation.principalId !== scope.userId || operation.deviceId !== scope.deviceId
        || operation.batchId !== scope.batchId || typeof operation.idempotencyKey !== 'string'
        || operation.idempotencyKey.length < 1 || operation.idempotencyKey.length > 256
        || !Number.isSafeInteger(batchOrder) || batchOrder < 0 || !INITIAL_TYPES.has(operation.operationType)
        || !/^[a-f0-9]{64}$/.test(operation.payloadHash)
        || crypto.createHash('sha256').update(payloadText, 'utf8').digest('hex') !== operation.payloadHash
        || !Array.isArray(operation.dependencyIds) || operation.dependencyIds.some((id) => typeof id !== 'string')
        || !Number.isFinite(Date.parse(operation.clientTimestamp))) {
        throw new MobileApiError(400, 'MOBILE_PERSISTENCE_INVALID', 'Mobile operation scope or payload is invalid');
    }
    const id = crypto.randomUUID();
    const clientTimestamp = new Date(operation.clientTimestamp);
    const updatedAt = new Date();
    let rows: unknown;
    try {
        rows = await tx.$queryRaw<RawOperation[]>(Prisma.sql`
            INSERT INTO "mobile_sync_operations" (
                "id", "opId", "batchId", "companyId", "facilityId", "userId", "deviceId",
                "idempotencyKey", "payloadHash", "operationType", "entityType", "entityId",
                "correctionForOperationId", "baseVersion", "batchOrder", "dependencyIds", "payload",
                "clientTimestamp", "updatedAt"
            ) VALUES (
                ${id}, ${operation.opId}, ${scope.batchId}, ${scope.companyId},
                ${scope.facilityId}, ${scope.userId}, ${scope.deviceId}, ${operation.idempotencyKey},
                ${operation.payloadHash}, ${operation.operationType}, ${operation.entityType}, ${operation.entityId},
                ${operation.correctionForOperationId ?? null}, ${operation.baseVersion ?? null}, ${batchOrder},
                ${dependencyText}::jsonb, ${payloadText}::jsonb, ${clientTimestamp}, ${updatedAt}
            ) RETURNING ${COLUMN_SQL}
        `);
    } catch (error) {
        const prismaError = error as { code?: unknown; meta?: { code?: unknown } };
        if (prismaError?.code === 'P2010' && prismaError.meta?.code === '23505') {
            throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Operation identity was already used');
        }
        throw error;
    }
    if (!Array.isArray(rows) || rows.length !== 1) return invalidRow();
    return parseRow(rows[0], scope, operation, batchOrder, { id, payloadText, dependencyText, clientTimestamp });
}
