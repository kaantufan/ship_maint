import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
    createMobileAttachmentCleanupDependency,
    createMobileBatchPolicyPreflightWhere,
    createMobileBatchRecoveryWhere,
    createMobileCompanyDiscoveryWhere,
    createMobileSyncRecoveryRuntime,
    createRotatingCompanyDiscovery,
} from './mobileSyncWorker';

describe('mobile sync PostgreSQL recovery runtime', () => {
    it('starts immediately, is singleflight, unrefs its timer, and drains before stop', async () => {
        let scheduled: (() => void) | null = null;
        let resolveDiscovery!: (ids: string[]) => void;
        const discovery = new Promise<string[]>((resolve) => { resolveDiscovery = resolve; });
        const timer = setInterval(() => undefined, 60_000);
        clearInterval(timer);
        const unref = vi.spyOn(timer, 'unref');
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
        expect(unref).toHaveBeenCalledTimes(1);
        expect(discoverCompanyIds).toHaveBeenCalledTimes(1);
        scheduled!();
        await Promise.resolve();
        expect(discoverCompanyIds).toHaveBeenCalledTimes(1);

        resolveDiscovery(['company-1', 'company-2']);
        await runtime.stop();
        expect(clear).toHaveBeenCalledWith(timer);
        expect(runtime.isStarted()).toBe(false);
        expect(reclaim).toHaveBeenCalledTimes(2);
        expect(reclaim).toHaveBeenCalledWith(
            'company-1',
            new Date('2026-08-05T02:55:00.000Z'),
            new Date('2026-08-05T03:00:00.000Z'),
        );
        expect(poll).toHaveBeenCalledTimes(2);
    });

    it('bounds tenant discovery and continues after one tenant fails', async () => {
        const reclaim = vi.fn()
            .mockRejectedValueOnce(new Error('tenant unavailable'))
            .mockResolvedValue({ reclaimed: 0 });
        const poll = vi.fn().mockResolvedValue({ discovered: 0 });
        const runtime = createMobileSyncRecoveryRuntime({
            discoverCompanyIds: vi.fn().mockResolvedValue(['company-1', 'company-2', 'company-3']),
            reclaim,
            poll,
            maximumCompaniesPerSweep: 2,
        });
        await expect(runtime.runOnce()).resolves.toEqual({ companies: 2 });
        expect(reclaim).toHaveBeenCalledTimes(2);
        expect(poll).toHaveBeenCalledTimes(1);
        expect(poll).toHaveBeenCalledWith('company-2', 25);
    });

    it('runs bounded attachment recovery independently and continues after tenant cleanup failure', async () => {
        const cleanupAttachments = vi.fn()
            .mockRejectedValueOnce(new Error('attachment provider unavailable'))
            .mockResolvedValue({ discovered: 200, cleaned: 199 });
        const runtime = createMobileSyncRecoveryRuntime({
            discoverCompanyIds: vi.fn().mockResolvedValue(['company-1', 'company-2']),
            reclaim: vi.fn().mockResolvedValue({ reclaimed: 0 }),
            poll: vi.fn().mockRejectedValueOnce(new Error('sync poll unavailable')).mockResolvedValue({ discovered: 0 }),
            cleanupAttachments,
            attachmentCleanupLimit: 999,
        });

        await expect(runtime.runOnce()).resolves.toEqual({ companies: 2 });
        expect(cleanupAttachments).toHaveBeenCalledTimes(2);
        expect(cleanupAttachments).toHaveBeenNthCalledWith(1, 'company-1', 500);
        expect(cleanupAttachments).toHaveBeenNthCalledWith(2, 'company-2', 500);
    });

    it('does not schedule multipart cleanup when the commissioned provider is unavailable', async () => {
        const cleanupExpired = vi.fn().mockResolvedValue(undefined);
        const unavailable = createMobileAttachmentCleanupDependency({
            isProviderAvailable: () => false,
            cleanupExpired,
        });
        expect(unavailable).toBeUndefined();

        const available = createMobileAttachmentCleanupDependency({
            isProviderAvailable: () => true,
            cleanupExpired,
        });
        await expect(available?.('company-1', 25)).resolves.toEqual(undefined);
        expect(cleanupExpired).toHaveBeenCalledWith('company-1', 25);
    });

    it('rotates the company keyset instead of starving tenants beyond one sweep limit', async () => {
        const all = ['company-1', 'company-2', 'company-3'];
        const query = vi.fn(async (cursor: string | null, limit: number) => all
            .filter((id) => cursor === null || id > cursor)
            .slice(0, limit)
            .map((id) => ({ id })));
        const discover = createRotatingCompanyDiscovery(query);
        await expect(discover(2)).resolves.toEqual(['company-1', 'company-2']);
        await expect(discover(2)).resolves.toEqual(['company-3']);
        await expect(discover(2)).resolves.toEqual(['company-1', 'company-2']);
        expect(query).toHaveBeenNthCalledWith(2, 'company-2', 2);
    });

    it('is started only after the protected write gate and is stopped during shutdown', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8');
        expect(source).toContain('startMobileSyncRecoveryRuntime();');
        expect(source).toContain('await stopMobileSyncRecoveryRuntime();');
        expect(source.indexOf('startMobileSyncRecoveryRuntime();')).toBeGreaterThan(source.indexOf('if (writesEnabled)'));
    });

    it('discovers a processing batch whose operations are already terminal after a finalize crash', () => {
        const now = new Date('2026-08-05T03:00:00.000Z');
        expect(createMobileBatchRecoveryWhere(now)).toEqual({
            status: { in: ['ACCEPTED', 'PROCESSING'] },
            OR: [
                {
                    operations: {
                        some: {
                            status: { in: ['ACCEPTED', 'RETRYABLE'] },
                            availableAt: { lte: now },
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
        });
    });

    it('keeps future retry policy preflight disjoint from due recovery', () => {
        const now = new Date('2026-08-05T03:00:00.000Z');
        expect(createMobileBatchPolicyPreflightWhere(now)).toEqual({
            status: 'PROCESSING',
            AND: [
                {
                    operations: {
                        some: { status: 'RETRYABLE', availableAt: { gt: now } },
                    },
                },
                {
                    operations: {
                        none: {
                            status: { in: ['ACCEPTED', 'RETRYABLE'] },
                            availableAt: { lte: now },
                        },
                    },
                },
            ],
        });
    });

    it('keeps tenants with unfinished mobile work discoverable after account access is restricted', () => {
        expect(createMobileCompanyDiscoveryWhere()).toEqual({
            OR: [
                { isActive: true },
                { mobileSyncBatches: { some: { status: { in: ['ACCEPTED', 'PROCESSING'] } } } },
            ],
        });
    });
});
