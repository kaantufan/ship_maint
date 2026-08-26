import { beforeEach, describe, expect, it, vi } from 'vitest';

const runtimeMocks = vi.hoisted(() => ({
    processBatch: vi.fn(),
    deleteMany: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    getTenantPrisma: vi.fn(),
    cleanupExpired: vi.fn(),
    isProviderAvailable: vi.fn(() => true),
    companyFindMany: vi.fn(),
}));

vi.mock('../services/mobileSyncProcessor', () => ({
    mobileSyncProcessor: { processBatch: runtimeMocks.processBatch },
}));
vi.mock('../services/mobileAttachmentService', () => ({
    mobileAttachmentService: {
        cleanupExpired: runtimeMocks.cleanupExpired,
        isProviderAvailable: runtimeMocks.isProviderAvailable,
    },
}));
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: runtimeMocks.getTenantPrisma,
}));
vi.mock('../config/database', () => ({
    prisma: { company: { findMany: runtimeMocks.companyFindMany } },
}));

import {
    pollDurableMobileBatches,
    processDurableMobileBatch,
    reclaimStaleMobileOperations,
} from './mobileSyncWorker';

describe('mobile sync PostgreSQL recovery I/O', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        runtimeMocks.getTenantPrisma.mockReturnValue({
            mobileSyncSnapshot: { deleteMany: runtimeMocks.deleteMany },
            mobileSyncBatch: { findMany: runtimeMocks.findMany },
            mobileSyncOperation: { updateMany: runtimeMocks.updateMany },
        });
    });

    it('returns the durable processor result and rethrows a failed batch without replacing its error', async () => {
        runtimeMocks.processBatch.mockResolvedValueOnce({ status: 'COMPLETED' });
        await expect(processDurableMobileBatch('company-1', 'batch-1')).resolves.toEqual({ status: 'COMPLETED' });
        expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-1', 'batch-1');

        const failure = new Error('processor unavailable');
        runtimeMocks.processBatch.mockRejectedValueOnce(failure);
        await expect(processDurableMobileBatch('company-1', 'batch-2')).rejects.toBe(failure);
    });

    it('cleans expired snapshots, discovers bounded batches, and processes each durable id', async () => {
        runtimeMocks.deleteMany.mockResolvedValue({ count: 2 });
        runtimeMocks.findMany.mockResolvedValue([{ id: 'batch-1' }, { id: 'batch-2' }]);
        runtimeMocks.processBatch.mockResolvedValue({ status: 'COMPLETED' });

        await expect(pollDurableMobileBatches('company-1', 250)).resolves.toEqual({ discovered: 2 });
        const currentTime = runtimeMocks.deleteMany.mock.calls[0][0].where.expiresAt.lte as Date;
        expect(currentTime).toBeInstanceOf(Date);
        expect(runtimeMocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: { in: ['ACCEPTED', 'PROCESSING'] } }),
            select: { id: true },
            orderBy: { acceptedAt: 'asc' },
            take: 100,
        }));
        expect(runtimeMocks.processBatch).toHaveBeenNthCalledWith(1, 'company-1', 'batch-1');
        expect(runtimeMocks.processBatch).toHaveBeenNthCalledWith(2, 'company-1', 'batch-2');
    });

    it('does not let old deferred retries starve newer due or finalize-crash batches', async () => {
        const futureBatches = Array.from({ length: 30 }, (_, index) => ({ id: `future-${index + 1}` }));
        const policyIdsSeen = new Set<string>();
        let recoveryBatchId = 'due-newer';
        runtimeMocks.deleteMany.mockResolvedValue({ count: 0 });
        runtimeMocks.processBatch.mockResolvedValue({ status: 'COMPLETED' });
        runtimeMocks.findMany.mockImplementation(async (query: {
            where?: { OR?: unknown[]; AND?: unknown[] };
            cursor?: { id: string };
            take?: number;
        }) => {
            if (query.where?.AND) {
                const cursorIndex = query.cursor
                    ? futureBatches.findIndex((batch) => batch.id === query.cursor?.id) + 1
                    : 0;
                return futureBatches.slice(cursorIndex, cursorIndex + (query.take ?? 25));
            }
            if ((query.where?.OR?.length ?? 0) > 2) {
                return futureBatches.slice(0, query.take ?? 25);
            }
            return [{ id: recoveryBatchId }];
        });

        await expect(pollDurableMobileBatches('company-starvation', 25)).resolves.toEqual({ discovered: 6 });
        expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-starvation', 'due-newer');
        expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-starvation', 'future-1');
        expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-starvation', 'future-5');
        expect(runtimeMocks.processBatch).not.toHaveBeenCalledWith('company-starvation', 'future-6');
        runtimeMocks.processBatch.mock.calls.forEach(([, batchId]) => {
            if (batchId.startsWith('future-')) policyIdsSeen.add(batchId);
        });

        runtimeMocks.processBatch.mockClear();
        recoveryBatchId = 'finalize-newer';
        await expect(pollDurableMobileBatches('company-starvation', 25)).resolves.toEqual({ discovered: 6 });
        expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-starvation', 'finalize-newer');
        expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-starvation', 'future-6');
        expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-starvation', 'future-10');
        expect(runtimeMocks.processBatch).not.toHaveBeenCalledWith('company-starvation', 'future-11');
        runtimeMocks.processBatch.mock.calls.forEach(([, batchId]) => {
            if (batchId.startsWith('future-')) policyIdsSeen.add(batchId);
        });

        for (let sweep = 3; sweep <= 6; sweep += 1) {
            runtimeMocks.processBatch.mockClear();
            recoveryBatchId = `due-sweep-${sweep}`;
            await expect(pollDurableMobileBatches('company-starvation', 25)).resolves.toEqual({ discovered: 6 });
            expect(runtimeMocks.processBatch).toHaveBeenCalledWith('company-starvation', recoveryBatchId);
            runtimeMocks.processBatch.mock.calls.forEach(([, batchId]) => {
                if (batchId.startsWith('future-')) policyIdsSeen.add(batchId);
            });
        }
        expect(policyIdsSeen).toEqual(new Set(futureBatches.map((batch) => batch.id)));
        const policyQueries = runtimeMocks.findMany.mock.calls
            .map(([query]) => query)
            .filter((query) => query.where?.AND);
        expect(policyQueries.slice(0, 2)).toEqual([
            expect.objectContaining({ take: 5 }),
            expect.objectContaining({ cursor: { id: 'future-5' }, skip: 1, take: 5 }),
        ]);
    });

    it('clamps an empty or negative poll limit to one', async () => {
        runtimeMocks.deleteMany.mockResolvedValue({ count: 0 });
        runtimeMocks.findMany.mockResolvedValue([]);

        await expect(pollDurableMobileBatches('company-2', -20)).resolves.toEqual({ discovered: 0 });
        expect(runtimeMocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 1 }));
        expect(runtimeMocks.processBatch).not.toHaveBeenCalled();
    });

    it('reclaims only expired processing leases with a deterministic retry state', async () => {
        runtimeMocks.updateMany.mockResolvedValue({ count: 3 });
        const staleBefore = new Date('2026-08-05T02:55:00.000Z');
        const currentTime = new Date('2026-08-05T03:00:00.000Z');

        await expect(reclaimStaleMobileOperations('company-1', staleBefore, currentTime)).resolves.toEqual({ reclaimed: 3 });
        expect(runtimeMocks.updateMany).toHaveBeenCalledWith({
            where: { status: 'PROCESSING', lockedAt: { lte: staleBefore } },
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
    });
});
