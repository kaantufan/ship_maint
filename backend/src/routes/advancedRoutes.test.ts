import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';
import { createMockPrisma } from '../__tests__/helpers/mockPrisma';

// ─── Extended mock prisma factory that includes all models needed ───────────

const EXTRA_MODELS = [
    'certificate', 'survey', 'complianceFramework', 'complianceSection',
    'complianceCheck', 'billOfMaterial', 'runningHoursLog',
    'apiKey', 'webhookSubscription',
] as const;

function createModelMock() {
    return {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        delete: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValue(0),
        aggregate: vi.fn().mockResolvedValue({}),
        groupBy: vi.fn().mockResolvedValue([]),
    };
}

function createExtendedMockPrisma(): any {
    const base = createMockPrisma() as any;
    for (const model of EXTRA_MODELS) {
        if (!base[model]) {
            base[model] = createModelMock();
        }
    }
    return base;
}

// ─── Module mocks (must be before imports of modules under test) ────────────

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(),
}));

vi.mock('../config/database', () => {
    const _mkModel = () => ({
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        delete: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockResolvedValue(0),
        aggregate: vi.fn().mockResolvedValue({}),
        groupBy: vi.fn().mockResolvedValue([]),
    });
    const _allModels = [
        'user', 'company', 'facility', 'system', 'part',
        'maintenanceRecord', 'inventoryItem', 'stockMovement',
        'workOrder', 'workOrderChecklist', 'notification',
        'refreshToken', 'adminUser', 'rank', 'supplier',
        'facilityAssignment', 'partAssignment', 'tenantDomain',
        'auditLog', 'document', 'facilityType', 'maintenanceType',
        'certificate', 'survey', 'complianceFramework', 'complianceSection',
        'complianceCheck', 'billOfMaterial', 'runningHoursLog',
        'apiKey', 'webhookSubscription',
    ];
    const _prisma: any = {};
    for (const m of _allModels) _prisma[m] = _mkModel();
    _prisma.$queryRaw = vi.fn().mockResolvedValue([]);
    _prisma.$queryRawUnsafe = vi.fn().mockResolvedValue([]);
    _prisma.$executeRaw = vi.fn().mockResolvedValue(0);
    _prisma.$executeRawUnsafe = vi.fn().mockResolvedValue(0);
    _prisma.$transaction = vi.fn().mockImplementation((fn: any) => {
        if (typeof fn === 'function') return fn(_prisma);
        return Promise.all(fn);
    });
    _prisma.$connect = vi.fn().mockResolvedValue(undefined);
    _prisma.$disconnect = vi.fn().mockResolvedValue(undefined);
    return { prisma: _prisma };
});

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../config/cache', () => {
    const cache = {
        get: vi.fn().mockReturnValue(undefined),
        set: vi.fn(),
        invalidate: vi.fn(),
        invalidateTenant: vi.fn(),
        clear: vi.fn(),
    };
    return {
        default: cache,
        cache,
        cacheKey: vi.fn((...args: string[]) => args.join(':')),
    };
});

vi.mock('../config', () => ({
    config: {
        appUrl: 'http://localhost:5173',
        port: 3001,
        nodeEnv: 'test',
    },
}));

vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    hasPermission: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkFacilityAccess: vi.fn((_req: any, _res: any, next: any) => next()),
    checkPartAccess: vi.fn((_req: any, _res: any, next: any) => next()),
    validateBomCreate: [] as any[],
    validateBomUpdate: [] as any[],
    validateRunningHoursLog: [] as any[],
}));

vi.mock('../middleware/auth', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({
        isEmpty: () => true,
        array: () => [],
    })),
    body: vi.fn(() => ({
        trim: vi.fn().mockReturnThis(),
        notEmpty: vi.fn().mockReturnThis(),
        isLength: vi.fn().mockReturnThis(),
        isUUID: vi.fn().mockReturnThis(),
        isEmail: vi.fn().mockReturnThis(),
        isBoolean: vi.fn().mockReturnThis(),
        isInt: vi.fn().mockReturnThis(),
        isFloat: vi.fn().mockReturnThis(),
        isNumeric: vi.fn().mockReturnThis(),
        optional: vi.fn().mockReturnThis(),
        withMessage: vi.fn().mockReturnThis(),
    })),
    param: vi.fn(() => ({
        isUUID: vi.fn().mockReturnThis(),
        withMessage: vi.fn().mockReturnThis(),
    })),
}));

vi.mock('@prisma/client', () => ({
    UserRole: {
        SYSTEM_ADMIN: 'SYSTEM_ADMIN',
        PERSONNEL: 'PERSONNEL',
    },
    NotificationType: {
        RUNNING_HOURS_DUE: 'RUNNING_HOURS_DUE',
        RUNNING_HOURS_OVERDUE: 'RUNNING_HOURS_OVERDUE',
    },
}));

vi.mock('../services/complianceSeedService', () => ({
    seedISMFramework: vi.fn().mockResolvedValue({ frameworkId: 'fw-1', sectionsCreated: 12, checksCreated: 45 }),
}));

vi.mock('../services/planService', () => ({
    planService: {
        canUseFeature: vi.fn().mockResolvedValue(true),
    },
}));

vi.mock('../middleware/apiKeyAuth', () => ({
    API_PERMISSIONS: [
        'read:facilities', 'write:facilities',
        'read:systems', 'write:systems',
        'read:parts', 'write:parts',
        'read:maintenance', 'write:maintenance',
        'read:work-orders', 'write:work-orders',
        'read:inventory', 'write:inventory',
        'read:certificates', 'write:certificates',
        'read:surveys', 'write:surveys',
        'read:compliance',
        'read:fleet',
    ],
}));

vi.mock('../services/webhookService', () => ({
    WEBHOOK_EVENTS: [
        'work_order.created', 'work_order.updated', 'work_order.completed',
        'maintenance.completed', 'maintenance.overdue',
        'certificate.expiring', 'certificate.expired',
        'inventory.low_stock',
    ],
    sendTestWebhook: vi.fn().mockResolvedValue({ success: true, statusCode: 200, duration: 150, error: null }),
}));

vi.mock('../services/storageService', () => ({
    getStorageService: vi.fn(() => ({
        upload: vi.fn().mockResolvedValue('branding/logo.png'),
        delete: vi.fn().mockResolvedValue(undefined),
        getSignedUrl: vi.fn().mockResolvedValue('https://signed-url.example.com/logo.png'),
    })),
}));

vi.mock('multer', () => {
    const multerInstance = {
        single: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    };
    const multerFn: any = vi.fn(() => multerInstance);
    multerFn.memoryStorage = vi.fn(() => ({}));
    return { default: multerFn };
});

vi.mock('crypto', () => ({
    default: {
        randomBytes: vi.fn(() => ({
            toString: vi.fn().mockReturnValue('a'.repeat(64)),
        })),
    },
    randomBytes: vi.fn(() => ({
        toString: vi.fn().mockReturnValue('a'.repeat(64)),
    })),
}));

vi.mock('bcryptjs', () => ({
    default: {
        hash: vi.fn().mockResolvedValue('$2a$10$hashedkey'),
    },
    hash: vi.fn().mockResolvedValue('$2a$10$hashedkey'),
}));

vi.mock('../utils/notifications', () => ({
    createBulkNotifications: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/workOrderService', () => ({
    BusinessRuleError: class BusinessRuleError extends Error {
        constructor(message: string) {
            super(message);
            this.name = 'BusinessRuleError';
        }
    },
}));

// ─── Now import modules under test ──────────────────────────────────────────

import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import { validationResult } from 'express-validator';
import { sendTestWebhook } from '../services/webhookService';
import { seedISMFramework } from '../services/complianceSeedService';

import fleetRouter from './fleet';
import complianceRouter from './compliance';
import brandingRouter from './branding';
import apiKeysRouter from './apiKeys';
import webhooksRouter from './webhooks';
import bomRouter from './bom';
import runningHoursRouter from './runningHours';
import scanRouter from './scan';

// ─── Utility to extract the final route handler from Express Router stack ───

function getRouteHandler(router: any, method: string, path: string) {
    // First check direct route stack
    for (const layer of router.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found in router`);
}

/**
 * For routers that use router.use() for middleware (apiKeys, webhooks),
 * we need to get the handler differently since router.use() adds middleware
 * layers that wrap the route handlers. We extract the handler by inspecting
 * the router's internal stack including nested routers.
 */
function getRouteHandlerFromUseRouter(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

// ─── Shared setup ───────────────────────────────────────────────────────────

let mockPrisma: any;

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = createExtendedMockPrisma();
    (getTenantPrisma as any).mockReturnValue(mockPrisma);

    // Reset the global prisma mock to fresh mocks for branding tests
    const globalPrisma = prisma as any;
    if (globalPrisma.company) {
        globalPrisma.company.findUnique = vi.fn().mockResolvedValue(null);
        globalPrisma.company.update = vi.fn().mockResolvedValue({});
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// FLEET ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Fleet Routes', () => {
    describe('GET /overview', () => {
        const handler = getRouteHandler(fleetRouter, 'get', '/overview');

        it('returns fleet overview with aggregated counts and health score', async () => {
            mockPrisma.facility.count.mockResolvedValue(5);
            mockPrisma.system.count.mockResolvedValue(20);
            mockPrisma.part.count
                .mockResolvedValueOnce(100)  // totalParts
                .mockResolvedValueOnce(3)    // overdueMaintenance
                .mockResolvedValueOnce(5);   // upcomingMaintenance
            mockPrisma.certificate.count
                .mockResolvedValueOnce(1)    // expiredCerts
                .mockResolvedValueOnce(2);   // expiringCerts
            mockPrisma.survey.count.mockResolvedValue(0);   // overdueSurveys
            mockPrisma.workOrder.count.mockResolvedValue(7); // openWorkOrders

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('totalFacilities');
            expect(res.body.data).toHaveProperty('totalSystems');
            expect(res.body.data).toHaveProperty('totalParts');
            expect(res.body.data).toHaveProperty('overallHealth');
            expect(res.body.data).toHaveProperty('healthStatus');
            expect(res.body.data.totalFacilities).toBe(5);
            expect(res.body.data.openWorkOrders).toBe(7);
        });

        it('calculates health score correctly with penalties', async () => {
            // 2 overdue maintenance (2*5=10), 1 expired cert (1*10=10), 0 upcoming, 0 expiring, 0 surveys
            // score = 100 - 20 = 80
            mockPrisma.facility.count.mockResolvedValue(1);
            mockPrisma.system.count.mockResolvedValue(2);
            mockPrisma.part.count
                .mockResolvedValueOnce(10)
                .mockResolvedValueOnce(2)
                .mockResolvedValueOnce(0);
            mockPrisma.certificate.count
                .mockResolvedValueOnce(1)
                .mockResolvedValueOnce(0);
            mockPrisma.survey.count.mockResolvedValue(0);
            mockPrisma.workOrder.count.mockResolvedValue(0);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.overallHealth).toBe(80);
            // 80 is exactly the boundary: score > 80 => 'good', otherwise 'warning'
            expect(res.body.data.healthStatus).toBe('warning');
        });

        it('returns good health status when score > 80', async () => {
            // All zeros => score = 100
            mockPrisma.facility.count.mockResolvedValue(3);
            mockPrisma.system.count.mockResolvedValue(5);
            mockPrisma.part.count.mockResolvedValue(0);
            mockPrisma.certificate.count.mockResolvedValue(0);
            mockPrisma.survey.count.mockResolvedValue(0);
            mockPrisma.workOrder.count.mockResolvedValue(0);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.data.overallHealth).toBe(100);
            expect(res.body.data.healthStatus).toBe('good');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.facility.count.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe('Could not load fleet overview');
        });
    });

    describe('GET /health-scores', () => {
        const handler = getRouteHandler(fleetRouter, 'get', '/health-scores');

        it('returns health scores per facility sorted worst first', async () => {
            mockPrisma.facility.findMany.mockResolvedValue([
                {
                    id: 'f-1', name: 'Ship A', identifier: 'SA-001', isActive: true,
                    facilityType: { name: 'Cargo' },
                    systems: [{ id: 's-1' }, { id: 's-2' }],
                },
                {
                    id: 'f-2', name: 'Ship B', identifier: 'SB-002', isActive: true,
                    facilityType: { name: 'Tanker' },
                    systems: [],
                },
            ]);
            // For Ship A: overdue=0, upcoming=0, expiredCert=0, expiringCert=0, overdueSurvey=0, totalParts=5, openWO=0
            mockPrisma.part.count.mockResolvedValue(0);
            mockPrisma.certificate.count.mockResolvedValue(0);
            mockPrisma.survey.count.mockResolvedValue(0);
            mockPrisma.workOrder.count.mockResolvedValue(0);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data.length).toBe(2);
            expect(res.body.data[0]).toHaveProperty('facilityId');
            expect(res.body.data[0]).toHaveProperty('healthScore');
            expect(res.body.data[0]).toHaveProperty('healthStatus');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.facility.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not load health scores');
        });
    });

    describe('GET /alerts', () => {
        const handler = getRouteHandler(fleetRouter, 'get', '/alerts');

        it('returns fleet alerts merged from overdue parts, certs, and surveys', async () => {
            const pastDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
            mockPrisma.part.findMany.mockResolvedValue([
                {
                    id: 'p-1',
                    name: 'Engine Filter',
                    nextMaintenanceDate: pastDate,
                    criticality: 'CRITICAL',
                    system: { name: 'Main Engine', facility: { id: 'f-1', name: 'Ship A' } },
                },
            ]);
            mockPrisma.certificate.findMany.mockResolvedValue([]);
            mockPrisma.survey.findMany.mockResolvedValue([]);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data.length).toBeGreaterThanOrEqual(1);
            expect(res.body.data[0].type).toBe('overdue_maintenance');
            expect(res.body.data[0].severity).toBe('critical'); // CRITICAL criticality
        });

        it('respects limit query parameter', async () => {
            mockPrisma.part.findMany.mockResolvedValue([]);
            mockPrisma.certificate.findMany.mockResolvedValue([]);
            mockPrisma.survey.findMany.mockResolvedValue([]);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { limit: '5' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            // Verify the take parameter respects limit
            expect(mockPrisma.part.findMany).toHaveBeenCalledWith(
                expect.objectContaining({ take: 5 })
            );
        });

        it('classifies certificate alerts by days remaining', async () => {
            const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000); // 5 days
            mockPrisma.part.findMany.mockResolvedValue([]);
            mockPrisma.certificate.findMany.mockResolvedValue([
                {
                    id: 'c-1',
                    name: 'Class Certificate',
                    expiryDate: futureDate,
                    category: 'CLASS',
                    facility: { id: 'f-1', name: 'Ship A' },
                },
            ]);
            mockPrisma.survey.findMany.mockResolvedValue([]);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            const certAlert = res.body.data.find((a: any) => a.type === 'expiring_certificate');
            expect(certAlert).toBeDefined();
            expect(certAlert.severity).toBe('high'); // <= 7 days
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not load fleet alerts');
        });
    });

    describe('GET /comparison', () => {
        const handler = getRouteHandler(fleetRouter, 'get', '/comparison');

        it('returns comparison data for all facilities', async () => {
            mockPrisma.facility.findMany.mockResolvedValue([
                {
                    id: 'f-1', name: 'Ship A',
                    _count: { systems: 3, certificates: 5, surveys: 2, workOrders: 4 },
                },
            ]);
            mockPrisma.system.findMany.mockResolvedValue([{ id: 's-1' }]);
            mockPrisma.part.count.mockResolvedValue(10);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(5);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data[0]).toHaveProperty('facilityId');
            expect(res.body.data[0]).toHaveProperty('systems');
            expect(res.body.data[0]).toHaveProperty('totalParts');
            expect(res.body.data[0]).toHaveProperty('certificates');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.facility.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not load fleet comparison data');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// COMPLIANCE ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Compliance Routes', () => {
    describe('GET /frameworks', () => {
        const handler = getRouteHandler(complianceRouter, 'get', '/frameworks');

        it('returns all compliance frameworks for the company', async () => {
            const frameworks = [
                { id: 'fw-1', name: 'ISM Code', version: '2024', _count: { sections: 12 } },
                { id: 'fw-2', name: 'SOLAS', version: '2023', _count: { sections: 8 } },
            ];
            mockPrisma.complianceFramework.findMany.mockResolvedValue(frameworks);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body).toHaveLength(2);
            expect(res.body[0].name).toBe('ISM Code');
            expect(mockPrisma.complianceFramework.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    include: { _count: { select: { sections: true } } },
                    orderBy: { createdAt: 'desc' },
                })
            );
        });

        it('returns 500 on database error', async () => {
            mockPrisma.complianceFramework.findMany.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to load frameworks');
        });
    });

    describe('GET /frameworks/:id', () => {
        const handler = getRouteHandler(complianceRouter, 'get', '/frameworks/:id');

        it('returns framework detail with sections and checks', async () => {
            const framework = {
                id: 'fw-1',
                name: 'ISM Code',
                sections: [
                    { id: 's-1', sectionNo: '1', title: 'General', sortOrder: 1, children: [], checks: [] },
                ],
            };
            mockPrisma.complianceFramework.findUnique.mockResolvedValue(framework);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fw-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.id).toBe('fw-1');
            expect(res.body.sections).toHaveLength(1);
        });

        it('filters checks by facilityId query param', async () => {
            mockPrisma.complianceFramework.findUnique.mockResolvedValue({
                id: 'fw-1', name: 'ISM Code', sections: [],
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fw-1' },
                query: { facilityId: 'fac-1' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.complianceFramework.findUnique).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'fw-1' },
                    include: expect.objectContaining({
                        sections: expect.objectContaining({
                            include: expect.objectContaining({
                                checks: { where: { facilityId: 'fac-1' }, orderBy: { createdAt: 'asc' } },
                            }),
                        }),
                    }),
                })
            );
        });

        it('returns 404 when framework not found', async () => {
            mockPrisma.complianceFramework.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Framework not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.complianceFramework.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fw-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to load framework');
        });
    });

    describe('POST /frameworks/seed-ism', () => {
        const handler = getRouteHandler(complianceRouter, 'post', '/frameworks/seed-ism');

        it('seeds ISM framework for a valid facility', async () => {
            mockPrisma.facility.findUnique.mockResolvedValue({ id: 'fac-1', name: 'Ship A' });

            const req = createMockReq({
                user: createMockUser(),
                body: { facilityId: 'fac-1' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.message).toBe('ISM Code framework created successfully');
            expect(seedISMFramework).toHaveBeenCalledWith('company-1', 'fac-1');
        });

        it('returns 400 when facilityId is missing', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {},
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('facilityId is required');
        });

        it('returns 404 when facility not found', async () => {
            mockPrisma.facility.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                body: { facilityId: 'nonexistent' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Facility not found');
        });

        it('returns 500 on seed error', async () => {
            mockPrisma.facility.findUnique.mockResolvedValue({ id: 'fac-1' });
            (seedISMFramework as any).mockRejectedValueOnce(new Error('Seed failed'));

            const req = createMockReq({
                user: createMockUser(),
                body: { facilityId: 'fac-1' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create ISM framework');
        });
    });

    describe('GET /checks', () => {
        const handler = getRouteHandler(complianceRouter, 'get', '/checks');

        it('returns paginated compliance checks', async () => {
            const checks = [
                { id: 'chk-1', status: 'compliant', section: { id: 's-1', sectionNo: '1' }, facility: { id: 'f-1' } },
            ];
            mockPrisma.complianceCheck.findMany.mockResolvedValue(checks);
            mockPrisma.complianceCheck.count.mockResolvedValue(1);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { page: '1', limit: '50' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.data).toHaveLength(1);
            expect(res.body.pagination).toHaveProperty('total', 1);
            expect(res.body.pagination).toHaveProperty('page', 1);
        });

        it('applies filter by facilityId, sectionId, status', async () => {
            mockPrisma.complianceCheck.findMany.mockResolvedValue([]);
            mockPrisma.complianceCheck.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { facilityId: 'f-1', status: 'non_compliant' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.complianceCheck.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        facilityId: 'f-1',
                        status: 'non_compliant',
                    }),
                })
            );
        });

        it('returns 500 on database error', async () => {
            mockPrisma.complianceCheck.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to load checks');
        });
    });

    describe('PUT /checks/:id', () => {
        const handler = getRouteHandler(complianceRouter, 'put', '/checks/:id');

        it('updates a compliance check with new status', async () => {
            mockPrisma.complianceCheck.findUnique.mockResolvedValue({ id: 'chk-1', status: 'not_assessed' });
            mockPrisma.complianceCheck.update.mockResolvedValue({
                id: 'chk-1', status: 'compliant',
                section: { id: 's-1', sectionNo: '1', title: 'General' },
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'chk-1' },
                body: { status: 'compliant', notes: 'All good' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.id).toBe('chk-1');
            expect(res.body.status).toBe('compliant');
        });

        it('returns 404 when check not found', async () => {
            mockPrisma.complianceCheck.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { status: 'compliant' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Check not found');
        });

        it('returns 400 on invalid status', async () => {
            mockPrisma.complianceCheck.findUnique.mockResolvedValue({ id: 'chk-1' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'chk-1' },
                body: { status: 'invalid_status' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Invalid status');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.complianceCheck.findUnique.mockResolvedValue({ id: 'chk-1' });
            mockPrisma.complianceCheck.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'chk-1' },
                body: { notes: 'update notes only' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update check');
        });
    });

    describe('POST /checks/bulk-assess', () => {
        const handler = getRouteHandler(complianceRouter, 'post', '/checks/bulk-assess');

        it('bulk updates checks successfully', async () => {
            mockPrisma.complianceCheck.updateMany.mockResolvedValue({ count: 3 });

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    checkIds: ['c-1', 'c-2', 'c-3'],
                    status: 'compliant',
                    notes: 'Bulk assessed',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.count).toBe(3);
            expect(res.body.message).toBe('3 checks updated');
        });

        it('returns 400 when checkIds is empty', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { checkIds: [], status: 'compliant' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('checkIds is required');
        });

        it('returns 400 on invalid bulk status', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { checkIds: ['c-1'], status: 'garbage_status' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Invalid status');
        });
    });

    describe('GET /score/:facilityId', () => {
        const handler = getRouteHandler(complianceRouter, 'get', '/score/:facilityId');

        it('returns compliance score breakdown', async () => {
            mockPrisma.complianceCheck.findMany.mockResolvedValue([
                { status: 'compliant', priority: 'high' },
                { status: 'compliant', priority: 'medium' },
                { status: 'non_compliant', priority: 'critical' },
                { status: 'not_applicable', priority: 'low' },
            ]);

            const req = createMockReq({
                user: createMockUser(),
                params: { facilityId: 'f-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            // total=4, notApplicable=1, applicable=3, compliant=2, nonCompliant=1
            // score = round(2/3 * 100) = 67
            expect(res.body.total).toBe(4);
            expect(res.body.compliant).toBe(2);
            expect(res.body.nonCompliant).toBe(1);
            expect(res.body.notApplicable).toBe(1);
            expect(res.body.applicable).toBe(3);
            expect(res.body.score).toBe(67);
            expect(res.body.criticalNonCompliant).toBe(1);
        });

        it('returns zero score when no checks exist', async () => {
            mockPrisma.complianceCheck.findMany.mockResolvedValue([]);

            const req = createMockReq({
                user: createMockUser(),
                params: { facilityId: 'f-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.score).toBe(0);
            expect(res.body.total).toBe(0);
        });

        it('returns 500 on database error', async () => {
            mockPrisma.complianceCheck.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { facilityId: 'f-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to calculate compliance score');
        });
    });

    describe('GET /gaps/:facilityId', () => {
        const handler = getRouteHandler(complianceRouter, 'get', '/gaps/:facilityId');

        it('returns non-compliant and not-assessed items', async () => {
            const gaps = [
                { id: 'chk-1', status: 'non_compliant', priority: 'critical', section: { id: 's-1', sectionNo: '1', title: 'Safety' } },
                { id: 'chk-2', status: 'not_assessed', priority: 'medium', section: { id: 's-2', sectionNo: '2', title: 'Training' } },
            ];
            mockPrisma.complianceCheck.findMany.mockResolvedValue(gaps);

            const req = createMockReq({
                user: createMockUser(),
                params: { facilityId: 'f-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body).toHaveLength(2);
            // Critical items come first after sort
            expect(res.body[0].priority).toBe('critical');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.complianceCheck.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { facilityId: 'f-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to load non-compliant items');
        });
    });

    describe('GET /psc-readiness/:facilityId', () => {
        const handler = getRouteHandler(complianceRouter, 'get', '/psc-readiness/:facilityId');

        it('returns PSC readiness score with breakdown', async () => {
            const futureDate = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
            mockPrisma.certificate.findMany.mockResolvedValue([
                { expiryDate: futureDate, status: 'ACTIVE' },
            ]);
            mockPrisma.survey.findMany.mockResolvedValue([
                { dueDate: futureDate, status: 'PENDING' },
            ]);
            mockPrisma.complianceCheck.findMany.mockResolvedValue([
                { status: 'compliant' },
            ]);
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([
                { status: 'APPROVED' },
            ]);

            const req = createMockReq({
                user: createMockUser(),
                params: { facilityId: 'f-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body).toHaveProperty('totalScore');
            expect(res.body).toHaveProperty('riskLevel');
            expect(res.body).toHaveProperty('breakdown');
            expect(res.body.breakdown.certificates).toHaveProperty('score', 100);
            expect(res.body.breakdown.certificates).toHaveProperty('weight', 0.30);
            expect(res.body.totalScore).toBe(100);
            expect(res.body.riskLevel).toBe('low');
        });

        it('returns 500 on top-level error', async () => {
            // Force a top-level error (not inside individual try/catch)
            (getTenantPrisma as any).mockImplementationOnce(() => {
                throw new Error('Tenant error');
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { facilityId: 'f-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to calculate PSC readiness score');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// BRANDING ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Branding Routes', () => {
    describe('GET /public', () => {
        const handler = getRouteHandler(brandingRouter, 'get', '/public');

        it('returns default branding when no subdomain provided', async () => {
            const req = createMockReq({ params: {}, query: {} });
            const res = createMockRes();
            // Add set method for Cache-Control header
            (res as any).set = vi.fn().mockReturnValue(res);

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.primaryColor).toBe('#0f766e');
            expect(res.body.data.appTitle).toBe('ShipMaint');
        });

        it('returns company branding for valid subdomain', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockResolvedValue({
                name: 'Acme Shipping',
                logoUrl: 'branding/logo.png',
                primaryColor: '#FF0000',
                secondaryColor: '#00FF00',
                accentColor: '#0000FF',
                loginBgImage: null,
                faviconUrl: null,
                appTitle: 'AcmeMaint',
                supportEmail: 'support@acme.com',
                supportUrl: 'https://support.acme.com',
            });

            const req = createMockReq({ params: {}, query: { subdomain: 'acme' } });
            const res = createMockRes();
            (res as any).set = vi.fn().mockReturnValue(res);

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.companyName).toBe('Acme Shipping');
            expect(res.body.data.primaryColor).toBe('#FF0000');
        });

        it('returns default branding for unknown subdomain', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockResolvedValue(null);

            const req = createMockReq({ params: {}, query: { subdomain: 'unknown' } });
            const res = createMockRes();
            (res as any).set = vi.fn().mockReturnValue(res);

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.primaryColor).toBe('#0f766e');
        });

        it('returns 500 on database error', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ params: {}, query: { subdomain: 'acme' } });
            const res = createMockRes();
            (res as any).set = vi.fn().mockReturnValue(res);

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not retrieve branding data');
        });
    });

    describe('GET /', () => {
        const handler = getRouteHandler(brandingRouter, 'get', '/');

        it('returns authenticated company branding', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockResolvedValue({
                name: 'My Company',
                logoUrl: null,
                primaryColor: '#123456',
                secondaryColor: null,
                accentColor: null,
                loginBgImage: null,
                faviconUrl: null,
                emailLogoUrl: null,
                appTitle: null,
                supportEmail: null,
                supportUrl: null,
            });

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.companyName).toBe('My Company');
            expect(res.body.data.primaryColor).toBe('#123456');
        });

        it('returns 404 when company not found', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockResolvedValue(null);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Company not found');
        });

        it('returns 500 on database error', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not retrieve branding data');
        });
    });

    describe('PUT /', () => {
        const handler = getRouteHandler(brandingRouter, 'put', '/');

        it('updates branding colors and title', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.update.mockResolvedValue({
                primaryColor: '#FF0000',
                secondaryColor: '#00FF00',
                accentColor: '#0000FF',
                appTitle: 'My App',
                supportEmail: null,
                supportUrl: null,
            });

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    primaryColor: '#FF0000',
                    secondaryColor: '#00FF00',
                    accentColor: '#0000FF',
                    appTitle: 'My App',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.primaryColor).toBe('#FF0000');
        });

        it('returns 400 for invalid hex color', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { primaryColor: 'not-a-hex' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('primaryColor must be a valid hex color');
        });

        it('returns 400 when no fields to update', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {},
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('No fields to update');
        });

        it('returns 500 on database error', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: { appTitle: 'New Title' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not update branding');
        });
    });

    describe('DELETE /logo', () => {
        const handler = getRouteHandler(brandingRouter, 'delete', '/logo');

        it('deletes logo and sets logoUrl to null', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockResolvedValue({ logoUrl: 'branding/logo.png' });
            globalPrisma.company.update.mockResolvedValue({});

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Logo deleted');
        });

        it('returns 500 on database error', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not delete logo');
        });
    });

    describe('PUT /reset', () => {
        const handler = getRouteHandler(brandingRouter, 'put', '/reset');

        it('resets branding to defaults', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockResolvedValue({
                logoUrl: 'branding/logo.png',
                faviconUrl: null,
                loginBgImage: null,
                emailLogoUrl: null,
            });
            globalPrisma.company.update.mockResolvedValue({});

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.primaryColor).toBe('#0f766e');
        });

        it('returns 500 on database error', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not reset branding');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// API KEYS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('API Keys Routes', () => {
    describe('GET /', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'get', '/');

        it('returns all API keys for the company (without hash)', async () => {
            const keys = [
                {
                    id: 'k-1', name: 'Production Key', prefix: 'gemi_abcdefg',
                    permissions: ['read:facilities'], lastUsedAt: null,
                    expiresAt: null, isActive: true, rateLimit: 1000,
                    createdAt: new Date(), updatedAt: new Date(),
                },
            ];
            mockPrisma.apiKey.findMany.mockResolvedValue(keys);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].name).toBe('Production Key');
            // Verify the select does NOT include keyHash
            expect(mockPrisma.apiKey.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    select: expect.not.objectContaining({ keyHash: true }),
                })
            );
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not list API keys');
        });
    });

    describe('POST /', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'post', '/');

        it('creates a new API key and returns plain key once', async () => {
            mockPrisma.apiKey.count.mockResolvedValue(2);
            mockPrisma.apiKey.create.mockResolvedValue({
                id: 'k-new',
                name: 'New Key',
                prefix: 'gemi_aaaaaaa',
                permissions: ['read:facilities'],
                expiresAt: null,
                rateLimit: 1000,
                createdAt: new Date(),
            });

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'New Key', permissions: ['read:facilities'] },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('key'); // plain key shown once
            expect(res.body.warning).toContain('will not be shown again');
        });

        it('returns 400 when name is missing', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {},
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('API key name is required');
        });

        it('returns 400 when max 10 active keys reached', async () => {
            mockPrisma.apiKey.count.mockResolvedValue(10);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'One Too Many' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Maximum 10');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.count.mockResolvedValue(0);
            mockPrisma.apiKey.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Key' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not create API key');
        });
    });

    describe('PUT /:id', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'put', '/:id');

        it('updates API key name and permissions', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'k-1', name: 'Old Name' });
            mockPrisma.apiKey.update.mockResolvedValue({
                id: 'k-1', name: 'Updated Name', prefix: 'gemi_abcdefg',
                permissions: ['read:facilities', 'read:systems'],
                expiresAt: null, rateLimit: 500, isActive: true,
                lastUsedAt: null, updatedAt: new Date(),
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                body: { name: 'Updated Name', permissions: ['read:facilities', 'read:systems'], rateLimit: 500 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Name');
        });

        it('returns 404 when key not found', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('API key not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'k-1' });
            mockPrisma.apiKey.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                body: { name: 'Y' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not update API key');
        });
    });

    describe('DELETE /:id', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'delete', '/:id');

        it('revokes (soft-deletes) an API key', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'k-1', isActive: true });
            mockPrisma.apiKey.update.mockResolvedValue({ id: 'k-1', isActive: false });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('API key revoked');
            expect(mockPrisma.apiKey.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'k-1' },
                    data: { isActive: false },
                })
            );
        });

        it('returns 404 when key to revoke not found', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('API key not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'k-1' });
            mockPrisma.apiKey.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not revoke API key');
        });
    });

    describe('GET /:id/usage', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'get', '/:id/usage');

        it('returns usage stats for an API key', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({
                id: 'k-1', name: 'My Key', prefix: 'gemi_abcdefg',
                lastUsedAt: null, rateLimit: 1000, createdAt: new Date(),
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('key');
            expect(res.body.data).toHaveProperty('usage');
            expect(res.body.data.usage).toHaveLength(30); // last 30 days
            expect(res.body.data.totalRequests).toBe(0);
        });

        it('returns 404 when key not found', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('API key not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not retrieve usage data');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// WEBHOOKS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Webhooks Routes', () => {
    describe('GET /', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'get', '/');

        it('returns all webhook subscriptions with available events', async () => {
            const subscriptions = [
                {
                    id: 'wh-1', url: 'https://example.com/webhook',
                    events: ['work_order.created'], isActive: true,
                    failCount: 0, lastError: null,
                    createdAt: new Date(), updatedAt: new Date(),
                },
            ];
            mockPrisma.webhookSubscription.findMany.mockResolvedValue(subscriptions);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body).toHaveProperty('availableEvents');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.webhookSubscription.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to list webhooks');
        });
    });

    describe('POST /', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'post', '/');

        it('creates a new webhook subscription with secret', async () => {
            mockPrisma.webhookSubscription.count.mockResolvedValue(0);
            mockPrisma.webhookSubscription.create.mockResolvedValue({
                id: 'wh-new', url: 'https://example.com/hook',
                events: ['work_order.created'], isActive: true,
                createdAt: new Date(),
            });

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['work_order.created'],
                    skipVerification: true,
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('secret');
            expect(res.body.warning).toContain('will not be shown again');
        });

        it('returns 400 when URL is missing', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { events: ['work_order.created'] },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Webhook URL is required');
        });

        it('returns 400 when URL is invalid', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { url: 'not-a-url', events: ['work_order.created'] },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Invalid URL format');
        });

        it('returns 400 when events are empty', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { url: 'https://example.com/hook', events: [] },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('At least one event must be selected');
        });

        it('returns 400 when max 20 subscriptions reached', async () => {
            mockPrisma.webhookSubscription.count.mockResolvedValue(20);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['work_order.created'],
                    skipVerification: true,
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Maximum of 20');
        });

        it('returns 400 when no valid events found', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['invalid.event', 'another.invalid'],
                    skipVerification: true,
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('No valid events found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.webhookSubscription.count.mockResolvedValue(0);
            mockPrisma.webhookSubscription.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['work_order.created'],
                    skipVerification: true,
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create webhook');
        });
    });

    describe('PUT /:id', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'put', '/:id');

        it('updates webhook URL and events', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            mockPrisma.webhookSubscription.update.mockResolvedValue({
                id: 'wh-1', url: 'https://new-url.com/hook',
                events: ['work_order.updated'], isActive: true,
                failCount: 0, lastError: null, updatedAt: new Date(),
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: {
                    url: 'https://new-url.com/hook',
                    events: ['work_order.updated'],
                },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.url).toBe('https://new-url.com/hook');
        });

        it('resets fail count when re-enabling', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1', isActive: false });
            mockPrisma.webhookSubscription.update.mockResolvedValue({
                id: 'wh-1', isActive: true, failCount: 0, lastError: null,
                url: 'https://example.com', events: [], updatedAt: new Date(),
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: { isActive: true },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.webhookSubscription.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        isActive: true,
                        failCount: 0,
                        lastError: null,
                    }),
                })
            );
        });

        it('returns 404 when webhook not found', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { url: 'https://x.com' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Webhook not found');
        });

        it('returns 400 on invalid URL format', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: { url: 'not-valid-url' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Invalid URL format');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            mockPrisma.webhookSubscription.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: { isActive: false },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update webhook');
        });
    });

    describe('DELETE /:id', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'delete', '/:id');

        it('deletes a webhook subscription', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            mockPrisma.webhookSubscription.delete.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Webhook deleted');
        });

        it('returns 404 when webhook to delete not found', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Webhook not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            mockPrisma.webhookSubscription.delete.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete webhook');
        });
    });

    describe('POST /:id/test', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'post', '/:id/test');

        it('sends a test webhook successfully', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.statusCode).toBe(200);
            expect(res.body.data.duration).toBe(150);
            expect(sendTestWebhook).toHaveBeenCalledWith('wh-1');
        });

        it('returns 404 when webhook not found for test', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Webhook not found');
        });

        it('returns 500 on send test error', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            (sendTestWebhook as any).mockRejectedValueOnce(new Error('Send failed'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to send test webhook');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// BOM (BILL OF MATERIALS) ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('BOM Routes', () => {
    describe('GET /:partId/bom', () => {
        const handler = getRouteHandler(bomRouter, 'get', '/:partId/bom');

        it('returns BOM entries for a part', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({ id: 'p-1', name: 'Engine' });
            const bomEntries = [
                {
                    id: 'bom-1', partId: 'p-1', inventoryItemId: 'inv-1', quantity: 2,
                    inventoryItem: { id: 'inv-1', name: 'Filter', partNumber: 'FLT-001', unit: 'pcs', currentStock: 10, minimumStock: 5 },
                },
            ];
            mockPrisma.billOfMaterial.findMany.mockResolvedValue(bomEntries);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].inventoryItem.name).toBe('Filter');
        });

        it('returns 404 when part not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Part not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch BOM');
        });
    });

    describe('POST /:partId/bom', () => {
        const handler = getRouteHandler(bomRouter, 'post', '/:partId/bom');

        it('creates a BOM entry successfully', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({ id: 'p-1', name: 'Engine' });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: 'inv-1', name: 'Filter' });
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue(null); // no duplicate
            mockPrisma.billOfMaterial.create.mockResolvedValue({
                id: 'bom-new', partId: 'p-1', inventoryItemId: 'inv-1', quantity: 3,
                inventoryItem: { id: 'inv-1', name: 'Filter', partNumber: 'FLT-001', unit: 'pcs', currentStock: 10, minimumStock: 5 },
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'inv-1', quantity: 3 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.quantity).toBe(3);
        });

        it('returns 404 when part not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'nonexistent' },
                body: { inventoryItemId: 'inv-1', quantity: 1 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Part not found');
        });

        it('returns 404 when inventory item not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({ id: 'p-1' });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'nonexistent', quantity: 1 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Inventory item not found');
        });

        it('returns 409 when BOM entry already exists for the item', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({ id: 'p-1' });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: 'inv-1' });
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue({ id: 'bom-existing' });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'inv-1', quantity: 1 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toContain('already in the BOM');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({ id: 'p-1' });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: 'inv-1' });
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue(null);
            mockPrisma.billOfMaterial.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'inv-1', quantity: 1 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create BOM entry');
        });
    });

    describe('PUT /:partId/bom/:bomId', () => {
        const handler = getRouteHandler(bomRouter, 'put', '/:partId/bom/:bomId');

        it('updates a BOM entry quantity', async () => {
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue({ id: 'bom-1', partId: 'p-1' });
            mockPrisma.billOfMaterial.update.mockResolvedValue({
                id: 'bom-1', quantity: 5, notes: 'Updated',
                inventoryItem: { id: 'inv-1', name: 'Filter', partNumber: 'FLT-001', unit: 'pcs', currentStock: 10, minimumStock: 5 },
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                body: { quantity: 5, notes: 'Updated' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.quantity).toBe(5);
        });

        it('returns 404 when BOM entry not found', async () => {
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'nonexistent' },
                body: { quantity: 2 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('BOM entry not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue({ id: 'bom-1' });
            mockPrisma.billOfMaterial.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                body: { quantity: 2 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update BOM entry');
        });
    });

    describe('DELETE /:partId/bom/:bomId', () => {
        const handler = getRouteHandler(bomRouter, 'delete', '/:partId/bom/:bomId');

        it('deletes a BOM entry', async () => {
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue({ id: 'bom-1', partId: 'p-1' });
            mockPrisma.billOfMaterial.delete.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('BOM entry deleted');
        });

        it('returns 404 when BOM entry to delete not found', async () => {
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'ghost' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('BOM entry not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue({ id: 'bom-1' });
            mockPrisma.billOfMaterial.delete.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete BOM entry');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// RUNNING HOURS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Running Hours Routes', () => {
    describe('GET /:partId/running-hours', () => {
        const handler = getRouteHandler(runningHoursRouter, 'get', '/:partId/running-hours');

        it('returns running hours logs with pagination', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({ id: 'p-1' });
            const logs = [
                { id: 'rh-1', reading: 1500, recordedAt: new Date(), recordedBy: { id: 'u-1', name: 'John' } },
            ];
            mockPrisma.runningHoursLog.findMany.mockResolvedValue(logs);
            mockPrisma.runningHoursLog.count.mockResolvedValue(1);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                query: { page: '1', limit: '50' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.pagination).toHaveProperty('total', 1);
        });

        it('returns 404 when part not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Part not found');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch running hours logs');
        });
    });

    describe('POST /:partId/running-hours', () => {
        const handler = getRouteHandler(runningHoursRouter, 'post', '/:partId/running-hours');

        it('records a new running hours reading', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', name: 'Engine',
                runningHoursEnabled: true,
                currentRunningHours: 1000,
                nextMaintenanceHours: null,
                warningHoursBefore: 50,
                assignments: [],
                system: { name: 'Main Engine', facility: { id: 'f-1', name: 'Ship A' } },
            });
            const logResult = {
                id: 'rh-new', reading: 1100, partId: 'p-1',
                recordedBy: { id: 'u-1', name: 'John' },
            };
            mockPrisma.runningHoursLog.create.mockResolvedValue(logResult);
            mockPrisma.part.update.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 1100, notes: 'Monthly reading' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.reading).toBe(1100);
        });

        it('returns 404 when part not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'nonexistent' },
                body: { reading: 500 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Part not found');
        });

        it('returns 400 when running hours not enabled', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', runningHoursEnabled: false,
                currentRunningHours: 0, assignments: [],
                system: { name: 'Main', facility: { id: 'f-1', name: 'Ship' } },
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 500 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Running hours tracking is not enabled');
        });

        it('returns 400 when reading is less than current hours', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', name: 'Engine',
                runningHoursEnabled: true,
                currentRunningHours: 1000,
                assignments: [],
                system: { name: 'Main', facility: { id: 'f-1', name: 'Ship' } },
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 500 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('cannot be less than current running hours');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', runningHoursEnabled: true,
                currentRunningHours: 0, nextMaintenanceHours: null,
                warningHoursBefore: 50, assignments: [],
                system: { name: 'Main', facility: { id: 'f-1', name: 'Ship' } },
            });
            mockPrisma.$transaction.mockRejectedValue(new Error('TX error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 100 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to record running hours');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SCAN (QR CODE) ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Scan Routes', () => {
    describe('GET /:entityType/:entityId', () => {
        const handler = getRouteHandler(scanRouter, 'get', '/:entityType/:entityId');

        it('redirects facility scan to correct frontend URL', async () => {
            const req = createMockReq({
                params: { entityType: 'facility', entityId: 'f-123' },
                query: {},
            });
            const res = createMockRes();
            // The redirect in scan.ts uses (statusCode, url) pattern
            (res as any).redirect = vi.fn((statusOrUrl: any, url?: any) => {
                if (url) {
                    (res as any).statusCode = statusOrUrl;
                    (res as any).redirectUrl = url;
                } else {
                    (res as any).statusCode = 302;
                    (res as any).redirectUrl = statusOrUrl;
                }
            });

            await handler(req, res);

            expect((res as any).redirect).toHaveBeenCalledWith(
                302,
                expect.stringContaining('/facilities/f-123')
            );
            expect((res as any).redirect).toHaveBeenCalledWith(
                302,
                expect.stringContaining('scan=facility')
            );
        });

        it('redirects system scan to facilities URL', async () => {
            const req = createMockReq({
                params: { entityType: 'system', entityId: 'sys-456' },
                query: {},
            });
            const res = createMockRes();
            (res as any).redirect = vi.fn();

            await handler(req, res);

            expect((res as any).redirect).toHaveBeenCalledWith(
                302,
                expect.stringContaining('/facilities/sys-456')
            );
        });

        it('redirects part scan to facilities URL', async () => {
            const req = createMockReq({
                params: { entityType: 'part', entityId: 'part-789' },
                query: {},
            });
            const res = createMockRes();
            (res as any).redirect = vi.fn();

            await handler(req, res);

            expect((res as any).redirect).toHaveBeenCalledWith(
                302,
                expect.stringContaining('/facilities/part-789')
            );
        });

        it('returns 400 for invalid entity type', async () => {
            const req = createMockReq({
                params: { entityType: 'invalid', entityId: 'abc' },
                query: {},
            });
            const res = createMockRes();
            (res as any).send = vi.fn().mockReturnValue(res);
            (res as any).redirect = vi.fn();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect((res as any).send).toHaveBeenCalledWith('Invalid QR code');
        });
    });
});
