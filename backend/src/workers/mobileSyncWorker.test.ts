import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
    createMobileBatchRecoveryWhere,
    createMobileSyncRecoveryRuntime,
    createRotatingCompanyDiscovery,
} from './mobileSyncWorker';

describe('mobile sync PostgreSQL recovery runtime', () => {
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

    it('is started only after the protected write gate and is stopped during shutdown', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8');
        expect(source).toContain('startMobileSyncRecoveryRuntime();');
        expect(source).toContain('await stopMobileSyncRecoveryRuntime();');
        expect(source.indexOf('startMobileSyncRecoveryRuntime();')).toBeGreaterThan(source.indexOf('if (writesEnabled)'));
    });
});
