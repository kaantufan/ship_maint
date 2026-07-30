import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    activityCreate: vi.fn(),
    getTenantPrisma: vi.fn(),
    generateNumber: vi.fn(),
    authenticateApiKey: vi.fn(),
    requirePermission: vi.fn(() => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next()),
    logger: {
        error: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({
    prisma: {
        activityLog: { create: mocks.activityCreate },
    },
}));
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../services/workOrderService', () => ({
    generateWorkOrderNumber: mocks.generateNumber,
}));
vi.mock('../middleware/apiKeyAuth', () => ({
    authenticateApiKey: mocks.authenticateApiKey,
    requireApiPermission: mocks.requirePermission,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import router from './externalApi';

type Method = 'get' | 'post';

type TestResponse = {
    statusCode: number;
    body: unknown;
    locals: Record<string, unknown>;
    status: (code: number) => TestResponse;
    json: (body: unknown) => TestResponse;
};

function response(): TestResponse {
    return {
        statusCode: 200,
        body: undefined,
        locals: {
            apiKeyCtx: {
                companyId: 'company-1',
                permissions: ['read:work-orders', 'write:work-orders'],
                keyId: 'key-1',
            },
        },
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
        headers: {},
        body: {},
        query: {},
        params: {},
        ...overrides,
    };
}

function database() {
    return {
        facility: {
            findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }),
            findMany: vi.fn().mockResolvedValue([
                { id: 'facility-1', name: 'MV Neryth' },
            ]),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue({ id: 'admin-1' }),
        },
        workOrder: {
            create: vi.fn().mockResolvedValue({
                id: 'wo-1',
                workOrderNumber: 'WO-2026-EXT001',
                status: 'OPEN',
                createdAt: new Date('2026-07-30T12:00:00.000Z'),
            }),
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
            findFirst: vi.fn().mockResolvedValue({
                id: 'wo-1',
                workOrderNumber: 'WO-2026-EXT001',
            }),
        },
    };
}

function routeHandler(method: Method, path: string) {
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

function authHandler() {
    const layer = (router as unknown as {
        stack: Array<{ route?: unknown; handle: (...args: unknown[]) => unknown }>;
    }).stack.find((entry) => !entry.route);
    if (!layer) throw new Error('External API auth middleware missing');
    return layer.handle;
}

async function call(
    method: Method,
    path: string,
    req = request(),
    res = response(),
) {
    await routeHandler(method, path)(req, res);
    return res;
}

describe('external API tenant boundary and branch coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.generateNumber.mockResolvedValue('WO-2026-EXT001');
        mocks.activityCreate.mockResolvedValue({ id: 'activity-1' });
        mocks.requirePermission.mockImplementation(() => (
            _req: unknown,
            _res: unknown,
            next: () => void,
        ) => next());
        mocks.authenticateApiKey.mockImplementation((
            req: {
                user?: { companyId: string };
                apiKeyPermissions?: string[];
                apiKeyId?: string;
            },
            _res: unknown,
            next: () => void,
        ) => {
            req.user = { companyId: 'company-1' };
            req.apiKeyPermissions = ['write:work-orders'];
            req.apiKeyId = 'key-1';
            next();
        });
    });

    it('maps legacy X-Api-Key into canonical bearer auth and exposes scoped context', async () => {
        const req = request({
            headers: { 'x-api-key': 'gemi_secret' },
        }) as {
            headers: Record<string, unknown>;
            user?: { companyId: string };
            apiKeyPermissions?: string[];
            apiKeyId?: string;
        };
        const res = response();
        const next = vi.fn();

        await authHandler()(req, res, next);

        expect(req.headers.authorization).toBe('Bearer gemi_secret');
        expect(res.locals.apiKeyCtx).toEqual({
            companyId: 'company-1',
            permissions: ['write:work-orders'],
            keyId: 'key-1',
        });
        expect(next).toHaveBeenCalled();
    });

    it.each([
        [{ 'x-api-key': '', authorization: undefined }],
        [{ 'x-api-key': ['gemi_secret'] }],
        [{ 'x-api-key': 'gemi_secret', authorization: 'Bearer canonical' }],
        [{}],
    ])('preserves non-legacy authorization headers: %s', async (headers) => {
        const req = request({ headers }) as {
            headers: Record<string, unknown>;
            user?: { companyId: string };
            apiKeyPermissions?: string[];
            apiKeyId?: string;
        };
        await authHandler()(req, response(), vi.fn());
        const expectedAuthorization = (headers as Record<string, unknown>).authorization;
        if (expectedAuthorization) {
            expect(req.headers.authorization).toBe(expectedAuthorization);
        } else {
            expect(req.headers.authorization).toBeUndefined();
        }
    });

    it('does not continue when canonical API key auth rejects', async () => {
        mocks.authenticateApiKey.mockImplementationOnce(async () => undefined);
        const res = response();
        const next = vi.fn();

        await authHandler()(request(), res, next);

        expect(next).not.toHaveBeenCalled();
    });

    it.each([
        [{ title: 'Inspect pump' }],
        [{ facilityId: 'facility-1' }],
        [{}],
    ])('validates work-order required fields: %s', async (body) => {
        const res = await call('post', '/work-orders', request({ body }));
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'VALIDATION_ERROR',
                message: 'facilityId and title are required',
            },
        });
    });

    it('fails closed for inaccessible facilities and companies without an admin', async () => {
        const db = database();
        db.facility.findFirst.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        let res = await call('post', '/work-orders', request({
            body: { facilityId: 'facility-1', title: 'Inspect pump' },
        }));
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: {
                code: 'FACILITY_NOT_FOUND',
                message: 'Facility not found or not accessible',
            },
        });

        db.user.findFirst.mockResolvedValueOnce(null);
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        res = await call('post', '/work-orders', request({
            body: { facilityId: 'facility-1', title: 'Inspect pump' },
        }));
        expect(res.statusCode).toBe(400);
        expect((res.body as { error: { code: string } }).error.code).toBe('NO_ADMIN_USER');
    });

    it.each([
        ['HIGH', 'HIGH'],
        ['INVALID', 'MEDIUM'],
        [undefined, 'MEDIUM'],
    ])('normalizes priority %s to %s and creates a tenant-owned work order', async (
        priority,
        expectedPriority,
    ) => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        const body = {
            facilityId: 'facility-1',
            title: 123,
            description: priority ? 456 : undefined,
            priority,
            equipmentId: priority ? 'part-1' : undefined,
            estimatedHours: priority ? '1.5' : undefined,
        };

        const res = await call('post', '/work-orders', request({ body }));

        expect(res.statusCode).toBe(201);
        expect(db.workOrder.create).toHaveBeenCalledWith({
            data: {
                workOrderNumber: 'WO-2026-EXT001',
                title: '123',
                description: priority ? '456' : null,
                priority: expectedPriority,
                status: 'OPEN',
                type: 'CORRECTIVE',
                facilityId: 'facility-1',
                partId: priority ? 'part-1' : null,
                estimatedHours: priority ? 1.5 : null,
                createdById: 'admin-1',
                companyId: 'company-1',
            },
        });
        expect(mocks.activityCreate).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: 'company-1',
                userId: 'admin-1',
                entityId: 'wo-1',
            }),
        });
        expect(res.body).toEqual({
            success: true,
            data: expect.objectContaining({
                workOrderId: 'wo-1',
                workOrderNumber: 'WO-2026-EXT001',
            }),
        });
    });

    it('keeps work-order creation successful when its auxiliary activity audit fails', async () => {
        mocks.activityCreate.mockRejectedValueOnce(new Error('activity log down'));
        const res = await call('post', '/work-orders', request({
            body: { facilityId: 'facility-1', title: 'Inspect pump' },
        }));
        expect(res.statusCode).toBe(201);
        expect(mocks.logger.error).toHaveBeenCalledWith(
            'Failed to log external API call',
            expect.objectContaining({
                error: expect.any(Error),
                entityType: 'WorkOrder',
            }),
        );
    });

    it('maps unexpected work-order creation failures', async () => {
        mocks.generateNumber.mockRejectedValueOnce(new Error('random source down'));
        const res = await call('post', '/work-orders', request({
            body: { facilityId: 'facility-1', title: 'Inspect pump' },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'INTERNAL_ERROR',
                message: 'Failed to create work order',
            },
        });
    });

    it('lists work orders with bounded pagination and optional filters', async () => {
        const db = database();
        db.workOrder.findMany.mockResolvedValueOnce([{ id: 'wo-1' }]);
        db.workOrder.count.mockResolvedValueOnce(201);
        mocks.getTenantPrisma.mockReturnValueOnce(db);

        const res = await call('get', '/work-orders', request({
            query: {
                page: '-2',
                limit: '500',
                status: 'OPEN',
                facilityId: 'facility-1',
            },
        }));

        expect(db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                deletedAt: null,
                status: 'OPEN',
                facilityId: 'facility-1',
            },
            skip: 0,
            take: 100,
        }));
        expect(res.body).toEqual({
            success: true,
            data: [{ id: 'wo-1' }],
            pagination: {
                page: -2,
                limit: 100,
                total: 201,
                totalPages: 3,
            },
        });
    });

    it('uses list defaults for invalid pagination and no filters', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        const res = await call('get', '/work-orders', request({
            query: { page: 'invalid', limit: 'invalid' },
        }));
        expect(db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { deletedAt: null },
            skip: 0,
            take: 20,
        }));
        expect((res.body as { pagination: { page: number } }).pagination.page).toBe(1);
    });

    it('maps work-order list failures', async () => {
        const db = database();
        db.workOrder.findMany.mockRejectedValueOnce(new Error('database down'));
        mocks.getTenantPrisma.mockReturnValueOnce(db);
        const res = await call('get', '/work-orders');
        expect(res.statusCode).toBe(500);
        expect((res.body as { error: { code: string } }).error.code).toBe('INTERNAL_ERROR');
    });

    it('returns a tenant-scoped work order, not-found, and query failures', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        let res = await call('get', '/work-orders/:id', request({
            params: { id: 'wo-1' },
        }));
        expect(res.body).toEqual({
            success: true,
            data: {
                id: 'wo-1',
                workOrderNumber: 'WO-2026-EXT001',
            },
        });
        expect(db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'wo-1', deletedAt: null },
        }));

        db.workOrder.findFirst.mockResolvedValueOnce(null);
        res = await call('get', '/work-orders/:id', request({
            params: { id: 'missing' },
        }));
        expect(res.statusCode).toBe(404);

        db.workOrder.findFirst.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/work-orders/:id', request({
            params: { id: 'wo-1' },
        }));
        expect(res.statusCode).toBe(500);
    });

    it('lists tenant facilities and maps facility query failures', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        let res = await call('get', '/facilities');
        expect(res.body).toEqual({
            success: true,
            data: [{ id: 'facility-1', name: 'MV Neryth' }],
        });
        expect(db.facility.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { deletedAt: null },
        }));

        db.facility.findMany.mockRejectedValueOnce(new Error('database down'));
        res = await call('get', '/facilities');
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'INTERNAL_ERROR',
                message: 'Failed to list facilities',
            },
        });
    });
});
