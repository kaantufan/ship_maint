import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const db = {
    facilityAssignment: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
    },
    facility: { findFirst: vi.fn() },
};

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => db),
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../middleware', async () => {
    const { requireRole } = await import('../middleware/requireRole');
    return {
        authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
        hasPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
        requireRole,
    };
});

vi.mock('../services/certificateService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../services/certificateService')>();
    return {
        ...actual,
        listCertificates: vi.fn(),
        getCertificateById: vi.fn(),
        createCertificate: vi.fn(),
        updateCertificate: vi.fn(),
        deleteCertificate: vi.fn(),
        checkExpiryStatus: vi.fn(),
        getCertificateStats: vi.fn(),
    };
});

import router from './certificates';
import {
    BusinessRuleError,
    CertificateNotFoundError,
    checkExpiryStatus,
    createCertificate,
    deleteCertificate,
    getCertificateStats,
    getCertificateById,
    listCertificates,
    updateCertificate,
} from '../services/certificateService';

function routeStack(method: string, path: string) {
    for (const layer of (router as any).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry: any) => entry.handle);
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function handler(method: string, path: string) {
    return routeStack(method, path).at(-1);
}

const technician = () => createMockUser({ role: UserRole.TECHNICIAN });

beforeEach(() => {
    vi.clearAllMocks();
    db.facilityAssignment.findMany.mockResolvedValue([]);
    db.facilityAssignment.findFirst.mockResolvedValue(null);
});

describe('certificate facility isolation', () => {
    it('scopes MANAGER list queries to every assigned facility', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([
            { facilityId: 'facility-a' },
            { facilityId: 'facility-b' },
        ]);
        (listCertificates as any).mockResolvedValue({
            certificates: [],
            pagination: { page: 1, limit: 20, total: 0, pages: 0 },
        });
        const req = createMockReq({ user: createMockUser({ role: UserRole.MANAGER }), query: {} });
        const res = createMockRes();

        await handler('get', '/')(req, res);

        expect(listCertificates).toHaveBeenCalledWith(db, req.user!.companyId, expect.objectContaining({
            facilityId: ['facility-a', 'facility-b'],
        }));
    });

    it('blocks certificate creation in an unassigned facility', async () => {
        const req = createMockReq({
            user: technician(),
            body: {
                name: 'Foreign certificate',
                facilityId: 'facility-other',
                issuedDate: '2026-01-01',
                expiryDate: '2027-01-01',
            },
        });
        const res = createMockRes();

        await handler('post', '/')(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_FORBIDDEN');
        expect(createCertificate).not.toHaveBeenCalled();
    });

    it('blocks updating a certificate from an unassigned facility', async () => {
        (getCertificateById as any).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-other' });
        const req = createMockReq({
            user: technician(),
            params: { id: 'cert-1' },
            body: { name: 'Changed' },
        });
        const res = createMockRes();

        await handler('put', '/:id')(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('CERTIFICATE_FORBIDDEN');
        expect(updateCertificate).not.toHaveBeenCalled();
    });

    it('blocks deleting a certificate from an unassigned facility', async () => {
        (getCertificateById as any).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-other' });
        const req = createMockReq({ user: technician(), params: { id: 'cert-1' } });
        const res = createMockRes();

        await handler('delete', '/:id')(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('CERTIFICATE_FORBIDDEN');
        expect(deleteCertificate).not.toHaveBeenCalled();
    });
});

describe('certificate role floor', () => {
    it('blocks a VIEWER before the create handler', () => {
        const roleGuard = routeStack('post', '/')[1];
        const req = createMockReq({ user: createMockUser({ role: UserRole.VIEWER }) });
        const res = createMockRes();
        const next = vi.fn();

        roleGuard(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
        expect(next).not.toHaveBeenCalled();
    });

    it('keeps the company-wide expiry reconciliation ADMIN-only', () => {
        const roleGuard = routeStack('post', '/check-expiry')[1];
        const req = createMockReq({ user: createMockUser({ role: UserRole.MANAGER }) });
        const res = createMockRes();
        const next = vi.fn();

        roleGuard(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
        expect(next).not.toHaveBeenCalled();
    });
});

describe('certificate route behavior coverage', () => {
    it('returns an empty scoped page without querying certificates when a user has no assignments', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([]);
        const req = createMockReq({
            user: technician(),
            query: {},
        });
        const res = createMockRes();

        await handler('get', '/')(req, res);

        expect(res.body).toEqual({
            success: true,
            data: [],
            pagination: { page: 1, limit: 20, total: 0, pages: 0 },
        });
        expect(listCertificates).not.toHaveBeenCalled();
    });

    it('rejects an explicit unassigned facility list filter', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
        const req = createMockReq({
            user: technician(),
            query: { facilityId: 'facility-other' },
        });
        const res = createMockRes();

        await handler('get', '/')(req, res);

        expect(res.statusCode).toBe(403);
        expect(listCertificates).not.toHaveBeenCalled();
    });

    it('passes admin filters/pagination without assignment scoping', async () => {
        (listCertificates as any).mockResolvedValue({
            certificates: [{ id: 'cert-1' }],
            pagination: { page: 2, limit: 5, total: 6, pages: 2 },
        });
        const req = createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            query: {
                classSociety: 'DNV',
                status: 'ACTIVE',
                facilityId: 'facility-a',
                search: 'safety',
                page: '2',
                limit: '5',
            },
        });
        const res = createMockRes();

        await handler('get', '/')(req, res);

        expect(listCertificates).toHaveBeenCalledWith(db, req.user!.companyId, {
            classSociety: 'DNV',
            status: 'ACTIVE',
            facilityId: 'facility-a',
            search: 'safety',
            page: 2,
            limit: 5,
        });
        expect(res.body.data).toEqual([{ id: 'cert-1' }]);
    });

    it('maps list failures to a stable 500 response', async () => {
        (listCertificates as any).mockRejectedValue(new Error('database unavailable'));
        const res = createMockRes();
        await handler('get', '/')(createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
        }), res);
        expect(res.statusCode).toBe(500);
    });

    it('scopes non-admin stats to assignments and rejects explicit foreign facilities', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([
            { facilityId: 'facility-a' },
            { facilityId: 'facility-b' },
        ]);
        (getCertificateStats as any).mockResolvedValue({ total: 2 });
        const scopedRes = createMockRes();
        await handler('get', '/stats/summary')(createMockReq({
            user: technician(),
            query: {},
        }), scopedRes);
        expect(getCertificateStats).toHaveBeenCalledWith(
            db,
            'company-1',
            ['facility-a', 'facility-b'],
        );

        const forbiddenRes = createMockRes();
        await handler('get', '/stats/summary')(createMockReq({
            user: technician(),
            query: { facilityId: 'facility-other' },
        }), forbiddenRes);
        expect(forbiddenRes.statusCode).toBe(403);
    });

    it('allows admin stats without facility scope and maps failures', async () => {
        (getCertificateStats as any)
            .mockResolvedValueOnce({ total: 3 })
            .mockRejectedValueOnce(new Error('failed'));
        const request = createMockReq({
            user: createMockUser({ role: UserRole.SUPER_ADMIN }),
            query: {},
        });
        const ok = createMockRes();
        await handler('get', '/stats/summary')(request, ok);
        expect(getCertificateStats).toHaveBeenNthCalledWith(1, db, 'company-1', undefined);
        const failed = createMockRes();
        await handler('get', '/stats/summary')(request, failed);
        expect(failed.statusCode).toBe(500);
    });

    it('runs the expiry check and maps failures', async () => {
        (checkExpiryStatus as any)
            .mockResolvedValueOnce(2)
            .mockRejectedValueOnce(new Error('failed'));
        const request = createMockReq({ user: createMockUser({ role: UserRole.ADMIN }) });
        const ok = createMockRes();
        await handler('post', '/check-expiry')(request, ok);
        expect(ok.body).toMatchObject({ success: true, updatedCount: 2 });
        const failed = createMockRes();
        await handler('post', '/check-expiry')(request, failed);
        expect(failed.statusCode).toBe(500);
    });

    it('returns an admin-visible certificate and blocks a technician outside its facility', async () => {
        (getCertificateById as any).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-other' });
        const adminRes = createMockRes();
        await handler('get', '/:id')(createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'cert-1' },
        }), adminRes);
        expect(adminRes.body.data.id).toBe('cert-1');

        db.facilityAssignment.findFirst.mockResolvedValue(null);
        const forbiddenRes = createMockRes();
        await handler('get', '/:id')(createMockReq({
            user: technician(),
            params: { id: 'cert-1' },
        }), forbiddenRes);
        expect(forbiddenRes.statusCode).toBe(403);
    });

    it.each([
        [new CertificateNotFoundError('cert-1'), 404],
        [new BusinessRuleError('invalid'), 400],
        [new Error('database unavailable'), 500],
    ])('maps certificate lookup service error %#', async (error, status) => {
        (getCertificateById as any).mockRejectedValue(error);
        const res = createMockRes();
        await handler('get', '/:id')(createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'cert-1' },
        }), res);
        expect(res.statusCode).toBe(status);
    });

    it('creates a facility-authorized certificate with optional dates', async () => {
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        (createCertificate as any).mockResolvedValue({ id: 'cert-1' });
        const res = createMockRes();
        await handler('post', '/')(createMockReq({
            user: technician(),
            body: {
                name: 'Safety',
                facilityId: 'facility-a',
                issuedDate: '2026-01-01',
                expiryDate: '2027-01-01',
                lastEndorsement: '2026-03-01',
                nextEndorsement: '2026-09-01',
            },
        }), res);
        expect(res.statusCode).toBe(201);
        expect(createCertificate).toHaveBeenCalledWith(db, 'company-1', expect.objectContaining({
            issuedDate: new Date('2026-01-01'),
            expiryDate: new Date('2027-01-01'),
            lastEndorsement: new Date('2026-03-01'),
            nextEndorsement: new Date('2026-09-01'),
        }));
    });

    it('creates without optional dates and maps typed/generic failures', async () => {
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        (createCertificate as any)
            .mockResolvedValueOnce({ id: 'cert-1' })
            .mockRejectedValueOnce(new BusinessRuleError('invalid dates'))
            .mockRejectedValueOnce(new Error('failed'));
        const request = createMockReq({
            user: technician(),
            body: {
                name: 'Safety',
                facilityId: 'facility-a',
                issuedDate: '2026-01-01',
                expiryDate: '2027-01-01',
            },
        });
        for (const status of [201, 400, 500]) {
            const res = createMockRes();
            await handler('post', '/')(request, res);
            expect(res.statusCode).toBe(status);
        }
    });

    it('blocks moving an accessible certificate into an inaccessible facility', async () => {
        (getCertificateById as any).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-a' });
        db.facilityAssignment.findFirst
            .mockResolvedValueOnce({ id: 'assignment-a' })
            .mockResolvedValueOnce(null);
        const res = createMockRes();
        await handler('put', '/:id')(createMockReq({
            user: technician(),
            params: { id: 'cert-1' },
            body: { facilityId: 'facility-other' },
        }), res);
        expect(res.statusCode).toBe(403);
        expect(updateCertificate).not.toHaveBeenCalled();
    });

    it('updates all certificate date fields including explicit null endorsement dates', async () => {
        (getCertificateById as any).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-a' });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-a' });
        (updateCertificate as any).mockResolvedValue({ id: 'cert-1' });
        const res = createMockRes();
        await handler('put', '/:id')(createMockReq({
            user: technician(),
            params: { id: 'cert-1' },
            body: {
                issuedDate: '2026-01-02',
                expiryDate: '2027-01-02',
                lastEndorsement: null,
                nextEndorsement: '2026-09-02',
            },
        }), res);
        expect(updateCertificate).toHaveBeenCalledWith(db, 'cert-1', 'company-1', {
            issuedDate: new Date('2026-01-02'),
            expiryDate: new Date('2027-01-02'),
            lastEndorsement: null,
            nextEndorsement: new Date('2026-09-02'),
        });
    });

    it('updates sparse certificate fields and maps service failures', async () => {
        (getCertificateById as any).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-a' });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-a' });
        (updateCertificate as any)
            .mockResolvedValueOnce({ id: 'cert-1' })
            .mockRejectedValueOnce(new CertificateNotFoundError('cert-1'));
        const request = createMockReq({
            user: technician(),
            params: { id: 'cert-1' },
            body: { name: 'Updated' },
        });
        const ok = createMockRes();
        await handler('put', '/:id')(request, ok);
        expect(ok.statusCode).toBe(200);
        const missing = createMockRes();
        await handler('put', '/:id')(request, missing);
        expect(missing.statusCode).toBe(404);
    });

    it('deletes an accessible certificate and maps service failure', async () => {
        (getCertificateById as any).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-a' });
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-a' });
        (deleteCertificate as any)
            .mockResolvedValueOnce({ id: 'cert-1', deleted: true })
            .mockRejectedValueOnce(new Error('failed'));
        const request = createMockReq({
            user: technician(),
            params: { id: 'cert-1' },
        });
        const ok = createMockRes();
        await handler('delete', '/:id')(request, ok);
        expect(ok.body.message).toContain('deleted');
        const failed = createMockRes();
        await handler('delete', '/:id')(request, failed);
        expect(failed.statusCode).toBe(500);
    });
});
