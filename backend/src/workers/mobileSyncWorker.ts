import logger from '../config/logger';
import { mobileSyncProcessor } from '../services/mobileSyncProcessor';
import { getTenantPrisma } from '../config/tenantPrisma';

/**
 * PostgreSQL is the durable source of truth. Queue/poller integrations may call
 * this bounded wake-up adapter, but losing a wake-up never loses accepted work.
 */
export async function processDurableMobileBatch(companyId: string, batchId: string) {
    try {
        return await mobileSyncProcessor.processBatch(companyId, batchId);
    } catch (error) {
        logger.error('Durable mobile batch processing failed', { companyId, batchId, error });
        throw error;
    }
}

/**
 * Recovery poll for a tenant. Deployments may invoke this from BullMQ, pg-boss,
 * or a bounded scheduler. It deliberately rediscovers due rows from PostgreSQL
 * so a lost queue wake-up or process restart cannot lose a retry.
 */
export async function pollDurableMobileBatches(companyId: string, limit = 25) {
    const db = getTenantPrisma(companyId);
    const batches = await db.mobileSyncBatch.findMany({
        where: {
            status: { in: ['ACCEPTED', 'PROCESSING'] },
            operations: {
                some: {
                    status: { in: ['ACCEPTED', 'RETRYABLE'] },
                    availableAt: { lte: new Date() },
                },
            },
        },
        select: { id: true },
        orderBy: { acceptedAt: 'asc' },
        take: Math.max(1, Math.min(100, limit)),
    });
    for (const batch of batches) await processDurableMobileBatch(companyId, batch.id);
    return { discovered: batches.length };
}
