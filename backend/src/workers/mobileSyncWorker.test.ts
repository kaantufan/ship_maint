import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
    createMobileBatchRecoveryWhere,
    createMobileSyncRecoveryRuntime,
    createRotatingCompanyDiscovery,
    pollDurableMobileBatches,
    processDurableMobileBatch,
    reclaimStaleMobileOperations,
    startMobileSyncRecoveryRuntime,
    stopMobileSyncRecoveryRuntime,
} from './mobileSyncWorker';

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../services/mobileSyncProcessor', () => ({ mobileSyncProcessor: { processBatch: vi.fn() } }));
vi.mock('../config/database', () => ({ prisma: { company: { findMany: vi.fn().mockResolvedValue([]) } } }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn() } }));

import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { mobileSyncProcessor } from '../services/mobileSyncProcessor';

describe('mobile sync PostgreSQL recovery runtime', () => {
    it('delegates a durable batch and logs before propagating failures', async () => {
        vi.mocked(mobileSyncProcessor.processBatch).mockResolvedValueOnce({ processed: 1 } as never);
        await expect(processDurableMobileBatch('company-1', 'batch-1')).resolves.toEqual({ processed: 1 });
        const failure = new Error('processing failed');
        vi.mocked(mobileSyncProcessor.processBatch).mockRejectedValueOnce(failure);
        await expect(processDurableMobileBatch('company-1', 'batch-2')).rejects.toBe(failure);
        expect(logger.error).toHaveBeenCalledWith('Durable mobile batch processing failed', expect.objectContaining({
            companyId: 'company-1', batchId: 'batch-2', error: failure,
        }));
    });

    it('polls due batches with bounded limits and reclaims stale processing operations', async () => {
        const db = {
            mobileSyncSnapshot: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
            mobileSyncBatch: { findMany: vi.fn().mockResolvedValue([{ id: 'batch-1' }, { id: 'batch-2' }]) },
            mobileSyncOperation: { updateMany: vi.fn().mockResolvedValue({ count: 3 }) },
        };
        vi.mocked(getTenantPrisma).mockReturnValue(db as never);
        vi.mocked(mobileSyncProcessor.processBatch).mockResolvedValue({} as never);
        await expect(pollDurableMobileBatches('company-1', 500)).resolves.toEqual({ discovered: 2 });
        expect(db.mobileSyncBatch.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));
        expect(mobileSyncProcessor.processBatch).toHaveBeenCalledWith('company-1', 'batch-1');
        const stale = new Date('2026-08-12T09:00:00Z');
        const current = new Date('2026-08-12T10:00:00Z');
        await expect(reclaimStaleMobileOperations('company-1', stale, current)).resolves.toEqual({ reclaimed: 3 });
        expect(db.mobileSyncOperation.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { status: 'PROCESSING', lockedAt: { lte: stale } },
            data: expect.objectContaining({ status: 'RETRYABLE', availableAt: current, retryAfterSeconds: 0 }),
        }));
    });
    it('starts immediately, is single-flight, unrefs its timer and drains before stop', async () => {
        let scheduled: (() => void) | null = null;
        let resolveDiscovery!: (ids: string[]) => void;
        const discovery = new Promise<string[]>((resolve) => { resolveDiscovery = resolve; });
        const timer = { unref: vi.fn() } as unknown as ReturnType<typeof setInterval> & { unref: () => void };
        const discoverCompanyIds = vi.fn().mockReturnValue(discovery);
        const reclaim = vi.fn().mockResolvedValue({ reclaimed: 1 });
        const poll = vi.fn().mockResolvedValue({ discovered: 1 });
        const clear = vi.fn();
        const runtime = createMobileSyncRecoveryRuntime({
            discoverCompanyIds,
            reclaim,
            poll,
            now: () => new Date('2026-08-05T03:00:00.000Z'),
            schedule: (callback) => { scheduled = callback; return timer; },
            clear,
        });

        runtime.start();
        expect(runtime.isStarted()).toBe(true);
        expect(timer.unref).toHaveBeenCalledOnce();
        scheduled!();
        expect(discoverCompanyIds).toHaveBeenCalledOnce();
        resolveDiscovery(['company-1', 'company-2']);
        await runtime.stop();
        expect(clear).toHaveBeenCalledWith(timer);
        expect(reclaim).toHaveBeenCalledTimes(2);
        expect(poll).toHaveBeenCalledTimes(2);
    });

    it('bounds discovery and continues after a tenant recovery failure', async () => {
        const reclaim = vi.fn().mockRejectedValueOnce(new Error('tenant unavailable')).mockResolvedValue({ reclaimed: 0 });
        const poll = vi.fn().mockResolvedValue({ discovered: 0 });
        const runtime = createMobileSyncRecoveryRuntime({
            discoverCompanyIds: vi.fn().mockResolvedValue(['company-1', 'company-2', 'company-3']),
            reclaim,
            poll,
            maximumCompaniesPerSweep: 2,
        });
        await expect(runtime.runOnce()).resolves.toEqual({ companies: 2 });
        expect(reclaim).toHaveBeenCalledTimes(2);
        expect(poll).toHaveBeenCalledWith('company-2', 25);
    });

    it('rotates a bounded company keyset and recovers terminal-only processing batches', async () => {
        const all = ['company-1', 'company-2', 'company-3'];
        const query = vi.fn(async (cursor: string | null, limit: number) => all
            .filter((id) => cursor === null || id > cursor)
            .slice(0, limit)
            .map((id) => ({ id })));
        const discover = createRotatingCompanyDiscovery(query);
        await expect(discover(2)).resolves.toEqual(['company-1', 'company-2']);
        await expect(discover(2)).resolves.toEqual(['company-3']);
        expect(createMobileBatchRecoveryWhere(new Date('2026-08-05T03:00:00.000Z'))).toEqual(expect.objectContaining({
            status: { in: ['ACCEPTED', 'PROCESSING'] },
            OR: expect.arrayContaining([expect.objectContaining({ status: 'PROCESSING' })]),
        }));
    });

    it('wraps discovery after an exhausted cursor and keeps start/stop idempotent', async () => {
        const query = vi.fn()
            .mockResolvedValueOnce([{ id: 'company-1' }])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ id: 'company-1' }]);
        const discover = createRotatingCompanyDiscovery(query);
        await expect(discover(1)).resolves.toEqual(['company-1']);
        await expect(discover(1)).resolves.toEqual(['company-1']);
        expect(query).toHaveBeenNthCalledWith(3, null, 1);

        const timer = { unref: vi.fn() } as unknown as ReturnType<typeof setInterval>;
        const clear = vi.fn();
        const runtime = createMobileSyncRecoveryRuntime({
            discoverCompanyIds: vi.fn().mockResolvedValue([]),
            reclaim: vi.fn(),
            poll: vi.fn(),
            schedule: vi.fn().mockReturnValue(timer),
            clear,
        });
        runtime.start();
        runtime.start();
        await runtime.stop();
        await runtime.stop();
        expect(clear).toHaveBeenCalledOnce();

        startMobileSyncRecoveryRuntime();
        await stopMobileSyncRecoveryRuntime();
    });

    it('is started only after the protected write gate and is stopped during shutdown', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8');
        expect(source).toContain('startMobileSyncRecoveryRuntime();');
        expect(source).toContain('await stopMobileSyncRecoveryRuntime();');
        expect(source.indexOf('startMobileSyncRecoveryRuntime();')).toBeGreaterThan(source.indexOf('if (writesEnabled)'));
    });
});
