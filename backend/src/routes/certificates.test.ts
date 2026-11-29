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
        renewCertificate: vi.fn(),
        deleteCertificate: vi.fn(),
        checkExpiryStatus: vi.fn(),
        getCertificateStats: vi.fn(),
    };
});

import router from './certificates';
import {
    BusinessRuleError,
    CertificateNotFoundError,
    createCertificate,
    deleteCertificate,
    getCertificateById,
    listCertificates,
    renewCertificate,
    updateCertificate,
} from '../services/certificateService';

type RouteLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: (...args: unknown[]) => unknown }>;
    };
};

function routeStack(method: string, path: string) {
    for (const layer of (router as unknown as { stack: RouteLayer[] }).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry) => entry.handle);
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function handler(method: string, path: string) {
    const routeHandler = routeStack(method, path).at(-1);
    if (!routeHandler) throw new Error(`Route ${method} ${path} has no handler`);
    return routeHandler;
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
        vi.mocked(listCertificates).mockResolvedValue({
            certificates: [],
            pagination: { page: 1, limit: 20, total: 0, pages: 0 },
        } as never);
        const req = createMockReq({ user: createMockUser({ role: UserRole.MANAGER }), query: {} });
        const res = createMockRes();

        await handler('get', '/')(req, res);

        expect(listCertificates).toHaveBeenCalledWith(db, req.user!.companyId, expect.objectContaining({
            facilityId: ['facility-a', 'facility-b'],
        }));
    });

    it.each([
        [{ limit: '100000', page: '2' }, { limit: 100, page: 2 }],
        [{ limit: 'abc', page: '-3' }, { limit: 20, page: 1 }],
        [{}, { limit: 20, page: 1 }],
    ])('bounds list pagination %j', async (query, expected) => {
        vi.mocked(listCertificates).mockResolvedValue({
            certificates: [],
            pagination: { page: 1, limit: 20, total: 0, pages: 0 },
        } as never);
        const req = createMockReq({ user: createMockUser({ role: UserRole.ADMIN }), query });

        await handler('get', '/')(req, createMockRes());

        expect(listCertificates).toHaveBeenCalledWith(db, req.user!.companyId, expect.objectContaining(expected));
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
        vi.mocked(getCertificateById).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-other' } as never);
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
        vi.mocked(getCertificateById).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-other' } as never);
        const req = createMockReq({ user: technician(), params: { id: 'cert-1' } });
        const res = createMockRes();

        await handler('delete', '/:id')(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('CERTIFICATE_FORBIDDEN');
        expect(deleteCertificate).not.toHaveBeenCalled();
    });

    it('blocks renewing a certificate from an unassigned facility', async () => {
        vi.mocked(getCertificateById).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-other' } as never);
        const req = createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: 'cert-1' },
            body: { issuedDate: '2026-01-02', expiryDate: '2027-01-02' },
        });
        const res = createMockRes();

        await handler('post', '/:id/renew')(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('CERTIFICATE_FORBIDDEN');
        expect(renewCertificate).not.toHaveBeenCalled();
    });

    it('renews an assigned certificate with normalized dates', async () => {
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        vi.mocked(getCertificateById).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-a' } as never);
        vi.mocked(renewCertificate).mockResolvedValue({ id: 'cert-2', previousCertificateId: 'cert-1' } as never);
        const req = createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: 'cert-1' },
            body: {
                issuedDate: '2026-01-02T00:00:00.000Z',
                expiryDate: '2027-01-02T00:00:00.000Z',
                lastEndorsement: '2026-06-01T00:00:00.000Z',
                nextEndorsement: '2026-12-01T00:00:00.000Z',
            },
        });
        const res = createMockRes();

        await handler('post', '/:id/renew')(req, res);

        expect(res.statusCode).toBe(201);
        expect(res.body).toEqual({
            success: true,
            data: { id: 'cert-2', previousCertificateId: 'cert-1' },
        });
        expect(renewCertificate).toHaveBeenCalledWith(db, 'cert-1', req.user!.companyId, expect.objectContaining({
            issuedDate: new Date('2026-01-02T00:00:00.000Z'),
            expiryDate: new Date('2027-01-02T00:00:00.000Z'),
            lastEndorsement: new Date('2026-06-01T00:00:00.000Z'),
            nextEndorsement: new Date('2026-12-01T00:00:00.000Z'),
        }));
    });

    it('maps a renewal business-rule conflict without exposing internals', async () => {
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        vi.mocked(getCertificateById).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-a' } as never);
        vi.mocked(renewCertificate).mockRejectedValue(new BusinessRuleError('Certificate already renewed'));
        const req = createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: 'cert-1' },
            body: { issuedDate: '2026-01-02T00:00:00.000Z', expiryDate: '2027-01-02T00:00:00.000Z' },
        });
        const res = createMockRes();

        await handler('post', '/:id/renew')(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error).toEqual({
            code: 'CERTIFICATE_RENEWAL_CONFLICT', message: 'Certificate already renewed',
        });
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

    it('keeps certificate renewal MANAGER-only', () => {
        const roleGuard = routeStack('post', '/:id/renew')[1];
        const req = createMockReq({ user: createMockUser({ role: UserRole.TECHNICIAN }) });
        const res = createMockRes();
        const next = vi.fn();

        roleGuard(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
        expect(next).not.toHaveBeenCalled();
    });
});

describe('certificate refusal codes for the translated client message', () => {
    it.each([
        ['Certificate renewal lineage cannot be deleted', 'CERTIFICATE_RENEWAL_DELETE_FORBIDDEN'],
        ['Renewed certificate history is immutable', 'CERTIFICATE_RENEWED_LOCKED'],
        ['Expiry date must be after issued date', 'CERTIFICATE_EXPIRY_BEFORE_ISSUE'],
        ['Facility not found or access denied', 'FACILITY_ACCESS_DENIED'],
        ['Some other certificate rule', 'BUSINESS_RULE'],
    ])('answers "%s" with 400 %s', async (message, code) => {
        db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        vi.mocked(getCertificateById).mockResolvedValue({ id: 'cert-1', facilityId: 'facility-a' } as never);
        vi.mocked(deleteCertificate).mockRejectedValue(new BusinessRuleError(message));
        const req = createMockReq({ user: createMockUser({ role: UserRole.MANAGER }), params: { id: 'cert-1' } });
        const res = createMockRes();

        await handler('delete', '/:id')(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code, message });
    });

    it('answers a missing certificate with 404 CERTIFICATE_NOT_FOUND', async () => {
        vi.mocked(getCertificateById).mockRejectedValue(new CertificateNotFoundError('cert-x'));
        const req = createMockReq({ user: createMockUser({ role: UserRole.ADMIN }), params: { id: 'cert-x' } });
        const res = createMockRes();

        await handler('delete', '/:id')(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('CERTIFICATE_NOT_FOUND');
    });

    it('answers a list for an unassigned facility with 403 FACILITY_ACCESS_DENIED', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
        const req = createMockReq({ user: createMockUser({ role: UserRole.MANAGER }), query: { facilityId: 'facility-z' } });
        const res = createMockRes();

        await handler('get', '/')(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
    });
});
