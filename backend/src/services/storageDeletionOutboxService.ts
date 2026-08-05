import { prisma } from '../config/database';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { assertTenantOwnedStorageKey, getStorageService } from './storageService';

type TenantDb = ReturnType<typeof getTenantPrisma>;
type StorageDeletionTransaction = Pick<TenantDb, 'storageDeletionOutbox'>;

function storageErrorCode(error: unknown): string {
    return error instanceof Error ? error.name.slice(0, 80) : 'UNKNOWN';
}

export async function queueStorageDeletion(
    tx: StorageDeletionTransaction,
    companyId: string,
    objectKey: string,
): Promise<{ id: string }> {
    assertTenantOwnedStorageKey(companyId, objectKey);
    return tx.storageDeletionOutbox.upsert({
        where: { companyId_objectKey: { companyId, objectKey } },
        create: { companyId, objectKey },
        update: { nextAttemptAt: new Date(), lastErrorCode: null },
        select: { id: true },
    });
}

function retryAt(attempts: number): Date {
    const delaySeconds = Math.min(3600, 15 * (2 ** Math.min(attempts, 8)));
    return new Date(Date.now() + delaySeconds * 1000);
}

export async function processStorageDeletion(
    db: TenantDb,
    companyId: string,
    deletionId: string,
): Promise<boolean> {
    let deletion: { id: string; objectKey: string; attempts: number } | null = null;

    try {
        deletion = await db.storageDeletionOutbox.findFirst({
            where: { id: deletionId, companyId },
            select: { id: true, objectKey: true, attempts: true },
        });
        if (!deletion) return true;
        assertTenantOwnedStorageKey(companyId, deletion.objectKey);
        await getStorageService().delete(deletion.objectKey);
        await db.storageDeletionOutbox.deleteMany({
            where: { id: deletion.id, companyId },
        });
        return true;
    } catch (error) {
        const nextAttempts = deletion ? deletion.attempts + 1 : 1;
        if (deletion) {
            try {
                await db.storageDeletionOutbox.updateMany({
                    where: { id: deletion.id, companyId },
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
