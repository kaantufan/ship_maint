import { prisma } from '../config/database';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    assertTenantOwnedStorageKey,
    createStorageObjectKey,
    getStorageService,
    type IStorageService,
} from './storageService';
import { lockAndCheckTenantStorageQuota } from './tenantQuotaService';

type TenantDb = ReturnType<typeof getTenantPrisma>;
type StorageDeletionTransaction = Pick<TenantDb, 'storageDeletionOutbox'>;
type StorageUploadReservationClient = Pick<TenantDb, '$transaction'>;
type StorageReferenceWriteTransaction = Pick<TenantDb, '$executeRawUnsafe'>;
export const STORAGE_REFERENCE_WRITE_LOCK_TIMEOUT_MS = 10_000;
export const STORAGE_REFERENCE_WRITE_STATEMENT_TIMEOUT_MS = 30_000;
export const STORAGE_REFERENCE_WRITE_TRANSACTION_TIMEOUT_MS = 60_000;
export const AMBIGUOUS_COMMIT_SETTLEMENT_MS = 5 * 60 * 1000;
export const STORAGE_UPLOAD_TIMEOUT_MS = 60_000;
export const STORAGE_UPLOAD_VERIFICATION_TIMEOUT_MS = 60_000;
export const MAX_STORAGE_UPLOADS_PER_REQUEST = 5;
export const STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS = Object.freeze({
    maxWait: STORAGE_REFERENCE_WRITE_LOCK_TIMEOUT_MS,
    timeout: STORAGE_REFERENCE_WRITE_TRANSACTION_TIMEOUT_MS,
});

export class StorageQuotaReservationError extends Error {
    readonly code = 'SUBSCRIPTION_STORAGE_LIMIT_REACHED';
    readonly status = 413;

    constructor(
        readonly currentBytes: bigint,
        readonly requestedBytes: bigint,
        readonly maxBytes: bigint,
    ) {
        super('The subscription storage allowance would be exceeded.');
        this.name = 'StorageQuotaReservationError';
    }
}

function exactByteSize(value: number | bigint): bigint {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) {
        throw new Error('STORAGE_RESERVATION_BYTE_SIZE_INVALID');
    }
    const normalized = typeof value === 'bigint' ? value : BigInt(value);
    if (normalized <= 0n) {
        throw new Error('STORAGE_RESERVATION_BYTE_SIZE_INVALID');
    }
    return normalized;
}

function deletionByteSize(value: number | bigint | null | undefined): bigint | null | undefined {
    if (value === undefined || value === null) return value;
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) {
        throw new Error('STORAGE_DELETION_BYTE_SIZE_INVALID');
    }
    const normalized = typeof value === 'bigint' ? value : BigInt(value);
    if (normalized < 0n) {
        throw new Error('STORAGE_DELETION_BYTE_SIZE_INVALID');
    }
    return normalized;
}

export async function enforceStorageReferenceWriteDeadline(
    tx: StorageReferenceWriteTransaction,
): Promise<void> {
    // @neryth/raw-sql-scope -- transaction-local timeout; no tenant rows are read
    await tx.$executeRawUnsafe(
        `SET LOCAL lock_timeout = '${STORAGE_REFERENCE_WRITE_LOCK_TIMEOUT_MS}ms'`,
    );
    // @neryth/raw-sql-scope -- transaction-local timeout; no tenant rows are read
    await tx.$executeRawUnsafe(
        `SET LOCAL statement_timeout = '${STORAGE_REFERENCE_WRITE_STATEMENT_TIMEOUT_MS}ms'`,
    );
}

function storageErrorCode(error: unknown): string {
    return error instanceof Error ? error.name.slice(0, 80) : 'UNKNOWN';
}

export async function queueStorageDeletion(
    tx: StorageDeletionTransaction,
    companyId: string,
    objectKey: string,
    options: {
        deferForCommitSettlement?: boolean;
        byteSize?: number | bigint | null;
    } = {},
): Promise<{ id: string; generation: number }> {
    return queueStorageDeletionAfter(
        tx,
        companyId,
        objectKey,
        options.deferForCommitSettlement ? AMBIGUOUS_COMMIT_SETTLEMENT_MS : 0,
        deletionByteSize(options.byteSize),
    );
}

async function queueStorageDeletionAfter(
    tx: StorageDeletionTransaction,
    companyId: string,
    objectKey: string,
    delayMs: number,
    byteSize?: bigint | null,
): Promise<{ id: string; generation: number }> {
    assertTenantOwnedStorageKey(companyId, objectKey);
    if (!Number.isSafeInteger(delayMs) || delayMs < 0) {
        throw new Error('STORAGE_DELETION_DELAY_INVALID');
    }
    const nextAttemptAt = new Date(Date.now() + delayMs);
    return tx.storageDeletionOutbox.upsert({
        where: { companyId_objectKey: { companyId, objectKey } },
        create: { companyId, objectKey, byteSize: byteSize ?? null, nextAttemptAt },
        update: {
            attempts: 0,
            generation: { increment: 1 },
            nextAttemptAt,
            lastErrorCode: null,
            ...(byteSize === undefined ? {} : { byteSize }),
        },
        select: { id: true, generation: true },
    });
}

export type StorageUploadReservation = {
    id: string;
    generation: number;
    objectKey: string;
    byteSize: bigint;
};

export async function reserveStorageUpload(
    tx: StorageDeletionTransaction,
    companyId: string,
    category: string,
    filename: string,
    byteSize: number | bigint,
): Promise<StorageUploadReservation> {
    const normalizedByteSize = exactByteSize(byteSize);
    const objectKey = createStorageObjectKey(companyId, category, filename);
    const deletion = await queueStorageDeletionAfter(
        tx,
        companyId,
        objectKey,
        AMBIGUOUS_COMMIT_SETTLEMENT_MS,
        normalizedByteSize,
    );
    return { ...deletion, objectKey, byteSize: normalizedByteSize };
}

async function reserveKnownStorageUpload(
    tx: StorageDeletionTransaction,
    companyId: string,
    objectKey: string,
    retentionMs: number,
    byteSize: bigint,
): Promise<StorageUploadReservation> {
    const deletion = await queueStorageDeletionAfter(
        tx,
        companyId,
        objectKey,
        retentionMs,
        byteSize,
    );
    return { ...deletion, objectKey, byteSize };
}

export async function reserveStorageUploadsForWrite(
    db: StorageUploadReservationClient,
    companyId: string,
    uploads: ReadonlyArray<{ category: string; filename: string; byteSize: number | bigint }>,
): Promise<StorageUploadReservation[]> {
    if (uploads.length < 1 || uploads.length > MAX_STORAGE_UPLOADS_PER_REQUEST) {
        throw new Error('STORAGE_UPLOAD_RESERVATION_COUNT_INVALID');
    }
    const normalizedUploads = uploads.map((upload) => ({
        ...upload,
        byteSize: exactByteSize(upload.byteSize),
    }));
    const requestedBytes = normalizedUploads.reduce(
        (total, upload) => total + upload.byteSize,
        0n,
    );
    return db.$transaction(async (tx) => {
        const quota = await lockAndCheckTenantStorageQuota(tx, companyId, requestedBytes);
        if (!quota.allowed) {
            throw new StorageQuotaReservationError(
                quota.currentBytes,
                quota.requestedBytes,
                quota.maxBytes,
            );
        }
        const reservations: StorageUploadReservation[] = [];
        for (const upload of normalizedUploads) {
            reservations.push(await reserveStorageUpload(
                tx,
                companyId,
                upload.category,
                upload.filename,
                upload.byteSize,
            ));
        }
        return reservations;
    }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);
}

export async function reserveTemporaryStorageUploadForWrite(
    db: StorageUploadReservationClient,
    companyId: string,
    category: string,
    filename: string,
    retentionMs: number,
    byteSize: number | bigint,
): Promise<StorageUploadReservation> {
    if (
        !Number.isSafeInteger(retentionMs)
        || retentionMs <= STORAGE_UPLOAD_TIMEOUT_MS
        || retentionMs > 24 * 60 * 60 * 1000
    ) {
        throw new Error('STORAGE_UPLOAD_RETENTION_INVALID');
    }
    return db.$transaction(async (tx) => {
        const normalizedByteSize = exactByteSize(byteSize);
        const quota = await lockAndCheckTenantStorageQuota(tx, companyId, normalizedByteSize);
        if (!quota.allowed) {
            throw new StorageQuotaReservationError(
                quota.currentBytes,
                quota.requestedBytes,
                quota.maxBytes,
            );
        }
        const objectKey = createStorageObjectKey(companyId, category, filename);
        return reserveKnownStorageUpload(
            tx,
            companyId,
            objectKey,
            retentionMs,
            normalizedByteSize,
        );
    }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);
}

export async function reserveKnownStorageUploadForWrite(
    db: StorageUploadReservationClient,
    companyId: string,
    objectKey: string,
    byteSize: number | bigint,
    options: { alreadyCounted?: boolean } = {},
): Promise<StorageUploadReservation> {
    const normalizedByteSize = exactByteSize(byteSize);
    return db.$transaction(
        async (tx) => {
            const quotaReservationBytes = options.alreadyCounted ? 0n : normalizedByteSize;
            if (quotaReservationBytes > 0n) {
                const quota = await lockAndCheckTenantStorageQuota(
                    tx,
                    companyId,
                    quotaReservationBytes,
                );
                if (!quota.allowed) {
                    throw new StorageQuotaReservationError(
                        quota.currentBytes,
                        quota.requestedBytes,
                        quota.maxBytes,
                    );
                }
            }
            return reserveKnownStorageUpload(
                tx,
                companyId,
                objectKey,
                AMBIGUOUS_COMMIT_SETTLEMENT_MS,
                quotaReservationBytes,
            );
        },
        STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
    );
}

export async function writeReservedStorageUpload(
    reservation: StorageUploadReservation,
    buffer: Buffer,
    contentType: string,
    storage: IStorageService = getStorageService(),
): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
        controller.abort(new Error('STORAGE_UPLOAD_TIMEOUT'));
    }, STORAGE_UPLOAD_TIMEOUT_MS);
    timeout.unref?.();
    try {
        await storage.write(
            reservation.objectKey,
            buffer,
            contentType,
            controller.signal,
        );
    } finally {
        clearTimeout(timeout);
    }
}

export async function readStorageUploadForVerification(
    storage: IStorageService,
    objectKey: string,
    maxBytes: number,
): Promise<Buffer> {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
        const error = new Error('STORAGE_UPLOAD_VERIFICATION_TIMEOUT');
        error.name = 'STORAGE_UPLOAD_VERIFICATION_TIMEOUT';
        controller.abort(error);
    }, STORAGE_UPLOAD_VERIFICATION_TIMEOUT_MS);
    timeout.unref?.();
    try {
        return await storage.read(objectKey, maxBytes, controller.signal);
    } finally {
        clearTimeout(timeout);
    }
}

export async function retireStorageUploadReservation(
    tx: StorageDeletionTransaction,
    companyId: string,
    reservation: StorageUploadReservation,
): Promise<void> {
    assertTenantOwnedStorageKey(companyId, reservation.objectKey);
    const retired = await tx.storageDeletionOutbox.deleteMany({
        where: {
            id: reservation.id,
            companyId,
            objectKey: reservation.objectKey,
            generation: reservation.generation,
            byteSize: reservation.byteSize,
        },
    });
    if (retired.count !== 1) {
        const error = new Error('STORAGE_UPLOAD_RESERVATION_LOST');
        error.name = 'STORAGE_UPLOAD_RESERVATION_LOST';
        throw error;
    }
}

function retryAt(attempts: number): Date {
    const delaySeconds = Math.min(3600, 15 * (2 ** Math.min(attempts, 8)));
    return new Date(Date.now() + delaySeconds * 1000);
}

async function hasLiveStorageReference(
    db: TenantDb,
    companyId: string,
    objectKey: string,
): Promise<boolean> {
    const documentReferences = await db.document.count({
        where: { companyId, filePath: objectKey },
    });
    if (documentReferences > 0) return true;

    const photoReferences = await db.photo.count({
        where: { companyId, filePath: objectKey },
    });
    if (photoReferences > 0) return true;

    const brandingReference = await db.company.findFirst({
        where: {
            id: companyId,
            OR: [
                { logoUrl: objectKey },
                { faviconUrl: objectKey },
                { loginBgImage: objectKey },
                { emailLogoUrl: objectKey },
            ],
        },
        select: { id: true },
    });
    return brandingReference !== null;
}

export async function processStorageDeletion(
    db: TenantDb,
    companyId: string,
    deletionId: string,
): Promise<boolean> {
    let deletion: {
        id: string;
        objectKey: string;
        attempts: number;
        generation: number;
        nextAttemptAt: Date;
    } | null = null;

    try {
        deletion = await db.storageDeletionOutbox.findFirst({
            where: { id: deletionId, companyId },
            select: {
                id: true,
                objectKey: true,
                attempts: true,
                generation: true,
                nextAttemptAt: true,
            },
        });
        if (!deletion) return true;
        if (deletion.nextAttemptAt.getTime() > Date.now()) return false;
        assertTenantOwnedStorageKey(companyId, deletion.objectKey);
        if (await hasLiveStorageReference(db, companyId, deletion.objectKey)) {
            // A post-commit network error can make a successful row mutation
            // look failed to its caller. Retire stale compensation intents
            // without deleting an object that canonical tenant data still uses.
            const retired = await db.storageDeletionOutbox.deleteMany({
                where: { id: deletion.id, companyId, generation: deletion.generation },
            });
            return retired.count === 1;
        }
        await getStorageService().delete(deletion.objectKey);
        const acknowledged = await db.storageDeletionOutbox.deleteMany({
            where: { id: deletion.id, companyId, generation: deletion.generation },
        });
        return acknowledged.count === 1;
    } catch (error) {
        const nextAttempts = deletion ? deletion.attempts + 1 : 1;
        if (deletion) {
            try {
                await db.storageDeletionOutbox.updateMany({
                    where: { id: deletion.id, companyId, generation: deletion.generation },
                    data: {
                        attempts: { increment: 1 },
                        nextAttemptAt: retryAt(nextAttempts),
                        lastErrorCode: storageErrorCode(error),
                    },
                });
            } catch (retryError) {
                logger.warn('Storage deletion retry metadata unavailable', {
                    companyId,
                    deletionId,
                    errorCode: storageErrorCode(retryError),
                });
            }
        }
        logger.warn('Storage deletion deferred for retry', {
            companyId,
            deletionId,
            attempts: nextAttempts,
            errorCode: storageErrorCode(error),
        });
        return false;
    }
}

export async function drainStorageDeletionOutbox(companyId?: string): Promise<void> {
    const processTenant = async (tenantCompanyId: string): Promise<void> => {
        const db = getTenantPrisma(tenantCompanyId);
        const pending = await db.storageDeletionOutbox.findMany({
            where: {
                companyId: tenantCompanyId,
                nextAttemptAt: { lte: new Date() },
            },
            select: { id: true },
            orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
            take: 25,
        });
        for (const deletion of pending) {
            await processStorageDeletion(db, tenantCompanyId, deletion.id);
        }
    };

    if (companyId) {
        await processTenant(companyId);
        return;
    }

    // The base client is permitted to enumerate only the global Company
    // registry. Tenant-owned outbox rows are always discovered and processed
    // through their corresponding tenant extension.
    let cursor: string | undefined;
    while (true) {
        const companies = await prisma.company.findMany({
            select: { id: true },
            orderBy: { id: 'asc' },
            take: 100,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        for (const company of companies) {
            await processTenant(company.id);
        }
        if (companies.length < 100) break;
        cursor = companies[companies.length - 1].id;
    }
}
