import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/database', () => ({
    prisma: { $queryRaw: vi.fn(), errorTrackingLog: { create: vi.fn() } },
}));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import router from './index';

describe('v1 route composition', () => {
    it('mounts tenant access, work-order materials, and procurement workflows', () => {
        const v1Layer = (router as any).stack.find((layer: any) => String(layer.regexp).includes('v1'));
        const mounted = v1Layer.handle.stack
            .filter((layer: any) => layer.name === 'router' && layer.regexp)
            .map((layer: any) => String(layer.regexp));

        expect(mounted.some((regexp: string) => regexp.includes('tenant-access'))).toBe(true);
        expect(mounted.filter((regexp: string) => regexp.includes('work-orders')).length).toBeGreaterThanOrEqual(1);
        expect(mounted.some((regexp: string) => regexp.includes('material-requests'))).toBe(true);
        expect(mounted.some((regexp: string) => regexp.includes('procurement-inbox'))).toBe(true);
        expect(mounted.some((regexp: string) => regexp.includes('procurement'))).toBe(true);
    });
});
