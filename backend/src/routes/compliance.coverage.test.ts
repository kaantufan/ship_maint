import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    logger: { error: vi.fn() },
    listFrameworks: vi.fn(),
    getFrameworkSections: vi.fn(),
    getSectionChecks: vi.fn(),
    updateCheckStatus: vi.fn(),
    calculateCompliancePercentage: vi.fn(),
}));

vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
}));
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../services/complianceService', () => ({
    listFrameworks: mocks.listFrameworks,
    getFrameworkSections: mocks.getFrameworkSections,
    getSectionChecks: mocks.getSectionChecks,
    updateCheckStatus: mocks.updateCheckStatus,
    calculateCompliancePercentage: mocks.calculateCompliancePercentage,
}));

import router from './compliance';

type Method = 'get' | 'put';

type TestResponse = {
    statusCode: number;
    body: unknown;
    status: (code: number) => TestResponse;
    json: (body: unknown) => TestResponse;
};

function response(): TestResponse {
    return {
        statusCode: 200,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        user: {
            id: 'user-1',
            companyId: 'company-1',
            role: 'MANAGER',
        },
        params: {},
        query: {},
        body: {},
        ...overrides,
    };
}

function database() {
    return {
        complianceFramework: {
            findUnique: vi.fn().mockResolvedValue({
                id: 'framework-1',
                code: 'ISM',
            }),
        },
        complianceSection: {
            findUnique: vi.fn().mockResolvedValue({
                id: 'section-1',
                framework: { companyId: 'company-1' },
            }),
        },
        complianceCheck: {
            findUnique: vi.fn().mockResolvedValue({
                id: 'check-1',
                title: 'Safety management',
            }),
            count: vi.fn().mockResolvedValue(2),
        },
        facility: {
            findUnique: vi.fn().mockResolvedValue({
                id: 'facility-1',
                name: 'MV Neryth',
                sector: 'MARITIME',
            }),
        },
    };
}

function handler(method: Method, path: string) {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => (
        entry.route?.path === path && entry.route.methods[method]
    ));
    if (!layer?.route) throw new Error(`${method.toUpperCase()} ${path} route missing`);
    return layer.route.stack.at(-1)!.handle;
}

async function call(
    method: Method,
    path: string,
    req = request(),
    res = response(),
) {
    await handler(method, path)(req, res);
    return res;
}

describe('compliance route branch coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.getTenantPrisma.mockReturnValue(database());
        mocks.listFrameworks.mockResolvedValue([
            { id: 'framework-1', totalChecks: 10, compliantChecks: 7 },
        ]);
        mocks.getFrameworkSections.mockResolvedValue([{ id: 'section-1' }]);
        mocks.getSectionChecks.mockResolvedValue([{ id: 'check-1' }]);
        mocks.updateCheckStatus.mockResolvedValue({ id: 'check-1', status: 'compliant' });
        mocks.calculateCompliancePercentage.mockResolvedValue({ percentage: 70 });
    });

    it('lists frameworks with and without facility filters', async () => {
        let res = await call('get', '/frameworks', request({
            query: { facilityId: 'facility-1' },
        }));
        expect(res.body).toEqual({
            success: true,
            data: [{ id: 'framework-1', totalChecks: 10, compliantChecks: 7 }],
        });
        expect(mocks.listFrameworks).toHaveBeenCalledWith('company-1', 'facility-1');

        res = await call('get', '/frameworks');
        expect(mocks.listFrameworks).toHaveBeenLastCalledWith('company-1', undefined);
        expect(res.statusCode).toBe(200);
    });

    it('maps framework list failures', async () => {
        mocks.listFrameworks.mockRejectedValueOnce(new Error('database down'));
        const res = await call('get', '/frameworks');
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            success: false,
            error: 'Failed to fetch compliance frameworks',
        });
    });

    it('returns framework details, not-found, and query failures', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        let res = await call('get', '/frameworks/:id', request({
            params: { id: 'framework-1' },
        }));
        expect(res.body).toEqual({
            success: true,
            data: { id: 'framework-1', code: 'ISM' },
        });

        db.complianceFramework.findUnique.mockResolvedValueOnce(null);
        res = await call('get', '/frameworks/:id', request({
            params: { id: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        db.complianceFramework.findUnique.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/frameworks/:id', request({
            params: { id: 'framework-1' },
        }));
        expect(res.statusCode).toBe(500);
    });

    it('verifies framework ownership before returning hierarchical sections', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        const req = request({
            params: { id: 'framework-1' },
            query: { facilityId: 'facility-1' },
        });
        let res = await call('get', '/frameworks/:id/sections', req);
        expect(mocks.getFrameworkSections).toHaveBeenCalledWith(
            'framework-1',
            'company-1',
            'facility-1',
        );
        expect(res.body).toEqual({
            success: true,
            data: [{ id: 'section-1' }],
        });

        db.complianceFramework.findUnique.mockResolvedValueOnce(null);
        res = await call('get', '/frameworks/:id/sections', req);
        expect(res.statusCode).toBe(404);

        db.complianceFramework.findUnique.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/frameworks/:id/sections', req);
        expect(res.statusCode).toBe(500);
    });

    it('returns framework facility statistics and maps service failures', async () => {
        const req = request({
            params: { id: 'framework-1' },
            query: { facilityId: 'facility-1' },
        });
        let res = await call('get', '/frameworks/:id/stats', req);
        expect(mocks.calculateCompliancePercentage).toHaveBeenCalledWith(
            'framework-1',
            'facility-1',
            'company-1',
        );
        expect(res.body).toEqual({
            success: true,
            data: { percentage: 70 },
        });

        mocks.calculateCompliancePercentage.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/frameworks/:id/stats', req);
        expect(res.statusCode).toBe(500);
    });

    it('enforces section tenant ownership before returning checks', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        const req = request({
            params: { id: 'section-1' },
            query: { facilityId: 'facility-1' },
        });
        let res = await call('get', '/sections/:id/checks', req);
        expect(mocks.getSectionChecks).toHaveBeenCalledWith(
            'section-1',
            'facility-1',
            'company-1',
        );
        expect(res.statusCode).toBe(200);

        db.complianceSection.findUnique.mockResolvedValueOnce(null);
        res = await call('get', '/sections/:id/checks', req);
        expect(res.statusCode).toBe(404);

        db.complianceSection.findUnique.mockResolvedValueOnce({
            id: 'section-1',
            framework: { companyId: 'company-2' },
        });
        res = await call('get', '/sections/:id/checks', req);
        expect(res.statusCode).toBe(403);

        db.complianceSection.findUnique.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/sections/:id/checks', req);
        expect(res.statusCode).toBe(500);
    });

    it('updates a check with full audit-facing fields', async () => {
        const nextReviewDate = new Date('2027-07-30T00:00:00.000Z');
        const res = await call('put', '/checks/:id', request({
            params: { id: 'check-1' },
            body: {
                status: 'compliant',
                notes: 'Verified',
                evidence: 'Photo',
                documentUrl: 'https://example.test/evidence',
                nextReviewDate,
            },
        }));
        expect(mocks.updateCheckStatus).toHaveBeenCalledWith(
            'check-1',
            {
                status: 'compliant',
                notes: 'Verified',
                evidence: 'Photo',
                documentUrl: 'https://example.test/evidence',
                nextReviewDate,
            },
            'user-1',
            'company-1',
        );
        expect(res.body).toEqual({
            success: true,
            data: { id: 'check-1', status: 'compliant' },
        });
    });

    it.each([
        [new Error('Compliance check not found'), 404, 'Compliance check not found'],
        [new Error('database down'), 500, 'Failed to update compliance check'],
        ['opaque failure', 500, 'Failed to update compliance check'],
    ])('maps update failure %s to HTTP %s', async (failure, status, message) => {
        mocks.updateCheckStatus.mockRejectedValueOnce(failure);
        const res = await call('put', '/checks/:id', request({
            params: { id: 'check-1' },
            body: { status: 'compliant' },
        }));
        expect(res.statusCode).toBe(status);
        expect(res.body).toEqual({ success: false, error: message });
    });

    it('returns check details, not-found, and query failures', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        let res = await call('get', '/checks/:id', request({
            params: { id: 'check-1' },
        }));
        expect(res.body).toEqual({
            success: true,
            data: { id: 'check-1', title: 'Safety management' },
        });

        db.complianceCheck.findUnique.mockResolvedValueOnce(null);
        res = await call('get', '/checks/:id', request({
            params: { id: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        db.complianceCheck.findUnique.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/checks/:id', request({
            params: { id: 'check-1' },
        }));
        expect(res.statusCode).toBe(500);
    });

    it('calculates non-empty and empty facility overview percentages', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        let res = await call('get', '/facility/:facilityId/overview', request({
            params: { facilityId: 'facility-1' },
        }));
        let body = res.body as {
            data: {
                overallCompliance: {
                    totalChecks: number;
                    compliantChecks: number;
                    percentage: number;
                };
                criticalIssues: number;
            };
        };
        expect(body.data.overallCompliance).toEqual({
            totalChecks: 10,
            compliantChecks: 7,
            percentage: 70,
        });
        expect(body.data.criticalIssues).toBe(2);

        mocks.listFrameworks.mockResolvedValueOnce([]);
        res = await call('get', '/facility/:facilityId/overview', request({
            params: { facilityId: 'facility-1' },
        }));
        body = res.body as typeof body;
        expect(body.data.overallCompliance).toEqual({
            totalChecks: 0,
            compliantChecks: 0,
            percentage: 0,
        });
    });

    it('maps missing facilities and overview failures', async () => {
        const db = database();
        db.facility.findUnique.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValue(db);
        let res = await call('get', '/facility/:facilityId/overview', request({
            params: { facilityId: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        db.facility.findUnique.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/facility/:facilityId/overview', request({
            params: { facilityId: 'facility-1' },
        }));
        expect(res.statusCode).toBe(500);
    });
});
