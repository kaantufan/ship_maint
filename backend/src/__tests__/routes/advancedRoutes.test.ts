import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../helpers';
import { createMockPrisma } from '../helpers/mockPrisma';

// ─── Extended mock prisma factory that includes all models needed ───────────

const EXTRA_MODELS = [
    'certificate', 'survey', 'billOfMaterial', 'runningHoursLog',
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
        groupBy: vi.fn().mockResolvedValue([])};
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

vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));

vi.mock('../../config/database', () => {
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
        groupBy: vi.fn().mockResolvedValue([])});
    const _allModels = [
        'user', 'company', 'facility', 'system', 'part',
        'maintenanceRecord', 'inventoryItem', 'stockMovement',
        'workOrder', 'workOrderChecklist', 'notification',
        'refreshToken', 'adminUser', 'rank', 'supplier',
        'facilityAssignment', 'partAssignment', 'tenantDomain',
        'auditLog', 'document', 'facilityType', 'maintenanceType',
        'certificate', 'survey', 'billOfMaterial', 'runningHoursLog',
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

vi.mock('../../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }}));

vi.mock('../../config/cache', () => {
    const cache = {
        get: vi.fn().mockReturnValue(undefined),
        set: vi.fn(),
        invalidate: vi.fn(),
        invalidateTenant: vi.fn(),
        clear: vi.fn()};
    return {
        default: cache,
        cache,
        cacheKey: vi.fn((...args: string[]) => args.join(':'))};
});

vi.mock('../../config', () => ({
    config: {
        appUrl: 'http://localhost:5173',
        port: 3001,
        nodeEnv: 'test'}}));

vi.mock('../../middleware', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    requireRole: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkFacilityFeature: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    facilityResolver: vi.fn((_req: any, _res: any, next: any) => next()),
    hasPermission: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkFacilityAccess: vi.fn((_req: any, _res: any, next: any) => next()),
    checkPartAccess: vi.fn((_req: any, _res: any, next: any) => next()),
    validateBomCreate: [] as any[],
    validateBomUpdate: [] as any[],
    validateRunningHoursLog: [] as any[]}));

vi.mock('../../middleware/auth', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next())}));

vi.mock('express-validator', () => {
    const makeChain = (): any => {
        const fn: any = (_req: any, _res: any, next: any) => next?.();
        const methods = ['trim', 'notEmpty', 'isLength', 'isUUID', 'isEmail', 'isBoolean',
            'isInt', 'isFloat', 'isNumeric', 'optional', 'withMessage', 'isString',
            'isIn', 'isISO8601', 'isArray', 'toInt', 'isDate', 'matches', 'normalizeEmail',
            'custom', 'bail', 'escape', 'isURL', 'isJSON', 'isEmpty', 'equals',
            'contains', 'isMobilePhone', 'isIP', 'isCurrency'];
        for (const m of methods) {
            fn[m] = vi.fn(() => fn);
        }
        return fn;
    };
    return {
        validationResult: vi.fn(() => ({
            isEmpty: () => true,
            array: () => []})),
        body: vi.fn(() => makeChain()),
        param: vi.fn(() => makeChain()),
        query: vi.fn(() => makeChain())};
});

vi.mock('@prisma/client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@prisma/client')>();
    return {
        ...actual,
        UserRole: {
            ...actual.UserRole,
            ADMIN: 'ADMIN',
            TECHNICIAN: 'TECHNICIAN',
        },
        NotificationType: {
            ...actual.NotificationType,
            RUNNING_HOURS_DUE: 'RUNNING_HOURS_DUE',
            RUNNING_HOURS_OVERDUE: 'RUNNING_HOURS_OVERDUE',
        },
    };
});

vi.mock('../../services/planService', () => ({
    planService: {
        canUseFeature: vi.fn().mockResolvedValue(true)}}));

vi.mock('../../middleware/apiKeyAuth', () => ({
    API_PERMISSIONS: [
        'read:facilities', 'write:facilities',
        'read:systems', 'write:systems',
        'read:parts', 'write:parts',
        'read:maintenance', 'write:maintenance',
        'read:work-orders', 'write:work-orders',
        'read:inventory', 'write:inventory',
        'read:fleet',
    ]}));

vi.mock('../../services/webhookService', () => ({
    WEBHOOK_EVENTS: [
        'work_order.created', 'work_order.updated', 'work_order.completed',
        'maintenance.completed', 'maintenance.overdue',
        'inventory.low_stock',
    ],
    sendTestWebhook: vi.fn().mockResolvedValue({ success: true, statusCode: 200, duration: 150, error: null })}));

vi.mock('../../services/storageService', () => ({
    getStorageService: vi.fn(() => ({
        upload: vi.fn().mockResolvedValue('branding/logo.png'),
        delete: vi.fn().mockResolvedValue(undefined),
        getSignedUrl: vi.fn().mockResolvedValue('https://signed-url.example.com/logo.png')}))}));

vi.mock('../../services/storageDeletionOutboxService', () => ({
    enforceStorageReferenceWriteDeadline: vi.fn().mockResolvedValue(undefined),
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS: { maxWait: 10_000, timeout: 60_000 },
    queueStorageDeletion: vi.fn().mockResolvedValue({ id: 'deletion-1' }),
    processStorageDeletion: vi.fn().mockResolvedValue(true),
    reserveStorageUploadsForWrite: vi.fn().mockResolvedValue([{
        id: 'reservation-1',
        generation: 0,
        objectKey: 'branding/logo.png',
        byteSize: 3n,
    }]),
    retireStorageUploadReservation: vi.fn().mockResolvedValue(undefined),
    writeReservedStorageUpload: vi.fn().mockResolvedValue(undefined),
}));

// Branding asset validation has its own focused contract suite. Keep this
// route fixture a valid, deterministic upload so the route tests exercise the
// tenant delegate and response contract rather than image codec bytes.
vi.mock('../../services/brandingAssetValidation', () => ({
    BrandingAssetValidationError: class BrandingAssetValidationError extends Error {},
    validateBrandingAsset: vi.fn(async ({ kind, buffer }: { kind: string; buffer: Buffer }) => ({
        buffer,
        extension: kind === 'favicon' ? '.ico' : '.png',
        contentType: kind === 'favicon' ? 'image/x-icon' : 'image/png',
    })),
}));

vi.mock('multer', () => {
    const multerInstance = {
        single: vi.fn(() => (_req: any, _res: any, next: any) => next())};
    const multerFn: any = vi.fn(() => multerInstance);
    multerFn.memoryStorage = vi.fn(() => ({}));
    return { default: multerFn };
});

vi.mock('crypto', () => ({
    createHash: vi.fn(() => ({
        update: vi.fn().mockReturnThis(),
        digest: vi.fn().mockReturnValue('branding-test-version'),
    })),
    default: {
        createHash: vi.fn(() => ({
            update: vi.fn().mockReturnThis(),
            digest: vi.fn().mockReturnValue('branding-test-version'),
        })),
        randomBytes: vi.fn(() => ({
            toString: vi.fn().mockReturnValue('a'.repeat(64))}))},
    randomBytes: vi.fn(() => ({
        toString: vi.fn().mockReturnValue('a'.repeat(64))}))}));

vi.mock('bcryptjs', () => ({
    default: {
        hash: vi.fn().mockResolvedValue('$2a$10$hashedkey')},
    hash: vi.fn().mockResolvedValue('$2a$10$hashedkey')}));

// The scheduler pulls in the mobile notifier, which needs the real crypto this file mocks.
vi.mock('../../utils/workOrderScheduler', () => ({ generatePlannedWorkOrderForPart: vi.fn().mockResolvedValue(null) }));

vi.mock('../../utils/notifications', () => ({
    createBulkNotifications: vi.fn().mockResolvedValue(undefined)}));

vi.mock('../../services/workOrderService', () => ({
    BusinessRuleError: class BusinessRuleError extends Error {
        constructor(message: string) {
            super(message);
            this.name = 'BusinessRuleError';
        }
    }}));

vi.mock('../../utils/urlValidator', () => ({
    validatePublicUrl: vi.fn().mockResolvedValue(null)}));

vi.mock('../../middleware/validators', () => ({
    validateApiKeyCreate: [] as any[],
    validateWebhookCreate: [] as any[],
    validateRequiredString: vi.fn(() => (_req: any, _res: any, next: any) => next?.()),
    validateOptionalString: vi.fn(() => (_req: any, _res: any, next: any) => next?.()),
    validateBomCreate: [] as any[],
    validateBomUpdate: [] as any[],
    validateRunningHoursLog: [] as any[],
    validateRepeatCheck: [] as any[]}));

// ─── Now import modules under test ──────────────────────────────────────────

import { getTenantPrisma } from '../../config/tenantPrisma';
import { prisma } from '../../config/database';
import { validationResult } from 'express-validator';
import { sendTestWebhook } from '../../services/webhookService';
import { validatePublicUrl } from '../../utils/urlValidator';
import fleetRouter from '../../routes/fleet';
import brandingRouter from '../../routes/branding';
import apiKeysRouter from '../../routes/apiKeys';
import webhooksRouter from '../../routes/webhooks';
import bomRouter from '../../routes/bom';
import runningHoursRouter from '../../routes/runningHours';
import scanRouter from '../../routes/scan';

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
        mockPrisma.company = globalPrisma.company;
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// FLEET ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Fleet Routes', () => {
    const selectedFacility = {
        id: 'f-1',
        name: 'Ship A',
        sector: 'MARITIME' as any,
        companyId: 'company-1',
        isActive: true,
        slaEnabled: false,
    };

    function createFleetReq(
        overrides: Parameters<typeof createMockReq>[0] = {},
    ) {
        return createMockReq({
            user: createMockUser(),
            facility: selectedFacility,
            headers: { 'x-facility-id': selectedFacility.id },
            params: {},
            query: {},
            ...overrides,
        });
    }

    it.each(['/overview', '/health-scores', '/alerts', '/comparison'])(
        'returns FACILITY_CONTEXT_REQUIRED for GET %s without a resolved facility',
        async (path) => {
            const handler = getRouteHandler(fleetRouter, 'get', path);
            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                error: {
                    code: 'FACILITY_CONTEXT_REQUIRED',
                    message: expect.any(String),
                },
            });
        },
    );

    describe('GET /overview', () => {
        const handler = getRouteHandler(fleetRouter, 'get', '/overview');

        it('returns the selected-facility overview with aggregated counts and health score', async () => {
            mockPrisma.facility.count.mockResolvedValue(1);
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

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('totalFacilities');
            expect(res.body.data).toHaveProperty('totalSystems');
            expect(res.body.data).toHaveProperty('totalParts');
            expect(res.body.data).toHaveProperty('overallHealth');
            expect(res.body.data).toHaveProperty('healthStatus');
            expect(res.body.data.totalFacilities).toBe(1);
            expect(res.body.data.openWorkOrders).toBe(7);

            // Same date rule as the cards, lists and badges: expired only a full day after the
            // expiry date, never RENEWED or SUSPENDED; overdue surveys exclude person-set statuses.
            const [expired, expiring] = mockPrisma.certificate.count.mock.calls.slice(-2).map(([args]: Array<{ where: { expiryDate: object } }>) => args.where);
            const derivedCerts = { in: ['ACTIVE', 'EXPIRING_SOON', 'EXPIRED'] };
            expect(expired).toMatchObject({ status: derivedCerts, expiryDate: { lte: expect.any(Date) } });
            expect(Object.keys(expired.expiryDate)).toEqual(['lte']);
            expect(expiring).toMatchObject({ status: derivedCerts, expiryDate: { gt: expect.any(Date), lte: expect.any(Date) } });
            expect(mockPrisma.survey.count.mock.calls.at(-1)[0].where).toMatchObject({
                status: { in: ['SCHEDULED', 'DUE_SOON', 'OVERDUE'] },
                dueDate: { lte: expect.any(Date) },
            });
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

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.overallHealth).toBe(80);
            // 80 is exactly the boundary: score > 80 => 'good', otherwise 'warning'
            expect(res.body.data.healthStatus).toBe('warning');
        });

        it('returns good health status when score > 80', async () => {
            // All zeros => score = 100
            mockPrisma.facility.count.mockResolvedValue(1);
            mockPrisma.system.count.mockResolvedValue(5);
            mockPrisma.part.count.mockResolvedValue(0);
            mockPrisma.certificate.count.mockResolvedValue(0);
            mockPrisma.survey.count.mockResolvedValue(0);
            mockPrisma.workOrder.count.mockResolvedValue(0);

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.data.overallHealth).toBe(100);
            expect(res.body.data.healthStatus).toBe('good');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.facility.count.mockRejectedValue(new Error('DB down'));

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'FLEET_OVERVIEW_ERROR',
                    message: 'Could not load fleet overview',
                },
            });
        });
    });

    describe('GET /health-scores', () => {
        const handler = getRouteHandler(fleetRouter, 'get', '/health-scores');

        it('returns the selected facility health score', async () => {
            mockPrisma.facility.findMany.mockResolvedValue([
                {
                    id: 'f-1', name: 'Ship A', identifier: 'SA-001', isActive: true,
                    facilityType: { name: 'Cargo' },
                    systems: [{ id: 's-1' }, { id: 's-2' }]},
            ]);
            // For Ship A: overdue=0, upcoming=0, expiredCert=0, expiringCert=0, overdueSurvey=0, totalParts=5, openWO=0
            mockPrisma.part.count.mockResolvedValue(0);
            mockPrisma.certificate.count.mockResolvedValue(0);
            mockPrisma.survey.count.mockResolvedValue(0);
            mockPrisma.workOrder.count.mockResolvedValue(0);

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data.length).toBe(1);
            expect(res.body.data[0]).toHaveProperty('facilityId');
            expect(res.body.data[0]).toHaveProperty('healthScore');
            expect(res.body.data[0]).toHaveProperty('healthStatus');
        });

        it('returns 500 on database error', async () => {
            mockPrisma.facility.findMany.mockRejectedValue(new Error('DB error'));

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'FLEET_HEALTH_SCORES_ERROR',
                    message: 'Could not load health scores',
                },
            });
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
                    system: { name: 'Main Engine', facility: { id: 'f-1', name: 'Ship A' } }},
            ]);
            mockPrisma.certificate.findMany.mockResolvedValue([]);
            mockPrisma.survey.findMany.mockResolvedValue([]);

            const req = createFleetReq();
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

            const req = createFleetReq({ query: { limit: '5' }});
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
                    facility: { id: 'f-1', name: 'Ship A' }},
            ]);
            mockPrisma.survey.findMany.mockResolvedValue([]);

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            const certAlert = res.body.data.find((a: any) => a.type === 'expiring_certificate');
            expect(certAlert).toBeDefined();
            expect(certAlert.severity).toBe('high'); // <= 7 days
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findMany.mockRejectedValue(new Error('DB error'));

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'FLEET_ALERTS_ERROR',
                    message: 'Could not load fleet alerts',
                },
            });
        });
    });

    describe('GET /comparison', () => {
        const handler = getRouteHandler(fleetRouter, 'get', '/comparison');

        it('returns comparison data for the selected facility', async () => {
            mockPrisma.facility.findMany.mockResolvedValue([
                {
                    id: 'f-1', name: 'Ship A',
                    _count: { systems: 3, certificates: 5, surveys: 2, workOrders: 4 }},
            ]);
            mockPrisma.system.findMany.mockResolvedValue([{ id: 's-1' }]);
            mockPrisma.part.count.mockResolvedValue(10);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(5);

            const req = createFleetReq();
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

            const req = createFleetReq();
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'FLEET_COMPARISON_ERROR',
                    message: 'Could not load fleet comparison data',
                },
            });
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
            expect(res.body.data.appTitle).toBe('Neryth');
        });

        it('returns company branding for the host-resolved tenant', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findFirst.mockResolvedValue({
                name: 'Acme Shipping',
                subdomain: 'acme',
                logoUrl: 'branding/logo.png',
                primaryColor: '#FF0000',
                secondaryColor: '#00FF00',
                accentColor: '#0000FF',
                loginBgImage: null,
                faviconUrl: null,
                appTitle: 'AcmeMaint',
                supportUrl: 'https://support.acme.com',
                updatedAt: new Date('2026-08-12T10:00:00.000Z')});

            const req = createMockReq({
                params: {},
                query: { subdomain: 'acme' },
                tenantId: 'tenant-acme',
                tenantSubdomain: 'acme',
            });
            const res = createMockRes();
            (res as any).set = vi.fn().mockReturnValue(res);

            await handler(req, res);

            expect(globalPrisma.company.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 'tenant-acme', isActive: true, status: { not: 'suspended' } },
            }));
            expect(res.body.success).toBe(true);
            expect(res.body.data.companyName).toBe('Acme Shipping');
            expect(res.body.data.primaryColor).toBe('#FF0000');
            expect(res.body.data).not.toHaveProperty('supportEmail');
        });

        it('ignores a subdomain query without a host-resolved tenant', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findFirst.mockClear();
            globalPrisma.company.findUnique.mockClear();

            const req = createMockReq({ params: {}, query: { subdomain: 'acme' } });
            const res = createMockRes();
            Object.assign(res, { set: vi.fn().mockReturnValue(res) });

            await handler(req, res);

            expect(globalPrisma.company.findFirst).not.toHaveBeenCalled();
            expect(globalPrisma.company.findUnique).not.toHaveBeenCalled();
            expect(res.body.success).toBe(true);
            expect(res.body.data.primaryColor).toBe('#0f766e');
            expect(res.body.data).not.toHaveProperty('companyName');
        });

        it('returns default branding for an inactive or unknown host tenant', async () => {
            vi.mocked(prisma.company.findFirst).mockResolvedValue(null);

            const req = createMockReq({ params: {}, query: {}, tenantId: 'tenant-gone' });
            const res = createMockRes();
            (res as any).set = vi.fn().mockReturnValue(res);

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.primaryColor).toBe('#0f766e');
        });

        it('returns 500 on database error', async () => {
            const globalPrisma = prisma as any;
            globalPrisma.company.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ params: {}, query: {}, tenantId: 'tenant-acme' });
            const res = createMockRes();
            (res as any).set = vi.fn().mockReturnValue(res);

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({ code: 'BRANDING_FETCH_FAILED', message: 'Could not retrieve branding data' });
            globalPrisma.company.findFirst.mockResolvedValue(null);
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
                updatedAt: new Date('2026-08-12T10:00:00.000Z')});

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
                subdomain: 'company',
                logoUrl: null,
                faviconUrl: null,
                loginBgImage: null,
                updatedAt: new Date('2026-08-12T10:00:00.000Z')});

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    primaryColor: '#FF0000',
                    secondaryColor: '#00FF00',
                    accentColor: '#0000FF',
                    appTitle: 'My App'},
                params: {},
                query: {}});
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
                query: {}});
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
                query: {}});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Could not update branding');
        });
    });

    describe('POST /logo', () => {
        const handler = getRouteHandler(brandingRouter, 'post', '/logo');

        it('reads and updates logo state through the authenticated tenant company delegate', async () => {
            const tenantCompany = {
                findUnique: vi.fn().mockResolvedValue({ logoUrl: null, logoFileSize: null }),
                update: vi.fn().mockResolvedValue({
                    subdomain: 'company', logoUrl: 'branding/logo.png', faviconUrl: null,
                    loginBgImage: null, appTitle: null, updatedAt: new Date('2026-08-12T10:00:00.000Z'),
                }),
            };
            mockPrisma.company = tenantCompany;
            const globalCompany = (prisma as any).company;
            const req = createMockReq({
                user: createMockUser({ companyId: 'company-1' }),
                file: {
                    fieldname: 'file',
                    originalname: 'logo.png',
                    encoding: '7bit',
                    mimetype: 'image/png',
                    size: 3,
                    buffer: Buffer.from('png'),
                },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(getTenantPrisma).toHaveBeenCalledWith('company-1');
            expect(tenantCompany.findUnique).toHaveBeenCalledWith({
                where: { id: 'company-1' },
                select: { logoUrl: true, logoFileSize: true },
            });
            expect(tenantCompany.update).toHaveBeenCalledWith({
                where: { id: 'company-1' },
                data: { logoUrl: 'branding/logo.png', logoFileSize: 3n },
                select: {
                    subdomain: true,
                    logoUrl: true,
                    faviconUrl: true,
                    loginBgImage: true,
                    appTitle: true,
                    updatedAt: true,
                },
            });
            expect(globalCompany.findUnique).not.toHaveBeenCalled();
            expect(globalCompany.update).not.toHaveBeenCalled();
        });
    });

    describe('POST /favicon', () => {
        const handler = getRouteHandler(brandingRouter, 'post', '/favicon');

        it('reads and updates favicon state through the authenticated tenant company delegate', async () => {
            const tenantCompany = {
                findUnique: vi.fn().mockResolvedValue({ faviconUrl: null, faviconFileSize: null }),
                update: vi.fn().mockResolvedValue({
                    subdomain: 'company', logoUrl: null, faviconUrl: 'branding/favicon.ico',
                    loginBgImage: null, appTitle: null, updatedAt: new Date('2026-08-12T10:00:00.000Z'),
                }),
            };
            mockPrisma.company = tenantCompany;
            const globalCompany = (prisma as any).company;
            const req = createMockReq({
                user: createMockUser({ companyId: 'company-1' }),
                file: {
                    fieldname: 'file',
                    originalname: 'favicon.ico',
                    encoding: '7bit',
                    mimetype: 'image/x-icon',
                    size: 3,
                    buffer: Buffer.from('ico'),
                },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(getTenantPrisma).toHaveBeenCalledWith('company-1');
            expect(tenantCompany.findUnique).toHaveBeenCalledWith({
                where: { id: 'company-1' },
                select: { faviconUrl: true, faviconFileSize: true },
            });
            expect(tenantCompany.update).toHaveBeenCalledWith({
                where: { id: 'company-1' },
                data: { faviconUrl: 'branding/logo.png', faviconFileSize: 3n },
                select: {
                    subdomain: true,
                    logoUrl: true,
                    faviconUrl: true,
                    loginBgImage: true,
                    appTitle: true,
                    updatedAt: true,
                },
            });
            expect(globalCompany.findUnique).not.toHaveBeenCalled();
            expect(globalCompany.update).not.toHaveBeenCalled();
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
                emailLogoUrl: null});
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
    const facilityId = '22222222-2222-4222-8222-222222222222';

    describe('GET /', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'get', '/');

        it('returns all API keys for the company (without hash)', async () => {
            const keys = [
                {
                    id: 'k-1', name: 'Production Key', prefix: 'gemi_abcdefg',
                    permissions: ['read:facilities'], lastUsedAt: null,
                    expiresAt: null, isActive: true, rateLimit: 1000,
                    createdAt: new Date(), updatedAt: new Date()},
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
                    select: expect.not.objectContaining({ keyHash: true })})
            );
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'API_KEY_LIST_FAILED',
                message: 'Could not list API keys',
            });
        });
    });

    describe('POST /', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'post', '/');

        it('creates a new API key and returns plain key once', async () => {
            mockPrisma.apiKey.count.mockResolvedValue(2);
            mockPrisma.facility.findMany.mockResolvedValue([{ id: facilityId }]);
            mockPrisma.apiKey.create.mockResolvedValue({
                id: 'k-new',
                name: 'New Key',
                prefix: 'gemi_aaaaaaa',
                permissions: { version: 1, permissions: ['read:facilities'], facilityIds: [facilityId] },
                expiresAt: null,
                rateLimit: 1000,
                createdAt: new Date()});

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'New Key',
                    permissions: ['read:facilities'],
                    facilityIds: [facilityId],
                    expiresAt: '2099-01-01T00:00:00.000Z',
                },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('key'); // plain key shown once
            expect(res.body.warning).toContain('will not be shown again');
        });

        it('returns 400 when name is missing', async () => {
            // Make validationResult return an error for missing name
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'name is required' }]});

            const req = createMockReq({
                user: createMockUser(),
                body: {},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'API_KEY_INPUT_INVALID',
                message: 'name is required',
            });
        });

        it('returns 409 when max 10 active keys reached', async () => {
            mockPrisma.apiKey.count.mockResolvedValue(10);
            mockPrisma.facility.findMany.mockResolvedValue([{ id: facilityId }]);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'One Too Many',
                    permissions: ['read:facilities'],
                    facilityIds: [facilityId],
                    expiresAt: '2099-01-01T00:00:00.000Z',
                },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'API_KEY_LIMIT_REACHED',
                message: 'Maximum 10 active API keys can be created',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.count.mockResolvedValue(0);
            mockPrisma.facility.findMany.mockResolvedValue([{ id: facilityId }]);
            mockPrisma.apiKey.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'Key',
                    permissions: ['read:facilities'],
                    facilityIds: [facilityId],
                    expiresAt: '2099-01-01T00:00:00.000Z',
                },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'API_KEY_CREATE_FAILED',
                message: 'Could not create API key',
            });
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
                lastUsedAt: null, updatedAt: new Date()});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                body: { name: 'Updated Name', permissions: ['read:facilities', 'read:systems'], rateLimit: 500 },
                query: {}});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'API_KEY_NOT_FOUND',
                message: 'API key not found',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'k-1' });
            mockPrisma.apiKey.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                body: { name: 'Y' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'API_KEY_UPDATE_FAILED',
                message: 'Could not update API key',
            });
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('API key revoked');
            expect(mockPrisma.apiKey.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'k-1' },
                    data: { isActive: false }})
            );
        });

        it('returns 404 when key to revoke not found', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'API_KEY_NOT_FOUND',
                message: 'API key not found',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({ id: 'k-1' });
            mockPrisma.apiKey.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'API_KEY_REVOKE_FAILED',
                message: 'Could not revoke API key',
            });
        });
    });

    describe('GET /:id/usage', () => {
        const handler = getRouteHandlerFromUseRouter(apiKeysRouter, 'get', '/:id/usage');

        it('returns usage stats for an API key', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue({
                id: 'k-1', name: 'My Key', prefix: 'gemi_abcdefg',
                lastUsedAt: null, rateLimit: 1000, createdAt: new Date()});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('key');
            expect(res.body.data).toHaveProperty('usage');
            expect(res.body.data.usage).toEqual([]);
            expect(res.body.data.totalRequests).toBeNull();
            expect(res.body.warning).toBe('Durable API usage analytics are not enabled.');
        });

        it('returns 404 when key not found', async () => {
            mockPrisma.apiKey.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'API_KEY_NOT_FOUND',
                message: 'API key not found',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.apiKey.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'k-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'API_KEY_USAGE_FAILED',
                message: 'Could not retrieve usage data',
            });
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
                    createdAt: new Date(), updatedAt: new Date()},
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
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_LIST_FAILED',
                message: 'Failed to list webhooks',
            });
        });
    });

    describe('POST /', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'post', '/');

        it('creates a new webhook subscription with secret', async () => {
            mockPrisma.webhookSubscription.count.mockResolvedValue(0);
            mockPrisma.webhookSubscription.create.mockResolvedValue({
                id: 'wh-new', url: 'https://example.com/hook',
                events: ['work_order.created'], isActive: true,
                createdAt: new Date()});

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['work_order.created'],
                    skipVerification: true},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveProperty('secret');
            expect(res.body.warning).toContain('will not be shown again');
        });

        it('returns 400 when URL is missing', async () => {
            (validatePublicUrl as any).mockResolvedValueOnce('Invalid URL format');

            const req = createMockReq({
                user: createMockUser(),
                body: { events: ['work_order.created'] },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_URL_INVALID',
                message: 'Invalid URL format',
            });
        });

        it('returns 400 when URL is invalid', async () => {
            (validatePublicUrl as any).mockResolvedValueOnce('Invalid URL format');

            const req = createMockReq({
                user: createMockUser(),
                body: { url: 'not-a-url', events: ['work_order.created'] },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_URL_INVALID',
                message: 'Invalid URL format',
            });
        });

        it('returns 400 when events are empty', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { url: 'https://example.com/hook', events: [] },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_EVENTS_REQUIRED',
                message: 'At least one event must be selected',
            });
        });

        it('returns 409 when max 20 subscriptions reached', async () => {
            mockPrisma.webhookSubscription.count.mockResolvedValue(20);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['work_order.created'],
                    skipVerification: true},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_LIMIT_REACHED',
                message: 'Maximum of 20 webhook subscriptions allowed',
            });
        });

        it('returns 400 when no valid events found', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['invalid.event', 'another.invalid'],
                    skipVerification: true},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_EVENTS_INVALID',
                message: 'No valid events found',
                details: { availableEvents: expect.any(Array) },
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.webhookSubscription.count.mockResolvedValue(0);
            mockPrisma.webhookSubscription.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    url: 'https://example.com/hook',
                    events: ['work_order.created'],
                    skipVerification: true},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_CREATE_FAILED',
                message: 'Failed to create webhook',
            });
        });
    });

    describe('PUT /:id', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'put', '/:id');

        it('updates webhook URL and events', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            mockPrisma.webhookSubscription.update.mockResolvedValue({
                id: 'wh-1', url: 'https://new-url.com/hook',
                events: ['work_order.updated'], isActive: true,
                failCount: 0, lastError: null, updatedAt: new Date()});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: {
                    url: 'https://new-url.com/hook',
                    events: ['work_order.updated']},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.url).toBe('https://new-url.com/hook');
        });

        it('resets fail count when re-enabling', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1', isActive: false });
            mockPrisma.webhookSubscription.update.mockResolvedValue({
                id: 'wh-1', isActive: true, failCount: 0, lastError: null,
                url: 'https://example.com', events: [], updatedAt: new Date()});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: { isActive: true },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.webhookSubscription.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        isActive: true,
                        failCount: 0,
                        lastError: null})})
            );
        });

        it('returns 404 when webhook not found', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { url: 'https://x.com' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_NOT_FOUND',
                message: 'Webhook not found',
            });
        });

        it('returns 400 on invalid URL format', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: { url: 'not-valid-url' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_URL_INVALID',
                message: 'Invalid URL format',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            mockPrisma.webhookSubscription.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                body: { isActive: false },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_UPDATE_FAILED',
                message: 'Failed to update webhook',
            });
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
                query: {}});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_NOT_FOUND',
                message: 'Webhook not found',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            mockPrisma.webhookSubscription.delete.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_DELETE_FAILED',
                message: 'Failed to delete webhook',
            });
        });
    });

    describe('POST /:id/test', () => {
        const handler = getRouteHandlerFromUseRouter(webhooksRouter, 'post', '/:id/test');

        it('sends a test webhook successfully', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.statusCode).toBe(200);
            expect(res.body.data.duration).toBe(150);
            expect(sendTestWebhook).toHaveBeenCalledWith('company-1', 'wh-1');
        });

        it('returns 404 when webhook not found for test', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_NOT_FOUND',
                message: 'Webhook not found',
            });
        });

        it('returns 500 on send test error', async () => {
            mockPrisma.webhookSubscription.findFirst.mockResolvedValue({ id: 'wh-1' });
            (sendTestWebhook as any).mockRejectedValueOnce(new Error('Send failed'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wh-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'WEBHOOK_TEST_FAILED',
                message: 'Failed to send test webhook',
            });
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
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', name: 'Engine', system: { facilityId: 'facility-1' },
            });
            const bomEntries = [
                {
                    id: 'bom-1', partId: 'p-1', inventoryItemId: 'inv-1', quantity: '2',
                    inventoryItem: { id: 'inv-1', name: 'Filter', partNumber: 'FLT-001', unit: 'pcs', currentStock: '10', minimumStock: '5' }},
            ];
            mockPrisma.billOfMaterial.findMany.mockResolvedValue(bomEntries);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                query: {}});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'PART_NOT_FOUND', message: 'Part not found' });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'BOM_LIST_FAILED',
                message: 'Failed to fetch BOM',
            });
        });
    });

    describe('POST /:partId/bom', () => {
        const handler = getRouteHandler(bomRouter, 'post', '/:partId/bom');

        it('returns the standard error contract when validation fails', async () => {
            const details = [{ type: 'field', path: 'quantity', msg: 'Invalid value' }];
            vi.mocked(validationResult).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => details,
            } as any);
            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                error: { code: 'VALIDATION_ERROR', message: 'Validation failed' },
                details,
            });
        });

        it('creates a BOM entry successfully', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', name: 'Engine', system: { facilityId: 'facility-1' },
            });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: 'inv-1', name: 'Filter' });
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue(null); // no duplicate
            mockPrisma.billOfMaterial.create.mockResolvedValue({
                id: 'bom-new', partId: 'p-1', inventoryItemId: 'inv-1', quantity: '3',
                inventoryItem: { id: 'inv-1', name: 'Filter', partNumber: 'FLT-001', unit: 'pcs', currentStock: '10', minimumStock: '5' }});

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'inv-1', quantity: '3' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.quantity).toBe('3');
        });

        it('returns 404 when part not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'nonexistent' },
                body: { inventoryItemId: 'inv-1', quantity: '1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'PART_NOT_FOUND', message: 'Part not found' });
        });

        it('returns 404 when inventory item not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', system: { facilityId: 'facility-1' },
            });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'nonexistent', quantity: '1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'INVENTORY_ITEM_NOT_FOUND',
                message: 'Inventory item not found',
            });
        });

        it('returns 409 when BOM entry already exists for the item', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', system: { facilityId: 'facility-1' },
            });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: 'inv-1' });
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue({ id: 'bom-existing' });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'inv-1', quantity: '1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'BOM_ENTRY_EXISTS',
                message: 'This inventory item is already in the BOM for this part',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', system: { facilityId: 'facility-1' },
            });
            mockPrisma.inventoryItem.findFirst.mockResolvedValue({ id: 'inv-1' });
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue(null);
            mockPrisma.billOfMaterial.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { inventoryItemId: 'inv-1', quantity: '1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'BOM_CREATE_FAILED',
                message: 'Failed to create BOM entry',
            });
        });
    });

    describe('PUT /:partId/bom/:bomId', () => {
        const handler = getRouteHandler(bomRouter, 'put', '/:partId/bom/:bomId');

        it('returns the standard error contract when validation fails', async () => {
            const details = [{ type: 'field', path: 'quantity', msg: 'Invalid value' }];
            vi.mocked(validationResult).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => details,
            } as any);
            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                body: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                error: { code: 'VALIDATION_ERROR', message: 'Validation failed' },
                details,
            });
        });

        it('updates a BOM entry quantity', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', system: { facilityId: 'facility-1' },
            });
            mockPrisma.billOfMaterial.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue({
                id: 'bom-1', quantity: '5', notes: 'Updated',
                inventoryItem: { id: 'inv-1', name: 'Filter', partNumber: 'FLT-001', unit: 'pcs', currentStock: '10', minimumStock: '5' }});

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                body: { quantity: '5', notes: 'Updated' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.quantity).toBe('5');
        });

        it('returns 404 when BOM entry not found', async () => {
            mockPrisma.billOfMaterial.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'nonexistent' },
                body: { quantity: '2' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'BOM_ENTRY_NOT_FOUND',
                message: 'BOM entry not found',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', system: { facilityId: 'facility-1' },
            });
            mockPrisma.billOfMaterial.updateMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                body: { quantity: '2' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'BOM_UPDATE_FAILED',
                message: 'Failed to update BOM entry',
            });
        });
    });

    describe('DELETE /:partId/bom/:bomId', () => {
        const handler = getRouteHandler(bomRouter, 'delete', '/:partId/bom/:bomId');

        it('deletes a BOM entry', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', system: { facilityId: 'facility-1' },
            });
            mockPrisma.billOfMaterial.deleteMany.mockResolvedValue({ count: 1 });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                query: {}});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'BOM_ENTRY_NOT_FOUND',
                message: 'BOM entry not found',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', system: { facilityId: 'facility-1' },
            });
            mockPrisma.billOfMaterial.deleteMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1', bomId: 'bom-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'BOM_DELETE_FAILED',
                message: 'Failed to delete BOM entry',
            });
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// RUNNING HOURS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Running Hours Routes', () => {
    describe('POST /:partId/running-hours role floor', () => {
        it('refuses readings from roles below TECHNICIAN', () => {
            type Gate = (req: unknown, res: unknown, next: () => void) => void;
            type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Gate }> } };
            const layer = (runningHoursRouter as unknown as { stack: Layer[] }).stack
                .find((entry) => entry.route?.path === '/:partId/running-hours' && entry.route.methods.post);
            const roleGate = layer!.route!.stack[1].handle;
            const run = (role: string) => {
                const res = { status: vi.fn(), json: vi.fn() };
                res.status.mockReturnValue(res);
                res.json.mockReturnValue(res);
                const next = vi.fn();
                roleGate({ user: { role } }, res, next);
                return { res, next };
            };
            expect(run('VIEWER').res.status).toHaveBeenCalledWith(403);
            expect(run('REQUESTER').next).not.toHaveBeenCalled();
            expect(run('TECHNICIAN').next).toHaveBeenCalledOnce();
        });
    });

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
                query: { page: '1', limit: '50' }});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'PART_NOT_FOUND', message: 'Part not found' });
        });

        it('does not return a part outside the actor active facility scope', async () => {
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([]);
            mockPrisma.part.findFirst.mockImplementation(({ where }: any) =>
                Promise.resolve(where?.system ? null : { id: 'p-foreign' }));

            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any }),
                params: { partId: 'p-foreign' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'PART_NOT_FOUND', message: 'Part not found' });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'RUNNING_HOURS_HISTORY_FAILED',
                message: 'Failed to fetch running hours logs',
            });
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
                system: { name: 'Main Engine', facility: { id: 'f-1', name: 'Ship A' } }});
            const logResult = {
                id: 'rh-new', reading: 1100, partId: 'p-1',
                recordedBy: { id: 'u-1', name: 'John' }};
            mockPrisma.runningHoursLog.create.mockResolvedValue(logResult);
            mockPrisma.part.updateMany.mockResolvedValue({ count: 1 });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 1100, notes: 'Monthly reading' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.reading).toBe(1100);
        });

        it('authorizes by active facility rather than PartAssignment', async () => {
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'f-1' }]);
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', name: 'Engine',
                runningHoursEnabled: true,
                currentRunningHours: 1000,
                nextMaintenanceHours: null,
                warningHoursBefore: 50,
                assignments: [],
                system: { name: 'Main Engine', facility: { id: 'f-1', name: 'Ship A' } },
            });
            mockPrisma.runningHoursLog.create.mockResolvedValue({ id: 'rh-new', reading: 1100 });
            mockPrisma.part.updateMany.mockResolvedValue({ count: 1 });

            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any }),
                params: { partId: 'p-1' },
                body: { reading: 1100 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.part.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    system: expect.objectContaining({ facilityId: { in: ['f-1'] } }),
                }),
            }));
        });

        it('returns 404 when part not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'nonexistent' },
                body: { reading: 500 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'PART_NOT_FOUND', message: 'Part not found' });
        });

        it('returns 400 when running hours not enabled', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', runningHoursEnabled: false,
                currentRunningHours: 0, assignments: [],
                system: { name: 'Main', facility: { id: 'f-1', name: 'Ship' } }});

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 500 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'RUNNING_HOURS_DISABLED',
                message: 'Running hours tracking is not enabled for this part',
            });
        });

        it('returns 400 when reading is less than current hours', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', name: 'Engine',
                runningHoursEnabled: true,
                currentRunningHours: 1000,
                assignments: [],
                system: { name: 'Main', facility: { id: 'f-1', name: 'Ship' } }});

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 500 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'RUNNING_HOURS_READING_INVALID',
                message: 'Reading (500) cannot be less than current running hours (1000)',
            });
        });

        it('returns a conflict when the counter advances between the snapshot and compare-and-set', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', name: 'Engine',
                runningHoursEnabled: true,
                currentRunningHours: 1000,
                nextMaintenanceHours: null,
                warningHoursBefore: 50,
                assignments: [],
                system: { name: 'Main Engine', facility: { id: 'f-1', name: 'Ship A' } },
            });
            mockPrisma.part.updateMany.mockResolvedValue({ count: 0 });

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 1100 },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'RUNNING_HOURS_CONFLICT',
                message: 'The running-hours counter changed; refresh the part and retry',
            });
            expect(mockPrisma.part.updateMany).toHaveBeenCalledWith({
                where: { id: 'p-1', currentRunningHours: { lte: 1100 } },
                data: { currentRunningHours: 1100 },
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.part.findFirst.mockResolvedValue({
                id: 'p-1', runningHoursEnabled: true,
                currentRunningHours: 0, nextMaintenanceHours: null,
                warningHoursBefore: 50, assignments: [],
                system: { name: 'Main', facility: { id: 'f-1', name: 'Ship' } }});
            mockPrisma.$transaction.mockRejectedValue(new Error('TX error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { partId: 'p-1' },
                body: { reading: 100 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'RUNNING_HOURS_WRITE_FAILED',
                message: 'Failed to record running hours',
            });
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SCAN (QR CODE) ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Scan Routes', () => {
    describe('GET /:entityType/:entityId', () => {
        const handler = getRouteHandler(scanRouter, 'get', '/:entityType/:entityId');

        it.each([
            ['facility', '11111111-1111-1111-1111-111111111111'],
            ['system', '22222222-2222-2222-2222-222222222222'],
            ['part', '33333333-3333-3333-3333-333333333333'],
        ])('redirects %s scans to the SPA scan resolver', async (entityType, entityId) => {
            const req = createMockReq({ params: { entityType, entityId }, query: {} });
            const res = createMockRes();
            const redirect = vi.fn();
            Object.assign(res, { redirect });

            await handler(req, res);

            expect((res as any).redirect).toHaveBeenCalledWith(
                302,
                expect.stringMatching(new RegExp(`/scan/${entityType}/${entityId}$`))
            );
            expect(redirect.mock.calls[0][1]).not.toContain('/facilities/');
        });

        it('returns 400 for invalid entity type', async () => {
            const req = createMockReq({
                params: { entityType: 'invalid', entityId: 'abc' },
                query: {}});
            const res = createMockRes();
            const send = vi.fn().mockReturnValue(res);
            Object.assign(res, { send });
            (res as any).redirect = vi.fn();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({ success: false, error: { code: 'INVALID_QR_CODE', message: 'Invalid QR code' } });
            expect(send).not.toHaveBeenCalled();
        });
    });
});
