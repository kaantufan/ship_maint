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
import { generateQRPng, generateQRSvg } from '../services/qrCodeService';
import qrCodesRouter from './qrCodes';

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
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
            },
            facility: {
                findFirst: vi.fn().mockResolvedValue({ id: 'facility-1', name: 'Plant A', identifier: 'A-1' }),
            },
            company: { findFirst: vi.fn().mockResolvedValue({ subdomain: 'acme' }) },
            system: { findMany: vi.fn().mockResolvedValue([]) },
            part: { findMany: vi.fn().mockResolvedValue([]) },
        };
        vi.mocked(getTenantPrisma).mockReturnValue(db as never);
        const req = {
            user: { id: 'user-1', companyId: 'company-1', role: 'MANAGER' },
            params: { facilityId: 'facility-1' },
        };
        const res = {
            json: vi.fn(),
            status: vi.fn().mockReturnThis(),
        };

        await routeHandler('/labels/:facilityId')(req, res);

        expect(getTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(db.facility.findFirst).toHaveBeenLastCalledWith({
            where: { id: 'facility-1', isActive: true, deletedAt: null },
            select: { id: true, name: true, identifier: true },
        });
        expect(db.system.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { facilityId: 'facility-1' },
        }));
        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { system: { facilityId: 'facility-1' } },
        }));
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            facility: { id: 'facility-1', name: 'Plant A', identifier: 'A-1' },
            totalCount: 1,
        }));
    });

    it('returns nondisclosing not-found for a foreign-facility label request', async () => {
        const db = {
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-assigned' }]),
            },
            facility: { findFirst: vi.fn().mockResolvedValue(null) },
            company: { findFirst: vi.fn() },
            system: { findMany: vi.fn() },
            part: { findMany: vi.fn() },
        };
        vi.mocked(getTenantPrisma).mockReturnValue(db as never);
        const req = {
            user: { id: 'user-1', companyId: 'company-1', role: 'VIEWER' },
            params: { facilityId: 'facility-foreign' },
        };
        const res = {
            json: vi.fn(),
            status: vi.fn().mockReturnThis(),
        };

        await routeHandler('/labels/:facilityId')(req, res);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith({
            error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
        });
        expect(db.system.findMany).not.toHaveBeenCalled();
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it.each([
        ['system', 'system-1'],
        ['part', 'part-1'],
    ])('generates a PNG only after resolving an assigned-facility %s', async (entityType, entityId) => {
        const db = {
            facilityAssignment: {
                findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
            },
            facility: { findFirst: vi.fn() },
            system: { findFirst: vi.fn().mockResolvedValue(entityType === 'system' ? { name: 'Main Engine' } : null) },
            part: { findFirst: vi.fn().mockResolvedValue(entityType === 'part' ? { name: 'Fuel Pump' } : null) },
            company: { findFirst: vi.fn().mockResolvedValue({ subdomain: 'acme' }) },
        };
        vi.mocked(getTenantPrisma).mockReturnValue(db as never);
        vi.mocked(generateQRPng).mockResolvedValue(Buffer.from('png') as never);
        const req = {
            user: { id: 'user-1', companyId: 'company-1', role: 'MANAGER' },
            params: { entityType, entityId },
            query: { width: '250' },
        };
        const res = {
            status: vi.fn().mockReturnThis(),
            json: vi.fn().mockReturnThis(),
            set: vi.fn().mockReturnThis(),
            send: vi.fn().mockReturnThis(),
        };

        await routeHandler('/:entityType/:entityId')(req, res);

        expect(generateQRPng).toHaveBeenCalledWith(entityType, entityId, 'acme', { width: 250 });
        expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'Content-Type': 'image/png' }));
        expect(res.send).toHaveBeenCalledWith(Buffer.from('png'));
        const resolver = entityType === 'system' ? db.system.findFirst : db.part.findFirst;
        expect(resolver).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: entityId }),
        }));
    });

    it.each([
        ['/:entityType/:entityId', 'png'],
        ['/:entityType/:entityId/svg', 'svg'],
    ])('never lets a shared cache store the authenticated QR %s response', async (path, format) => {
        const db = {
            facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
            facility: { findFirst: vi.fn().mockResolvedValue({ name: 'Plant A' }) },
            company: { findFirst: vi.fn().mockResolvedValue({ subdomain: 'acme' }) },
        };
        vi.mocked(getTenantPrisma).mockReturnValue(db as never);
        vi.mocked(generateQRPng).mockResolvedValue(Buffer.from('png') as never);
        vi.mocked(generateQRSvg).mockResolvedValue('<svg/>' as never);
        const res = {
            status: vi.fn().mockReturnThis(),
            json: vi.fn().mockReturnThis(),
            set: vi.fn().mockReturnThis(),
            send: vi.fn().mockReturnThis(),
        };

        await routeHandler(path)({
            user: { id: 'user-1', companyId: 'company-1', role: 'ADMIN' },
            params: { entityType: 'facility', entityId: 'facility-1' },
            query: {},
        }, res);

        expect(res.send).toHaveBeenCalled();
        expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'Cache-Control': 'private, no-store' }));
    });
});
