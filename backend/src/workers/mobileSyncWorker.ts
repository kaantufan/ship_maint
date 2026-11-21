import logger from '../config/logger';
import { mobileSyncProcessor } from '../services/mobileSyncProcessor';
import { mobileAttachmentService } from '../services/mobileAttachmentService';
import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import { Prisma } from '@prisma/client';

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

export function createMobileBatchRecoveryWhere(currentTime: Date): Prisma.MobileSyncBatchWhereInput {
    return {
        status: { in: ['ACCEPTED', 'PROCESSING'] },
        OR: [
            {
                operations: {
                    some: {
                        status: { in: ['ACCEPTED', 'RETRYABLE'] },
                        availableAt: { lte: currentTime },
                    },
                },
            },
            {
                status: 'PROCESSING',
                operations: {
                    none: { status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] } },
                },
            },
        ],
    };
}

export function createMobileBatchPolicyPreflightWhere(currentTime: Date): Prisma.MobileSyncBatchWhereInput {
    return {
        status: 'PROCESSING',
        AND: [
            {
                operations: {
                    some: { status: 'RETRYABLE', availableAt: { gt: currentTime } },
                },
            },
            {
                // Recovery owns every due operation. Keeping the predicates
                // disjoint prevents a due batch from consuming both budgets.
                operations: {
                    none: {
                        status: { in: ['ACCEPTED', 'RETRYABLE'] },
                        availableAt: { lte: currentTime },
                    },
                },
            },
        ],
    };
}

const mobileBatchPolicyPreflightCursors = new Map<string, string>();

function mobileBatchPolicyPreflightLimit(recoveryLimit: number) {
    // Recovery keeps its full caller-supplied budget. Policy preflight gets an
    // additional 20% budget (1..20), so one sweep processes at most 120 rows.
    return Math.max(1, Math.min(20, Math.ceil(recoveryLimit / 5)));
}

async function discoverMobileBatchPolicyPreflights(
    companyId: string,
    currentTime: Date,
    limit: number,
) {
    const db = getTenantPrisma(companyId);
    const cursor = mobileBatchPolicyPreflightCursors.get(companyId) ?? null;
    const findPage = (after: string | null, take: number) => db.mobileSyncBatch.findMany({
        where: createMobileBatchPolicyPreflightWhere(currentTime),
        select: { id: true },
        orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
        take,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
    const firstPage = await findPage(cursor, limit);
    let batches = firstPage;
    if (cursor && firstPage.length < limit) {
        const wrappedPage = await findPage(null, limit - firstPage.length);
        batches = [...firstPage, ...wrappedPage];
    }
    if (batches.length === limit) {
        mobileBatchPolicyPreflightCursors.set(companyId, batches.at(-1)!.id);
    } else {
        mobileBatchPolicyPreflightCursors.delete(companyId);
    }
    return batches;
}

/**
 * Recovery poll for a tenant. Deployments may invoke this from BullMQ, pg-boss,
 * or a bounded scheduler. It deliberately rediscovers due rows from PostgreSQL
 * so a lost queue wake-up or process restart cannot lose a retry.
 */
export async function pollDurableMobileBatches(companyId: string, limit = 25) {
    const db = getTenantPrisma(companyId);
    const currentTime = new Date();
    const recoveryLimit = Math.max(1, Math.min(100, limit));
    await db.mobileSyncSnapshot.deleteMany({ where: { expiresAt: { lte: currentTime } } });
    const recoveryBatches = await db.mobileSyncBatch.findMany({
        where: createMobileBatchRecoveryWhere(currentTime),
        select: { id: true },
        orderBy: { acceptedAt: 'asc' },
        take: recoveryLimit,
    });
    const policyBatches = await discoverMobileBatchPolicyPreflights(
        companyId,
        currentTime,
        mobileBatchPolicyPreflightLimit(recoveryLimit),
    );
    const batches = [...recoveryBatches, ...policyBatches]
        .filter((batch, index, all) => all.findIndex((candidate) => candidate.id === batch.id) === index);
    for (const batch of batches) await processDurableMobileBatch(companyId, batch.id);
    return { discovered: batches.length };
}

export async function reclaimStaleMobileOperations(companyId: string, staleBefore: Date, currentTime = new Date()) {
    const db = getTenantPrisma(companyId);
    const reclaimed = await db.mobileSyncOperation.updateMany({
        where: {
            status: 'PROCESSING',
            lockedAt: { lte: staleBefore },
        },
        data: {
            status: 'RETRYABLE',
            availableAt: currentTime,
            lockedAt: null,
            lockToken: null,
            retryAfterSeconds: 0,
            errorCode: 'MOBILE_PROCESSING_LEASE_EXPIRED',
            errorMessage: 'Processing lease expired and was recovered from PostgreSQL',
        },
    });
    return { reclaimed: reclaimed.count };
}

type TimerHandle = ReturnType<typeof setInterval> & { unref?: () => void };

interface MobileAttachmentCleanupAuthority {
    isProviderAvailable: () => boolean;
    cleanupExpired: (companyId: string, limit: number) => Promise<unknown>;
}

export function createMobileAttachmentCleanupDependency(
    service: MobileAttachmentCleanupAuthority,
): ((companyId: string, limit: number) => Promise<unknown>) | undefined {
    if (!service.isProviderAvailable()) return undefined;
    return (companyId, limit) => service.cleanupExpired(companyId, limit);
}

export function createMobileSyncRecoveryRuntime(dependencies: {
    discoverCompanyIds: (limit: number) => Promise<string[]>;
    reclaim: (companyId: string, staleBefore: Date, currentTime: Date) => Promise<unknown>;
    poll: (companyId: string, limit: number) => Promise<unknown>;
    cleanupAttachments?: (companyId: string, limit: number) => Promise<unknown>;
    now?: () => Date;
    intervalMs?: number;
    staleAfterMs?: number;
    maximumCompaniesPerSweep?: number;
    batchLimit?: number;
    attachmentCleanupLimit?: number;
    schedule?: (callback: () => void, intervalMs: number) => TimerHandle;
    clear?: (timer: TimerHandle) => void;
}) {
    const now = dependencies.now ?? (() => new Date());
    const intervalMs = Math.max(1_000, dependencies.intervalMs ?? 15_000);
    const staleAfterMs = Math.max(30_000, dependencies.staleAfterMs ?? 5 * 60_000);
    const maximumCompaniesPerSweep = Math.max(1, Math.min(1_000, dependencies.maximumCompaniesPerSweep ?? 250));
    const batchLimit = Math.max(1, Math.min(100, dependencies.batchLimit ?? 25));
    const attachmentCleanupLimit = Math.max(1, Math.min(500, dependencies.attachmentCleanupLimit ?? 200));
    const schedule = dependencies.schedule ?? ((callback, delay) => setInterval(callback, delay) as TimerHandle);
    const clear = dependencies.clear ?? ((timer) => clearInterval(timer));
    let timer: TimerHandle | null = null;
    let inFlight: Promise<{ companies: number }> | null = null;

    async function runOnce() {
        if (inFlight) return inFlight;
        inFlight = (async () => {
            const currentTime = now();
            const companyIds = (await dependencies.discoverCompanyIds(maximumCompaniesPerSweep)).slice(0, maximumCompaniesPerSweep);
            for (const companyId of companyIds) {
                try {
                    await dependencies.reclaim(companyId, new Date(currentTime.getTime() - staleAfterMs), currentTime);
                    await dependencies.poll(companyId, batchLimit);
                } catch (error) {
                    logger.error('Mobile sync recovery sweep failed for tenant', { companyId, error });
                }
                if (dependencies.cleanupAttachments) {
                    try {
                        await dependencies.cleanupAttachments(companyId, attachmentCleanupLimit);
                    } catch (error) {
                        logger.error('Mobile attachment recovery sweep failed for tenant', { companyId, error });
                    }
                }
            }
            return { companies: companyIds.length };
        })().finally(() => { inFlight = null; });
        return inFlight;
    }

    function start() {
        if (timer) return;
        timer = schedule(() => { void runOnce(); }, intervalMs);
        timer.unref?.();
        void runOnce();
    }

    async function stop() {
        if (timer) clear(timer);
        timer = null;
        await inFlight;
    }

    return { runOnce, start, stop, isStarted: () => timer !== null };
}

export function createRotatingCompanyDiscovery(
    query: (cursor: string | null, limit: number) => Promise<Array<{ id: string }>>,
) {
    let cursor: string | null = null;
    return async (limit: number): Promise<string[]> => {
        let companies = await query(cursor, limit);
        if (companies.length === 0 && cursor) {
            cursor = null;
            companies = await query(null, limit);
        }
        cursor = companies.length < limit ? null : companies.at(-1)?.id ?? null;
        return companies.map((company) => company.id);
    };
}

export function createMobileCompanyDiscoveryWhere(): Prisma.CompanyWhereInput {
    return {
        OR: [
            { isActive: true },
            { mobileSyncBatches: { some: { status: { in: ['ACCEPTED', 'PROCESSING'] } } } },
        ],
    };
}

const discoverRecoverableMobileCompanies = createRotatingCompanyDiscovery((cursor, limit) => prisma.company.findMany({
    where: {
        ...createMobileCompanyDiscoveryWhere(),
        ...(cursor ? { id: { gt: cursor } } : {}),
    },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: limit,
}));

const mobileSyncRecoveryRuntime = createMobileSyncRecoveryRuntime({
    discoverCompanyIds: discoverRecoverableMobileCompanies,
    reclaim: reclaimStaleMobileOperations,
    poll: pollDurableMobileBatches,
    cleanupAttachments: createMobileAttachmentCleanupDependency(mobileAttachmentService),
});

export function startMobileSyncRecoveryRuntime() {
    mobileSyncRecoveryRuntime.start();
}

export async function stopMobileSyncRecoveryRuntime() {
    await mobileSyncRecoveryRuntime.stop();
}
