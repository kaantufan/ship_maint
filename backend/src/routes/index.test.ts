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

    it.each(['certificates', 'surveys', 'compliance'])('keeps REQUESTER below the %s VIEWER floor', (module) => {
        type Layer = { regexp: RegExp; handle: ((req: unknown, res: unknown, next: () => void) => void) & { stack?: Layer[] } };
        const v1Layer = (router as unknown as { stack: Layer[] }).stack.find((layer) => String(layer.regexp).includes('v1'))!;
        const layers = v1Layer.handle.stack!.filter((layer) => String(layer.regexp).includes(`\\/${module}\\/`));
        const roleGate = layers[1].handle;
        const run = (role: string) => {
            const res = { status: vi.fn(), json: vi.fn() };
            res.status.mockReturnValue(res);
            res.json.mockReturnValue(res);
            const next = vi.fn();
            roleGate({ user: { role } }, res, next);
            return { res, next };
        };
        const requester = run('REQUESTER');
        expect(requester.res.status).toHaveBeenCalledWith(403);
        expect(requester.next).not.toHaveBeenCalled();
        expect(run('VIEWER').next).toHaveBeenCalledOnce();
    });
});
