import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    prisma: {
        errorTrackingLog: {
            findMany: vi.fn(),
            deleteMany: vi.fn(),
        },
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import {
    ERROR_TRACKING_RETENTION_BATCH_SIZE,
    ERROR_TRACKING_RETENTION_MAX_BATCHES,
    purgeExpiredErrorTrackingLogs,
} from './errorTrackingRetentionService';

const NOW = new Date('2026-10-28T12:00:00.000Z');
const CUTOFF = new Date('2026-09-28T12:00:00.000Z');

function ids(count: number, offset = 0) {
    return Array.from({ length: count }, (_, i) => ({ id: `log-${offset + i}` }));
}

describe('purgeExpiredErrorTrackingLogs', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.prisma.errorTrackingLog.deleteMany.mockImplementation(
            async ({ where }: { where: { id: { in: string[] } } }) => ({ count: where.id.in.length }),
        );
    });

    it('deletes only rows older than the 30-day cutoff', async () => {
        mocks.prisma.errorTrackingLog.findMany.mockResolvedValueOnce(ids(3));

        const result = await purgeExpiredErrorTrackingLogs(NOW);

        expect(result).toEqual({ deleted: 3, batches: 1, cutoff: CUTOFF, complete: true });
        expect(mocks.prisma.errorTrackingLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { createdAt: { lt: CUTOFF } },
            orderBy: { createdAt: 'asc' },
            take: ERROR_TRACKING_RETENTION_BATCH_SIZE,
        }));
        expect(mocks.prisma.errorTrackingLog.deleteMany).toHaveBeenCalledWith({
            where: { id: { in: ['log-0', 'log-1', 'log-2'] }, createdAt: { lt: CUTOFF } },
        });
    });

    it('is a no-op when nothing has expired', async () => {
        mocks.prisma.errorTrackingLog.findMany.mockResolvedValueOnce([]);

        const result = await purgeExpiredErrorTrackingLogs(NOW);

        expect(result).toMatchObject({ deleted: 0, batches: 0, complete: true });
        expect(mocks.prisma.errorTrackingLog.deleteMany).not.toHaveBeenCalled();
        expect(mocks.logger.info).not.toHaveBeenCalled();
    });

    it('drains a backlog in bounded batches', async () => {
        mocks.prisma.errorTrackingLog.findMany
            .mockResolvedValueOnce(ids(ERROR_TRACKING_RETENTION_BATCH_SIZE))
            .mockResolvedValueOnce(ids(2, ERROR_TRACKING_RETENTION_BATCH_SIZE));

        const result = await purgeExpiredErrorTrackingLogs(NOW);

        expect(result).toMatchObject({ deleted: ERROR_TRACKING_RETENTION_BATCH_SIZE + 2, batches: 2, complete: true });
    });

    it('stops after the per-run batch cap and reports an incomplete purge', async () => {
        mocks.prisma.errorTrackingLog.findMany.mockResolvedValue(ids(ERROR_TRACKING_RETENTION_BATCH_SIZE));

        const result = await purgeExpiredErrorTrackingLogs(NOW);

        expect(result.batches).toBe(ERROR_TRACKING_RETENTION_MAX_BATCHES);
        expect(result.complete).toBe(false);
        expect(mocks.logger.info).toHaveBeenCalledWith('Error tracking retention purge', expect.objectContaining({ complete: false }));
    });
});
