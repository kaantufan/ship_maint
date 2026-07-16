import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('express-rate-limit', () => ({
    default: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));

vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(),
}));

vi.mock('../services/qrCodeService', () => ({
    generateQRPng: vi.fn(),
    generateQRSvg: vi.fn(),
    batchGenerateQR: vi.fn(),
    buildScanUrl: vi.fn((type: string, id: string) => `https://scan.test/${type}/${id}`),
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { getTenantPrisma } from '../config/tenantPrisma';
import { generateQRSvg } from '../services/qrCodeService';
import qrCodesRouter from './qrCodes';

const FACILITY_ID = '00000000-0000-4000-8000-000000000001';

const routeIndex = (path: string) => qrCodesRouter.stack.findIndex(
    (layer: any) => layer.route?.path === path && layer.route.methods.get
);

const routeHandler = (path: string) => {
    const layer: any = qrCodesRouter.stack.find(
        (candidate: any) => candidate.route?.path === path && candidate.route.methods.get
    );
    if (!layer) throw new Error(`GET ${path} route not found`);
    return layer.route.stack.at(-1).handle;
};

const methodHandler = (method: 'get' | 'post', path: string) => {
    const layer: any = qrCodesRouter.stack.find(
        (candidate: any) => candidate.route?.path === path && candidate.route.methods[method]
    );
    if (!layer) throw new Error(`${method.toUpperCase()} ${path} route not found`);
    return layer.route.stack.at(-1).handle;
};

describe('QR code routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('registers facility labels before the generic two-segment QR route', () => {
        expect(routeIndex('/labels/:facilityId')).toBeGreaterThanOrEqual(0);
        expect(routeIndex('/labels/:facilityId')).toBeLessThan(routeIndex('/:entityType/:entityId'));
    });

    it('returns tenant-scoped facility label data from the labels handler', async () => {
        const db = {
            facility: {
                findFirst: vi.fn().mockResolvedValue({ id: FACILITY_ID, name: 'Plant A', identifier: 'A-1' }),
            },
            company: { findFirst: vi.fn().mockResolvedValue({ subdomain: 'acme' }) },
            system: { findMany: vi.fn().mockResolvedValue([]) },
            part: { findMany: vi.fn().mockResolvedValue([]) },
        };
        vi.mocked(getTenantPrisma).mockReturnValue(db as never);
        const req = {
            user: { companyId: 'company-1' },
            params: { facilityId: FACILITY_ID },
        };
        const res = {
            json: vi.fn(),
            status: vi.fn().mockReturnThis(),
            set: vi.fn(),
        };

        await routeHandler('/labels/:facilityId')(req, res);

        expect(getTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(db.facility.findFirst).toHaveBeenCalledWith({
            where: { id: FACILITY_ID },
            select: { id: true, name: true, identifier: true },
        });
        expect(db.system.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { facilityId: FACILITY_ID },
        }));
        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { system: { facilityId: FACILITY_ID } },
        }));
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            facility: { id: FACILITY_ID, name: 'Plant A', identifier: 'A-1' },
            totalCount: 1,
        }));
        expect(res.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    });

    it('rejects malformed entity identifiers before tenant database access', async () => {
        const req = {
            user: { companyId: 'company-1' },
            params: { entityType: 'part', entityId: '../not-an-id' },
            query: {},
        };
        const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

        await methodHandler('get', '/:entityType/:entityId')(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            error: { code: 'INVALID_QR_ENTITY_ID', message: 'Invalid entity identifier' },
        });
        expect(getTenantPrisma).not.toHaveBeenCalled();
    });

    it('serves generated SVG with private no-store and sandbox headers', async () => {
        const db = {
            system: { findFirst: vi.fn().mockResolvedValue({ name: 'Pump' }) },
            company: { findFirst: vi.fn().mockResolvedValue({ subdomain: 'tenant' }) },
        };
        vi.mocked(getTenantPrisma).mockReturnValue(db as never);
        vi.mocked(generateQRSvg).mockResolvedValue('<svg viewBox="0 0 1 1"></svg>');
        const req = {
            user: { companyId: 'company-1' },
            params: { entityType: 'system', entityId: FACILITY_ID },
        };
        const res = { set: vi.fn(), send: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };

        await methodHandler('get', '/:entityType/:entityId/svg')(req, res);

        expect(res.set).toHaveBeenCalledWith(expect.objectContaining({
            'Cache-Control': 'private, no-store',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Content-Type': 'image/svg+xml',
            'X-Content-Type-Options': 'nosniff',
        }));
        expect(res.send).toHaveBeenCalledWith('<svg viewBox="0 0 1 1"></svg>');
    });

    it('rejects malformed batch items before QR generation', async () => {
        const req = {
            user: { companyId: 'company-1' },
            body: { items: [{ entityType: 'part', entityId: 'not-a-uuid' }] },
        };
        const res = { json: vi.fn(), status: vi.fn().mockReturnThis() };

        await methodHandler('post', '/batch')(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            error: {
                code: 'INVALID_QR_BATCH_ITEM',
                message: 'Every item must contain a valid entity type and UUID',
            },
        });
        expect(getTenantPrisma).not.toHaveBeenCalled();
    });
});
