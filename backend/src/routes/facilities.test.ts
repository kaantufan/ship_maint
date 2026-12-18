import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockReq, createMockRes, createMockNext, createMockUser, createMockPersonnel } from '../__tests__/helpers';
import { createMockPrisma, MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { buildFacility, buildPart, buildSystem, buildMaintenanceRecord } from '../__tests__/helpers/factories';

// ─── Module mocks (must be before imports of modules under test) ────────────

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }}));

vi.mock('../middleware/auth', () => ({
    invalidateUserCache: vi.fn(),
    authenticate: vi.fn(),
    authenticateAdmin: vi.fn(),
    authorize: vi.fn(),
    checkPartAccess: vi.fn(),
    hasPermission: vi.fn(),
}));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSockets: vi.fn() }));

vi.mock('../config/cache', () => {
    const store = new Map<string, any>();
    return {
        default: {
            get: vi.fn((key: string) => store.get(key)),
            set: vi.fn((key: string, data: any, _ttl: number) => store.set(key, data)),
            clear: vi.fn(() => store.clear()),
            invalidate: vi.fn((key: string) => store.delete(key))},
        cacheKey: vi.fn((...parts: string[]) => parts.join(':')),
        cache: {
            get: vi.fn((key: string) => store.get(key)),
            set: vi.fn((key: string, data: any, _ttl: number) => store.set(key, data)),
            clear: vi.fn(() => store.clear()),
            invalidate: vi.fn((key: string) => store.delete(key))}};
});

vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    // V7.2 Phase 2.5b: supplier routes now require ADMIN role explicitly
    requireRole: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkFacilityLimit: vi.fn((_req: any, _res: any, next: any) => next()),
    // V7.2 hotfix: cover the rest of middleware/index.ts exports so transitive
    // route imports (dashboard, etc.) don't fail at module-load time
    checkPartAccess: vi.fn((_req: any, _res: any, next: any) => next()),
    checkFeature: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkUserLimit: vi.fn((_req: any, _res: any, next: any) => next()),
    checkFacilityFeature: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    facilityResolver: vi.fn((_req: any, _res: any, next: any) => next()),
    hasPermission: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    canManagePersonnelMiddleware: vi.fn((_req: any, _res: any, next: any) => next()),
    authenticateAdmin: vi.fn((_req: any, _res: any, next: any) => next()),
    sanitizeInput: vi.fn((_req: any, _res: any, next: any) => next()),
    enforceJsonContentType: vi.fn((_req: any, _res: any, next: any) => next()),
    validatePayloadStructure: vi.fn((_req: any, _res: any, next: any) => next()),
    auditMiddleware: vi.fn((_req: any, _res: any, next: any) => next()),
    logActivity: vi.fn((_req: any, _res: any, next: any) => next()),
    errorHandler: vi.fn(),
    notFoundHandler: vi.fn(),
    errorTracker: vi.fn(),
    trackError: vi.fn(),
    resolveTenant: vi.fn((_req: any, _res: any, next: any) => next()),
    validateFacilityCreate: [] as any[],
    validateFacilityUpdate: [] as any[],
    validateSupplierCreate: [] as any[],
    validateSupplierUpdate: [] as any[]}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({
        isEmpty: () => true,
        array: () => []})),
    body: vi.fn(() => ({
        trim: vi.fn().mockReturnThis(),
        notEmpty: vi.fn().mockReturnThis(),
        isLength: vi.fn().mockReturnThis(),
        isUUID: vi.fn().mockReturnThis(),
        isEmail: vi.fn().mockReturnThis(),
        isBoolean: vi.fn().mockReturnThis(),
        optional: vi.fn().mockReturnThis(),
        withMessage: vi.fn().mockReturnThis()})),
    param: vi.fn(() => ({
        isUUID: vi.fn().mockReturnThis(),
        withMessage: vi.fn().mockReturnThis()})),
    query: vi.fn(() => ({
        optional: vi.fn().mockReturnThis(),
        isInt: vi.fn().mockReturnThis(),
        withMessage: vi.fn().mockReturnThis(),
        toInt: vi.fn().mockReturnThis()}))}));

vi.mock('@prisma/client', async () => {
    const actual = await vi.importActual<typeof import('@prisma/client')>('@prisma/client');
    return {
    PrismaClient: actual.PrismaClient,
    CertificateStatus: actual.CertificateStatus,
    Prisma: {
        Decimal: actual.Prisma.Decimal,
        sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values })),
    },
    UserRole: {
        SUPER_ADMIN: 'SUPER_ADMIN',
        ADMIN: 'ADMIN',
        MANAGER: 'MANAGER',
        TECHNICIAN: 'TECHNICIAN',
        VIEWER: 'VIEWER',
        REQUESTER: 'REQUESTER'},
    Sector: {
        DEFAULT: 'DEFAULT',
        MARITIME: 'MARITIME',
        AVIATION: 'AVIATION',
        MANUFACTURING: 'MANUFACTURING',
        FACILITY_MANAGEMENT: 'FACILITY_MANAGEMENT',
        TRANSPORTATION: 'TRANSPORTATION',
        ENERGY: 'ENERGY',
        TELECOMMUNICATIONS: 'TELECOMMUNICATIONS',
        AGRICULTURE: 'AGRICULTURE',
        CONSTRUCTION: 'CONSTRUCTION',
        WATER_WASTEWATER: 'WATER_WASTEWATER'},
    NotificationType: {
        MAINTENANCE_DUE: 'MAINTENANCE_DUE',
        MAINTENANCE_OVERDUE: 'MAINTENANCE_OVERDUE',
        MAINTENANCE_APPROVED: 'MAINTENANCE_APPROVED',
        MAINTENANCE_REJECTED: 'MAINTENANCE_REJECTED',
        RUNNING_HOURS_DUE: 'RUNNING_HOURS_DUE',
        RUNNING_HOURS_OVERDUE: 'RUNNING_HOURS_OVERDUE',
        CERTIFICATE_EXPIRING: 'CERTIFICATE_EXPIRING',
        CERTIFICATE_EXPIRED: 'CERTIFICATE_EXPIRED',
        SURVEY_DUE: 'SURVEY_DUE',
        SURVEY_OVERDUE: 'SURVEY_OVERDUE'}};
});

// ─── Now import modules under test ──────────────────────────────────────────

import { getTenantPrisma } from '../config/tenantPrisma';
import { validationResult } from 'express-validator';
import cache, { cacheKey } from '../config/cache';
import logger from '../config/logger';

import facilitiesRouter from './facilities';
import dashboardRouter from './dashboard';
import suppliersRouter from './suppliers';
import notificationsRouter from './notifications';
import { CAPABILITY_KEYS } from '../services/capabilityService';

// ─── Utility to extract the final route handler from Express Router stack ───

function getRouteHandler(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            // The actual handler is the last middleware in the stack
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

function getRouteStack(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry: any) => entry.handle);
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

function activeSystemScope(facilityIds: string[]) {
    return {
        deletedAt: null,
        facilityId: { in: facilityIds },
        facility: { deletedAt: null, isActive: true },
    };
}

function activePartScope(facilityIds: string[]) {
    return { deletedAt: null, system: activeSystemScope(facilityIds) };
}

// ─── Shared setup ───────────────────────────────────────────────────────────

let mockPrisma: MockPrismaClient;

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = createMockPrisma();
    mockPrisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        companyId: 'company-1',
        email: 'admin@example.com',
        passwordHash: 'hashed-password',
        role: 'ADMIN',
        invitedById: null,
        rankId: null,
        rank: null,
        status: 'APPROVED',
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-14T00:00:00.123Z'),
        company: {
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
        },
    });
    mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
    // Free is the plan with a site limit, so the stored maxFacilities override applies.
    mockPrisma.company.findUnique.mockResolvedValue({
        plan: 'free',
        maxUsers: 30,
        maxFacilities: 10,
    } as any);
    mockPrisma.facility.count.mockResolvedValue(0);
    (getTenantPrisma as any).mockReturnValue(mockPrisma);
    // Reset the in-memory cache mock store
    (cache.clear as any)();
});

// ═══════════════════════════════════════════════════════════════════════════
// FACILITIES ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Facilities Routes', () => {
    describe('GET /:id/features', () => {
        const handler = getRouteHandler(facilitiesRouter, 'get', '/:id/features');

        it('returns actor-specific capabilities with the authorization epoch', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue({
                id: 'fac-1',
                sector: 'MARITIME',
                name: 'Vessel A',
                slaEnabled: true,
            });

            const req = createMockReq({
                user: { ...createMockUser(), role: 'ADMIN', authzVersion: 'epoch-a' },
                params: { id: 'fac-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.authzEpoch).toBe('epoch-a');
            expect(res.body.data.capabilities[CAPABILITY_KEYS.SLA_READ]).toBe(true);
            expect(res.body.data.capabilities[CAPABILITY_KEYS.CERTIFICATES_READ]).toBe(true);
            expect(res.body.data.capabilities[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(true);
        });

        it('does not expose another assigned facility to a personnel actor', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue({
                id: 'fac-2',
                sector: 'DEFAULT',
                name: 'Facility B',
                slaEnabled: true,
            });
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'fac-1' }]);

            const req = createMockReq({
                user: { ...createMockPersonnel(), authzVersion: 'epoch-b' },
                params: { id: 'fac-2' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            // Same answer as a missing facility, so the id's existence does not leak.
            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
            expect(mockPrisma.facility.findFirst).not.toHaveBeenCalled();
        });

        it('returns features of an assigned facility to a personnel actor', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue({ id: 'fac-1', sector: 'DEFAULT', name: 'Facility A', isActive: true, slaEnabled: false });
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'fac-1' }]);

            const res = createMockRes();
            await handler(createMockReq({ user: createMockPersonnel(), params: { id: 'fac-1' }, query: {} }), res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.facilityId).toBe('fac-1');
        });

        it('returns the canonical error envelope when the facility does not exist', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: { ...createMockUser(), role: 'ADMIN', authzVersion: 'epoch-missing' },
                params: { id: 'missing-facility' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
        });

        it('fails closed for inactive facilities before assignment/capability discovery', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: { ...createMockUser(), role: 'ADMIN', authzVersion: 'epoch-inactive' },
                params: { id: 'inactive-facility' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
            expect(mockPrisma.facilityAssignment.findFirst).not.toHaveBeenCalled();
            expect(mockPrisma.facility.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ isActive: true, deletedAt: null }),
            }));
        });

        it('returns the canonical error envelope when capability lookup fails', async () => {
            mockPrisma.facility.findFirst.mockRejectedValue(new Error('database unavailable'));

            const req = createMockReq({
                user: { ...createMockUser(), role: 'ADMIN', authzVersion: 'epoch-error' },
                params: { id: 'facility-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'FACILITY_FEATURES_FETCH_FAILED',
                    message: 'Failed to fetch facility features',
                },
            });
        });
    });

    describe('PATCH /:id/modules/sla', () => {
        const stack = getRouteStack(facilitiesRouter, 'patch', '/:id/modules/sla');
        const configureGuard = stack[1];
        const handler = stack[2];

        it('denies SUPER_ADMIN because SLA configuration is an exact ADMIN capability', async () => {
            const req = createMockReq({
                user: { ...createMockUser(), role: 'SUPER_ADMIN' },
                params: { id: 'fac-1' },
                body: { enabled: true },
            });
            const res = createMockRes();
            const { next } = createMockNext();

            configureGuard(req, res, next);

            expect(res.statusCode).toBe(403);
            expect(res.body).toEqual({
                error: {
                    code: 'INSUFFICIENT_CAPABILITY',
                    message: 'SLA configuration capability is not available for this user',
                },
            });
            expect(next).not.toHaveBeenCalled();
            expect(mockPrisma.facility.findFirst).not.toHaveBeenCalled();
        });

        it('allows only ADMIN and scopes the mutation to the active tenant facility', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue({ id: 'fac-1' });
            mockPrisma.facility.updateMany.mockResolvedValue({ count: 1 });
            const req = createMockReq({
                user: { ...createMockUser(), role: 'ADMIN', companyId: 'company-1' },
                params: { id: 'fac-1' },
                body: { enabled: true },
            });
            const res = createMockRes();
            const { next } = createMockNext();

            configureGuard(req, res, next);
            expect(next).toHaveBeenCalledOnce();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual({
                success: true,
                data: { id: 'fac-1', slaEnabled: true },
            });
            expect(mockPrisma.facility.findFirst).toHaveBeenCalledWith({
                where: {
                    id: 'fac-1',
                    companyId: 'company-1',
                    deletedAt: null,
                    isActive: true,
                },
                select: { id: true },
            });
            expect(mockPrisma.facility.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'fac-1',
                    companyId: 'company-1',
                    deletedAt: null,
                    isActive: true,
                },
                data: { slaEnabled: true },
            });
        });

        it('does not toggle an inactive facility even for ADMIN', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);
            const req = createMockReq({
                user: { ...createMockUser(), role: 'ADMIN' },
                params: { id: 'inactive-facility' },
                body: { enabled: true },
            });
            const res = createMockRes();
            const { next } = createMockNext();

            configureGuard(req, res, next);
            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
            expect(mockPrisma.facility.updateMany).not.toHaveBeenCalled();
        });
    });

    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(facilitiesRouter, 'get', '/');

        it('returns all facilities for admin users', async () => {
            const facilities = [
                buildFacility({ name: 'Ship A' }),
                buildFacility({ name: 'Ship B' }),
            ];
            mockPrisma.facility.findMany.mockResolvedValue(facilities);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(mockPrisma.facility.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { deletedAt: null, isActive: true },
                    orderBy: { name: 'asc' }})
            );
        });

        it('excludes soft-deleted systems and work orders from the nested list and the counts', async () => {
            mockPrisma.facility.findMany.mockResolvedValue([buildFacility()]);

            await handler(createMockReq({ user: createMockUser(), params: {}, query: {} }), createMockRes());

            const { include } = mockPrisma.facility.findMany.mock.calls[0][0];
            expect(include.systems.where).toEqual({ deletedAt: null });
            expect(include._count.select.systems).toEqual({ where: { deletedAt: null } });
            expect(include._count.select.workOrders).toEqual({ where: { deletedAt: null } });
        });

        it('selects the live part count per system so the client can total parts', async () => {
            mockPrisma.facility.findMany.mockResolvedValue([buildFacility()]);

            await handler(createMockReq({ user: createMockUser(), params: {}, query: {} }), createMockRes());

            expect(mockPrisma.facility.findMany.mock.calls[0][0].include.systems).toEqual({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    _count: { select: { parts: { where: { deletedAt: null } } } },
                },
            });
        });

        it('filters facilities by assignment for personnel users', async () => {
            const personnel = createMockPersonnel();
            mockPrisma.facility.findMany.mockResolvedValue([buildFacility()]);

            const req = createMockReq({ user: personnel, params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.facility.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        deletedAt: null,
                        isActive: true,
                        assignments: { some: { userId: personnel.id } }}})
            );
        });

        it('returns 500 when database throws', async () => {
            mockPrisma.facility.findMany.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe('Failed to fetch facilities');
        });
    });

    // ── GET /:id ────────────────────────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(facilitiesRouter, 'get', '/:id');

        it('returns facility detail with the authoritative part version required by update CAS', async () => {
            const facility = buildFacility({
                id: 'fac-1',
                systems: [{
                    id: 'system-1',
                    parts: [{
                        id: 'part-1',
                        name: 'Cooling pump',
                        version: 7,
                    }],
                }],
            });
            mockPrisma.facility.findFirst.mockResolvedValue(facility);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('fac-1');
            expect(res.body.data.systems[0].parts[0]).toMatchObject({
                id: 'part-1',
                version: 7,
            });
            expect(mockPrisma.facility.findFirst).toHaveBeenCalledWith({
                where: {
                    id: 'fac-1',
                    companyId: 'company-1',
                    deletedAt: null,
                },
                include: {
                    facilityType: true,
                    systems: {
                        where: {
                            companyId: 'company-1',
                            facilityId: 'fac-1',
                            deletedAt: null,
                        },
                        orderBy: [{ name: 'asc' }, { id: 'asc' }],
                        include: {
                            parts: {
                                where: {
                                    companyId: 'company-1',
                                    deletedAt: null,
                                },
                                select: {
                                    id: true,
                                    name: true,
                                    version: true,
                                    criticality: true,
                                    nextMaintenanceDate: true,
                                    warningDaysBefore: true,
                                    maintenanceIntervalDays: true,
                                    partNumber: true,
                                    companyId: true,
                                    systemId: true,
                                    description: true,
                                    lastMaintenanceDate: true,
                                    runningHoursEnabled: true,
                                    currentRunningHours: true,
                                    maintenanceIntervalHours: true,
                                    warningHoursBefore: true,
                                    lastMaintenanceHours: true,
                                    nextMaintenanceHours: true,
                                    substitutePartNumber: true,
                                    substitutePartNote: true,
                                    maintenanceRecords: {
                                        where: { companyId: 'company-1', status: 'APPROVED' },
                                        select: { id: true },
                                        take: 1,
                                    },
                                },
                            },
                        },
                    },
                },
            });
        });

        it('returns 404 when facility not found', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
        });

        it('answers personnel outside the facility exactly like a missing facility and reads nothing', async () => {
            const facility = buildFacility({ id: 'fac-1' });
            mockPrisma.facility.findFirst.mockResolvedValue(facility);
            // Assigned elsewhere only (inactive/deleted facilities are already excluded by this lookup).
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'fac-2' }]);

            const req = createMockReq({
                user: createMockPersonnel(),
                params: { id: 'fac-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' },
            });
            expect(mockPrisma.facility.findFirst).not.toHaveBeenCalled();
            expect(mockPrisma.facilityAssignment.findMany).toHaveBeenCalledWith({
                where: { userId: 'user-2', facility: { deletedAt: null, isActive: true } },
                select: { facilityId: true },
            });
        });

        it('returns facility when personnel IS assigned', async () => {
            const facility = buildFacility({ id: 'fac-1' });
            mockPrisma.facility.findFirst.mockResolvedValue(facility);
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'fac-1' }]);

            const req = createMockReq({
                user: createMockPersonnel(),
                params: { id: 'fac-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('fac-1');
        });

        it('returns 500 on internal error', async () => {
            mockPrisma.facility.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'FACILITY_DETAIL_FETCH_FAILED',
                    message: 'Failed to fetch facility',
                },
            });
            expect(logger.error).toHaveBeenCalledWith(
                'Failed to fetch facility detail',
                expect.objectContaining({
                    facilityId: 'fac-1',
                    companyId: 'company-1',
                    error: expect.any(Error),
                }),
            );
        });
    });

    // ── POST / ──────────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(facilitiesRouter, 'post', '/');

        it('creates a facility successfully', async () => {
            const newFacility = buildFacility({ name: 'New Vessel' });
            mockPrisma.facility.create.mockResolvedValue(newFacility);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'New Vessel', identifier: 'NV-001', flag: 'TR' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(mockPrisma.facility.create).toHaveBeenCalled();
        });

        it('re-checks the facility quota under the company lock before creating', async () => {
            mockPrisma.facility.count.mockResolvedValue(10);
            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Over Quota' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toEqual({
                code: 'FACILITY_LIMIT_REACHED',
                message: 'Facility limit reached (10). Please upgrade your plan.',
            });
            expect(mockPrisma.facility.count).toHaveBeenCalledWith({
                where: {
                    companyId: 'company-1',
                    isActive: true,
                    deletedAt: null,
                },
            });
            expect(mockPrisma.facility.create).not.toHaveBeenCalled();
            expect(mockPrisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
                mockPrisma.facility.count.mock.invocationCallOrder[0],
            );
        });

        it('does not cap sites on a paid plan, whatever maxFacilities is stored', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'basic', maxUsers: 8, maxFacilities: 10 } as any);
            mockPrisma.facility.count.mockResolvedValue(10);
            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Eleventh Site' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.facility.create).toHaveBeenCalled();
        });

        it('fails closed when the locked creator is concurrently demoted', async () => {
            mockPrisma.user.findFirst.mockResolvedValue({
                id: 'user-1',
                companyId: 'company-1',
                email: 'manager@example.com',
                passwordHash: 'hashed-password',
                role: 'MANAGER',
                invitedById: null,
                rankId: null,
                rank: null,
                status: 'APPROVED',
                isActive: true,
                emailVerified: true,
                deletedAt: null,
                mobileDeletionRequestedAt: null,
                createdAt: new Date('2026-07-01T00:00:00.000Z'),
                updatedAt: new Date('2026-07-14T00:00:00.123Z'),
                company: {
                    isActive: true,
                    status: 'active',
                    subscriptionEndDate: null,
                    trialEndsAt: null,
                },
            });
            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Must Not Exist' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('FACILITY_ACTOR_STATE_CHANGED');
            expect(mockPrisma.facility.create).not.toHaveBeenCalled();
            expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
        });

        it('returns 400 when validation fails', async () => {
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
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 400 on duplicate identifier (P2002)', async () => {
            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.facility.create.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Dup Ship', identifier: 'EXISTING' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'FACILITY_IDENTIFIER_EXISTS', message: 'Identifier already exists' });
        });

        it('returns 500 on general creation error', async () => {
            mockPrisma.facility.create.mockRejectedValue(new Error('random fail'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Vessel' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create facility');
        });

        describe('facilityTypeId ownership (TEN-01)', () => {
            const postFacility = (body: Record<string, unknown>) => {
                const req = createMockReq({ user: createMockUser(), body, params: {}, query: {} });
                const res = createMockRes();
                return handler(req, res).then(() => res);
            };

            it('rejects a facility type the tenant client cannot see with 400 and creates nothing', async () => {
                mockPrisma.facilityType.findFirst.mockResolvedValue(null); // another tenant's row is invisible

                const res = await postFacility({ name: 'Plant', facilityTypeId: 'type-of-other-tenant' });

                expect(res.statusCode).toBe(400);
                expect(res.body).toEqual({
                    error: { code: 'INVALID_FACILITY_TYPE', message: 'Facility type not found' },
                });
                expect(mockPrisma.facilityType.findFirst).toHaveBeenCalledWith({
                    where: { id: 'type-of-other-tenant' },
                    select: { id: true },
                });
                expect(mockPrisma.facility.create).not.toHaveBeenCalled();
            });

            it('rejects a non-string facilityTypeId without querying the database', async () => {
                const res = await postFacility({ name: 'Plant', facilityTypeId: ['type-own'] });

                expect(res.statusCode).toBe(400);
                expect(res.body.error.code).toBe('INVALID_FACILITY_TYPE');
                expect(mockPrisma.facilityType.findFirst).not.toHaveBeenCalled();
                expect(mockPrisma.facility.create).not.toHaveBeenCalled();
            });

            it('accepts a facility type owned by the tenant and stores it', async () => {
                mockPrisma.facilityType.findFirst.mockResolvedValue({ id: 'type-own' });
                mockPrisma.facility.create.mockResolvedValue(buildFacility({ name: 'Plant' }));

                const res = await postFacility({ name: 'Plant', facilityTypeId: 'type-own' });

                expect(res.statusCode).toBe(201);
                expect(mockPrisma.facility.create).toHaveBeenCalledWith(
                    expect.objectContaining({
                        data: expect.objectContaining({ facilityTypeId: 'type-own', companyId: 'company-1' }),
                    }),
                );
            });

            it('does not look up a facility type when none is sent', async () => {
                mockPrisma.facility.create.mockResolvedValue(buildFacility({ name: 'Plant' }));

                const res = await postFacility({ name: 'Plant' });

                expect(res.statusCode).toBe(201);
                expect(mockPrisma.facilityType.findFirst).not.toHaveBeenCalled();
            });
        });
    });

    // ── PUT /:id ────────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(facilitiesRouter, 'put', '/:id');
        const upserts = () => {
            const seeded = mockPrisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
            for (const model of ['facilityType', 'maintenanceType', 'rank']) seeded[model].upsert = vi.fn().mockResolvedValue({});
            return seeded;
        };

        it('updates a facility successfully', async () => {
            const existing = buildFacility({ id: 'fac-1' });
            mockPrisma.facility.findFirst.mockResolvedValue(existing);
            const updated = { ...existing, name: 'Updated Name' };
            mockPrisma.facility.update.mockResolvedValue(updated);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { name: 'Updated Name' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Name');
        });

        it('stores a new sector and seeds that sector\'s company defaults without deleting anything', async () => {
            const seeded = upserts();
            const existing = buildFacility({ id: 'fac-1', sector: 'DEFAULT' });
            mockPrisma.facility.findFirst.mockResolvedValue(existing);
            mockPrisma.facility.update.mockResolvedValue({ ...existing, sector: 'MARITIME' });
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { name: existing.name, sector: 'MARITIME' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.facility.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ sector: 'MARITIME' }),
            }));
            expect(seeded.maintenanceType.upsert).toHaveBeenCalled();
            expect(seeded.facilityType.upsert).toHaveBeenCalledWith(expect.objectContaining({
                where: { name_companyId: expect.objectContaining({ companyId: 'company-1' }) },
                update: {},
            }));
            expect(mockPrisma.facilityType.deleteMany).not.toHaveBeenCalled();
            expect(mockPrisma.maintenanceType.deleteMany).not.toHaveBeenCalled();
        });

        it('does not reseed when the sector is unchanged', async () => {
            const seeded = upserts();
            const existing = buildFacility({ id: 'fac-1', sector: 'MARITIME' });
            mockPrisma.facility.findFirst.mockResolvedValue(existing);
            mockPrisma.facility.update.mockResolvedValue(existing);
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { name: existing.name, sector: 'MARITIME' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(seeded.maintenanceType.upsert).not.toHaveBeenCalled();
        });

        it('keeps the sector update when seeding the new defaults fails', async () => {
            const existing = buildFacility({ id: 'fac-1', sector: 'DEFAULT' });
            mockPrisma.facility.findFirst.mockResolvedValue(existing);
            mockPrisma.facility.update.mockResolvedValue({ ...existing, sector: 'ENERGY' });
            vi.mocked(getTenantPrisma)
                .mockReturnValueOnce(mockPrisma as unknown as ReturnType<typeof getTenantPrisma>)
                .mockImplementationOnce(() => { throw new Error('seed db down'); });
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { sector: 'ENERGY' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.sector).toBe('ENERGY');
            expect(logger.warn).toHaveBeenCalledWith(
                'Facility defaults seeding failed after sector change (non-critical)',
                expect.objectContaining({ facilityId: 'fac-1' }),
            );
        });

        it('rejects reactivating an inactive facility when the active quota is full', async () => {
            const existing = buildFacility({ id: 'fac-1', isActive: false });
            mockPrisma.facility.findFirst.mockResolvedValue(existing);
            mockPrisma.facility.count.mockResolvedValue(10);
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { isActive: true },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toEqual({
                code: 'FACILITY_LIMIT_REACHED',
                message: 'Facility limit reached (10). Please upgrade your plan.',
            });
            expect(mockPrisma.facility.update).not.toHaveBeenCalled();
        });

        it('does not consume another slot for an already-active facility update', async () => {
            const existing = buildFacility({ id: 'fac-1', isActive: true });
            mockPrisma.facility.findFirst.mockResolvedValue(existing);
            mockPrisma.facility.count.mockResolvedValue(10);
            mockPrisma.facility.update.mockResolvedValue(existing);
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { name: 'Still Active', isActive: true },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.facility.update).toHaveBeenCalledOnce();
        });

        it('returns 404 when facility to update is not found', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'FACILITY_NOT_FOUND', message: 'Facility not found' });
        });

        it('returns 400 when validation fails on update', async () => {
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'name too long' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { name: 'x'.repeat(300) },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 400 on duplicate identifier during update (P2002)', async () => {
            const existing = buildFacility({ id: 'fac-1' });
            mockPrisma.facility.findFirst.mockResolvedValue(existing);

            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.facility.update.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                body: { identifier: 'TAKEN' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'FACILITY_IDENTIFIER_EXISTS', message: 'Identifier already exists' });
        });

        describe('facilityTypeId ownership (TEN-01)', () => {
            const putFacility = (body: Record<string, unknown>) => {
                const req = createMockReq({
                    user: createMockUser(),
                    params: { id: 'fac-1' },
                    body,
                    query: {},
                });
                const res = createMockRes();
                return handler(req, res).then(() => res);
            };

            beforeEach(() => {
                const existing = buildFacility({ id: 'fac-1' });
                mockPrisma.facility.findFirst.mockResolvedValue(existing);
                mockPrisma.facility.update.mockResolvedValue({ ...existing, facilityTypeId: 'type-own' });
            });

            it('rejects a facility type the tenant client cannot see with 400 and writes nothing', async () => {
                mockPrisma.facilityType.findFirst.mockResolvedValue(null); // another tenant's row is invisible

                const res = await putFacility({ facilityTypeId: 'type-of-other-tenant' });

                expect(res.statusCode).toBe(400);
                expect(res.body).toEqual({
                    error: { code: 'INVALID_FACILITY_TYPE', message: 'Facility type not found' },
                });
                expect(mockPrisma.facilityType.findFirst).toHaveBeenCalledWith({
                    where: { id: 'type-of-other-tenant' },
                    select: { id: true },
                });
                expect(mockPrisma.facility.update).not.toHaveBeenCalled();
            });

            it('rejects a non-string facilityTypeId without querying the database', async () => {
                const res = await putFacility({ facilityTypeId: { id: 'type-own' } });

                expect(res.statusCode).toBe(400);
                expect(res.body.error.code).toBe('INVALID_FACILITY_TYPE');
                expect(mockPrisma.facilityType.findFirst).not.toHaveBeenCalled();
                expect(mockPrisma.facility.update).not.toHaveBeenCalled();
            });

            it('accepts a facility type owned by the tenant and stores it', async () => {
                mockPrisma.facilityType.findFirst.mockResolvedValue({ id: 'type-own' });

                const res = await putFacility({ facilityTypeId: 'type-own' });

                expect(res.statusCode).toBe(200);
                expect(mockPrisma.facility.update).toHaveBeenCalledWith(
                    expect.objectContaining({
                        where: { id: 'fac-1' },
                        data: expect.objectContaining({ facilityTypeId: 'type-own' }),
                    }),
                );
            });

            it('does not look up a facility type when none is sent or it is being cleared', async () => {
                const omitted = await putFacility({ name: 'Renamed' });
                const cleared = await putFacility({ facilityTypeId: null });

                expect(omitted.statusCode).toBe(200);
                expect(cleared.statusCode).toBe(200);
                expect(mockPrisma.facilityType.findFirst).not.toHaveBeenCalled();
                expect(mockPrisma.facility.update).toHaveBeenLastCalledWith(
                    expect.objectContaining({ data: expect.objectContaining({ facilityTypeId: null }) }),
                );
            });

            it('still answers 404 for a missing facility before judging the type', async () => {
                mockPrisma.facility.findFirst.mockResolvedValue(null);

                const res = await putFacility({ facilityTypeId: 'type-of-other-tenant' });

                expect(res.statusCode).toBe(404);
                expect(mockPrisma.facilityType.findFirst).not.toHaveBeenCalled();
            });
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(facilitiesRouter, 'delete', '/:id');

        it('soft-deletes a facility', async () => {
            const facility = buildFacility({ id: 'fac-1', _count: { systems: 0 } });
            mockPrisma.facility.findFirst.mockResolvedValue(facility);
            mockPrisma.facility.update.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Facility deleted successfully');
            expect(mockPrisma.facility.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'fac-1' },
                    data: { deletedAt: expect.any(Date) }})
            );
        });

        it('soft-deletes a facility that has systems (with warning)', async () => {
            const facility = buildFacility({ id: 'fac-2', _count: { systems: 3 } });
            mockPrisma.facility.findFirst.mockResolvedValue(facility);
            mockPrisma.facility.update.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-2' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            // Logger.warn should have been called for the cascading impact
            const logger = (await import('../config/logger')).default;
            expect(logger.warn).toHaveBeenCalled();
        });

        it('returns 404 when facility to delete does not exist', async () => {
            mockPrisma.facility.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'FACILITY_NOT_FOUND', message: 'Facility not found' });
        });

        it('returns 500 on unexpected delete error', async () => {
            const facility = buildFacility({ id: 'fac-1', _count: { systems: 0 } });
            mockPrisma.facility.findFirst.mockResolvedValue(facility);
            mockPrisma.facility.update.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'fac-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete facility');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// DASHBOARD ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Dashboard Routes', () => {
    // ── GET /stats ──────────────────────────────────────────────────────
    describe('GET /stats', () => {
        const handler = getRouteHandler(dashboardRouter, 'get', '/stats');

        it('returns dashboard stats for admin user', async () => {
            mockPrisma.facility.count.mockResolvedValue(5);
            mockPrisma.part.count.mockResolvedValueOnce(25);  // partCount
            mockPrisma.maintenanceRecord.count.mockResolvedValue(3);
            mockPrisma.part.count.mockResolvedValueOnce(2);   // overdueCount
            mockPrisma.part.count.mockResolvedValueOnce(4);   // upcomingCount
            mockPrisma.$queryRaw.mockResolvedValue([{ count: BigInt(1) }]);
            mockPrisma.workOrder.count.mockResolvedValue(7);
            // V7.1+ /stats also queries certificate.count and facility.findUnique for sector detection
            mockPrisma.certificate.count.mockResolvedValue(0);
            mockPrisma.facility.findUnique.mockResolvedValue(null);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            const data = res.body.data;
            expect(data).toHaveProperty('facilities');
            expect(data).toHaveProperty('parts');
            expect(data).toHaveProperty('pendingApprovals');
            expect(data).toHaveProperty('overdueMaintenance');
            expect(data).toHaveProperty('upcomingMaintenance');
            expect(data).toHaveProperty('lowStockItems');
            expect(data).toHaveProperty('quarantinedInventoryItems');
            expect(data).toHaveProperty('openWorkOrders');
            expect(mockPrisma.inventoryItem.count).toHaveBeenCalledWith({
                where: { deletedAt: null, facilityId: null },
            });
        });

        it('returns cached data when cache is warm', async () => {
            // Pre-seed the cache
            const cachedData = {
                facilities: 10,
                parts: 50,
                pendingApprovals: 0,
                overdueMaintenance: 0,
                upcomingMaintenance: 0,
                lowStockItems: 0,
                openWorkOrders: 0};
            (cache.get as any).mockReturnValueOnce(cachedData);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toEqual(cachedData);
            // DB should not have been called
            expect(mockPrisma.facility.count).not.toHaveBeenCalled();
        });

        it('uses personnel-scoped queries for TECHNICIAN role', async () => {
            mockPrisma.facility.count.mockResolvedValue(2);
            mockPrisma.part.count.mockResolvedValueOnce(10);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(1);
            mockPrisma.part.count.mockResolvedValueOnce(0);
            mockPrisma.part.count.mockResolvedValueOnce(1);
            mockPrisma.$queryRaw.mockResolvedValue([{ count: BigInt(0) }]);
            mockPrisma.workOrder.count.mockResolvedValue(2);
            // V7.1+ /stats also queries certificate.count and facility.findUnique for sector detection
            mockPrisma.certificate.count.mockResolvedValue(0);
            mockPrisma.facility.findUnique.mockResolvedValue(null);

            const personnel = createMockPersonnel();
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-1' } as any,
            ]);
            const req = createMockReq({ user: personnel, params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            // The facility count uses the centralized assignment-ID scope.
            expect(mockPrisma.facility.count).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        id: { in: ['fac-1'] }})})
            );
        });

        it('returns 500 on database error', async () => {
            mockPrisma.facility.count.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'DASHBOARD_STATS_FAILED',
                message: 'Failed to fetch dashboard stats',
            });
        });
    });

    // ── GET /upcoming ───────────────────────────────────────────────────
    describe('GET /upcoming', () => {
        const handler = getRouteHandler(dashboardRouter, 'get', '/upcoming');

        it('returns upcoming maintenance items as calendar events', async () => {
            const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
            const parts = [
                buildPart({
                    id: 'p1',
                    name: 'Engine Oil Filter',
                    nextMaintenanceDate: futureDate,
                    criticality: 'HIGH',
                    system: {
                        name: 'Main Engine',
                        facility: { id: 'f1', name: 'Vessel Alpha' }}}),
            ];
            mockPrisma.part.findMany.mockResolvedValue(parts);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { days: '30' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0]).toHaveProperty('title', 'Engine Oil Filter Maintenance');
            expect(res.body.data[0]).toHaveProperty('facility', 'Vessel Alpha');
        });

        it('scopes upcoming maintenance to active assigned facilities without a part ACL', async () => {
            const personnel = createMockPersonnel();
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-1' } as any,
            ]);
            mockPrisma.part.findMany.mockResolvedValue([]);

            const req = createMockReq({
                user: personnel,
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.part.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        system: activeSystemScope(['fac-1']),
                    })})
            );
            expect(mockPrisma.part.findMany.mock.calls[0][0].where.assignments)
                .toBeUndefined();
        });

        it('returns 500 on error', async () => {
            mockPrisma.part.findMany.mockRejectedValue(new Error('fail'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'DASHBOARD_UPCOMING_FAILED',
                message: 'Failed to fetch upcoming maintenance',
            });
        });
    });

    // ── GET /overdue ────────────────────────────────────────────────────
    describe('GET /overdue', () => {
        const handler = getRouteHandler(dashboardRouter, 'get', '/overdue');

        it('returns overdue parts with days overdue info', async () => {
            const pastDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
            const parts = [
                buildPart({
                    id: 'p2',
                    name: 'Fuel Pump',
                    nextMaintenanceDate: pastDate,
                    criticality: 'CRITICAL',
                    system: {
                        name: 'Fuel System',
                        facility: { id: 'f1', name: 'Tanker Beta' }}}),
            ];
            mockPrisma.part.findMany.mockResolvedValue(parts);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].name).toBe('Fuel Pump');
            expect(res.body.data[0].daysOverdue).toBeGreaterThanOrEqual(10);
        });

        it('scopes overdue maintenance to active assigned facilities without a part ACL', async () => {
            const personnel = createMockPersonnel();
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-1' } as any,
            ]);
            mockPrisma.part.findMany.mockResolvedValue([]);

            const req = createMockReq({
                user: personnel,
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.part.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        system: activeSystemScope(['fac-1']),
                    })})
            );
            expect(mockPrisma.part.findMany.mock.calls[0][0].where.assignments)
                .toBeUndefined();
        });

        it('returns 500 on error', async () => {
            mockPrisma.part.findMany.mockRejectedValue(new Error('fail'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'DASHBOARD_OVERDUE_FAILED',
                message: 'Failed to fetch overdue maintenance',
            });
        });
    });

    // ── GET /activity ───────────────────────────────────────────────────
    describe('GET /activity', () => {
        const handler = getRouteHandler(dashboardRouter, 'get', '/activity');

        it('returns recent maintenance activity', async () => {
            const records = [
                buildMaintenanceRecord({
                    id: 'mr-1',
                    status: 'APPROVED',
                    performedBy: { name: 'John Doe' },
                    part: {
                        name: 'Bilge Pump',
                        system: {
                            facility: { name: 'Ferry Gamma' }}},
                    createdAt: new Date()}),
            ];
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue(records);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { limit: '5' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].type).toBe('maintenance');
            expect(res.body.data[0].facility).toBe('Ferry Gamma');
        });

        it('scopes activity to active assigned facilities without a part ACL', async () => {
            const personnel = createMockPersonnel();
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-1' } as any,
            ]);
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);

            const req = createMockReq({
                user: personnel,
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        part: activePartScope(['fac-1'])})})
            );
            expect(mockPrisma.maintenanceRecord.findMany.mock.calls[0][0]
                .where.part.assignments).toBeUndefined();
        });

        it('returns 500 on error', async () => {
            mockPrisma.maintenanceRecord.findMany.mockRejectedValue(new Error('fail'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'DASHBOARD_ACTIVITY_FAILED',
                message: 'Failed to fetch activity',
            });
        });
    });

    describe('non-admin facility isolation', () => {
        it('scopes VIEWER stats and suppresses company-wide inventory/setup totals', async () => {
            mockPrisma.facility.count.mockResolvedValue(1);
            mockPrisma.part.count.mockResolvedValue(0);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);
            mockPrisma.workOrder.count.mockResolvedValue(0);
            mockPrisma.certificate.count.mockResolvedValue(0);
            const viewer = createMockUser({ id: 'viewer-1', role: 'VIEWER' as any });
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-viewer' } as any,
            ]);
            const req = createMockReq({ user: viewer, query: {} });
            const res = createMockRes();

            await getRouteHandler(dashboardRouter, 'get', '/stats')(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.facility.count).toHaveBeenCalledWith({
                where: {
                    deletedAt: null,
                    id: { in: ['fac-viewer'] },
                },
            });
            expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
            expect(mockPrisma.$queryRaw.mock.calls[0]).toContainEqual(['fac-viewer']);
            expect(res.body.data.lowStockItems).toBe(0);
            expect(res.body.data.quarantinedInventoryItems).toBe(0);
            expect(res.body.data.personnel).toBe(0);
            expect(res.body.data.slas).toBe(0);
        });

        it('scopes MANAGER recent actions and uses a user-specific cache key', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.workOrder.findMany.mockResolvedValue([]);
            const manager = createMockUser({ id: 'manager-1', role: 'MANAGER' as any });
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-manager' } as any,
            ]);
            const req = createMockReq({ user: manager, query: {} });
            const res = createMockRes();

            await getRouteHandler(dashboardRouter, 'get', '/recent-actions')(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: {
                    part: activePartScope(['fac-manager']),
                },
            }));
            expect(mockPrisma.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: {
                    deletedAt: null,
                    facilityId: { in: ['fac-manager'] },
                },
            }));
            expect(cacheKey).toHaveBeenCalledWith(
                manager.companyId,
                'dashboard',
                'recent-actions',
                manager.id,
                'facilities:fac-manager',
                'all',
            );
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SUPPLIERS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Suppliers Routes', () => {
    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(suppliersRouter, 'get', '/');

        it('returns all suppliers with item counts', async () => {
            const suppliers = [
                { id: 's1', name: 'SupplierA', deletedAt: null, _count: { inventoryItems: 5 } },
                { id: 's2', name: 'SupplierB', deletedAt: null, _count: { inventoryItems: 0 } },
            ];
            mockPrisma.supplier.findMany.mockResolvedValue(suppliers);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(mockPrisma.supplier.findMany).toHaveBeenCalledWith({
                where: { deletedAt: null },
                include: {
                    _count: {
                        select: {
                            inventoryItems: {
                                where: {
                                    companyId: 'company-1',
                                    deletedAt: null,
                                    facilityId: { not: null },
                                    facility: { deletedAt: null, isActive: true },
                                },
                            },
                        },
                    },
                },
                orderBy: { name: 'asc' },
            });
        });

        it.each([
            ['SUPER_ADMIN', null],
            ['ADMIN', null],
            ['MANAGER', ['fac-1']],
            ['TECHNICIAN', ['fac-1']],
            ['VIEWER', ['fac-1']],
            ['REQUESTER', ['fac-1']],
        ] as const)('keeps supplier counts inside the active %s facility scope', async (role, facilityIds) => {
            if (facilityIds) {
                mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'fac-1' } as any]);
            }
            mockPrisma.supplier.findMany.mockResolvedValue([]);
            const res = createMockRes();

            await handler(createMockReq({
                user: createMockUser({ role: role as any }),
                query: {},
            }), res);

            const inventoryWhere = mockPrisma.supplier.findMany.mock.calls[0][0]
                .include._count.select.inventoryItems.where;
            expect(inventoryWhere).toEqual({
                companyId: 'company-1',
                deletedAt: null,
                facilityId: facilityIds
                    ? { not: null, in: ['fac-1'] }
                    : { not: null },
                facility: { deletedAt: null, isActive: true },
            });
        });

        it('returns tenant-global suppliers with zero counts when the actor has no assignment', async () => {
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([]);
            mockPrisma.supplier.findMany.mockResolvedValue([{ id: 's1', name: 'SupplierA' }]);
            const res = createMockRes();

            await handler(createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any }),
                query: {},
            }), res);

            expect(mockPrisma.supplier.findMany.mock.calls[0][0].include).toBeUndefined();
            expect(res.body.data).toEqual([
                expect.objectContaining({ id: 's1', _count: { inventoryItems: 0 } }),
            ]);
        });

        it('returns 500 on error', async () => {
            mockPrisma.supplier.findMany.mockRejectedValue(new Error('fail'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'SUPPLIER_LIST_FAILED',
                message: 'Failed to fetch suppliers',
            });
        });
    });

    // ── GET /:id ────────────────────────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(suppliersRouter, 'get', '/:id');

        it('returns supplier detail with inventory items', async () => {
            const supplier = {
                id: 's1',
                name: 'Marine Parts Co.',
                deletedAt: null,
                inventoryItems: [
                    { id: 'inv1', name: 'Bolt', partNumber: 'B-100', currentStock: 50 },
                ]};
            mockPrisma.supplier.findFirst.mockResolvedValue(supplier);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Marine Parts Co.');
            expect(res.body.data.inventoryItems).toHaveLength(1);
            expect(mockPrisma.supplier.findFirst).toHaveBeenCalledWith({
                where: { id: 's1', deletedAt: null },
                include: {
                    inventoryItems: {
                        where: {
                            companyId: 'company-1',
                            deletedAt: null,
                            facilityId: { not: null },
                            facility: { deletedAt: null, isActive: true },
                        },
                        select: { id: true, name: true, partNumber: true, currentStock: true },
                    },
                },
            });
        });

        it('returns an empty inventory relation without querying it when assignments are empty', async () => {
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([]);
            mockPrisma.supplier.findFirst.mockResolvedValue({ id: 's1', name: 'SupplierA' });
            const res = createMockRes();

            await handler(createMockReq({
                user: createMockUser({ role: 'REQUESTER' as any }),
                params: { id: 's1' },
                query: {},
            }), res);

            expect(mockPrisma.supplier.findFirst.mock.calls[0][0].include).toBeUndefined();
            expect(res.body.data.inventoryItems).toEqual([]);
        });

        it.each([
            ['SUPER_ADMIN', null],
            ['ADMIN', null],
            ['MANAGER', ['fac-1']],
            ['TECHNICIAN', ['fac-1']],
            ['VIEWER', ['fac-1']],
            ['REQUESTER', ['fac-1']],
        ] as const)('keeps supplier detail inventory inside the active %s facility scope', async (role, facilityIds) => {
            if (facilityIds) {
                mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'fac-1' } as any]);
            }
            mockPrisma.supplier.findFirst.mockResolvedValue({
                id: 's1',
                name: 'SupplierA',
                inventoryItems: [],
            });
            const res = createMockRes();

            await handler(createMockReq({
                user: createMockUser({ role: role as any }),
                params: { id: 's1' },
                query: {},
            }), res);

            const inventoryWhere = mockPrisma.supplier.findFirst.mock.calls[0][0]
                .include.inventoryItems.where;
            expect(inventoryWhere).toEqual({
                companyId: 'company-1',
                deletedAt: null,
                facilityId: facilityIds
                    ? { not: null, in: ['fac-1'] }
                    : { not: null },
                facility: { deletedAt: null, isActive: true },
            });
        });

        it('authorizes a selected facility before querying supplier metadata', async () => {
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'fac-1' } as any]);
            const res = createMockRes();

            await handler(createMockReq({
                user: createMockUser({ role: 'MANAGER' as any }),
                params: { id: 's1' },
                query: { facilityId: 'fac-2' },
            }), res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
            expect(mockPrisma.supplier.findFirst).not.toHaveBeenCalled();
        });

        it.each([
            ['blank', ''],
            ['array', ['fac-1']],
            ['object', { id: 'fac-1' }],
        ])('rejects a %s supplier facility selector with canonical 400', async (_name, facilityId) => {
            const res = createMockRes();

            await handler(createMockReq({
                user: createMockUser({ role: 'ADMIN' as any }),
                params: { id: 's1' },
                query: { facilityId },
            }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'INVALID_FACILITY_SELECTOR',
                message: 'facilityId must be a non-empty scalar string',
            });
            expect(mockPrisma.supplier.findFirst).not.toHaveBeenCalled();
        });

        it('returns 404 when supplier not found', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            // V7.2 (B12): error envelope { code, message } shape
            expect(res.body.error).toEqual({ code: 'SUPPLIER_NOT_FOUND', message: 'Supplier not found' });
        });

        it('returns 500 on error', async () => {
            mockPrisma.supplier.findFirst.mockRejectedValue(new Error('fail'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            // V7.2 (B12): error envelope { code, message } shape
            expect(res.body.error).toEqual({ code: 'SUPPLIER_FETCH_FAILED', message: 'Failed to fetch supplier' });
        });
    });

    // ── POST / ──────────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(suppliersRouter, 'post', '/');

        it('creates a supplier successfully', async () => {
            const created = {
                id: 's-new',
                name: 'New Supplier',
                contactInfo: 'John',
                email: 'john@supplier.com',
                phone: '+1234567890',
                address: '123 Main St',
                companyId: 'company-1'};
            mockPrisma.supplier.create.mockResolvedValue(created);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'New Supplier',
                    contactInfo: 'John',
                    email: 'john@supplier.com',
                    phone: '+1234567890',
                    address: '123 Main St'},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('New Supplier');
        });

        it('returns 400 when validation fails', async () => {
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
            expect(res.body.error).toBe('Validation failed');
        });

        it('trims whitespace from optional fields', async () => {
            mockPrisma.supplier.create.mockResolvedValue({ id: 's1', name: 'Sup' });

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'Sup',
                    contactInfo: '  padded  ',
                    email: '  test@test.com  ',
                    phone: '  123  ',
                    address: '  addr  '},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.supplier.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        contactInfo: 'padded',
                        email: 'test@test.com',
                        phone: '123',
                        address: 'addr'})})
            );
        });

        it('returns 500 on creation error', async () => {
            mockPrisma.supplier.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Supplier' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create supplier');
        });
    });

    // ── PUT /:id ────────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(suppliersRouter, 'put', '/:id');

        it('updates a supplier successfully', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue({ id: 's1', name: 'Old', deletedAt: null });
            mockPrisma.supplier.update.mockResolvedValue({ id: 's1', name: 'Updated' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                body: { name: 'Updated' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated');
        });

        it('returns 404 when supplier to update is not found', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            // V7.2 (B12): error envelope { code, message } shape
            expect(res.body.error).toEqual({ code: 'SUPPLIER_NOT_FOUND', message: 'Supplier not found' });
        });

        it('returns 400 when validation fails on update', async () => {
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'email must be valid' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                body: { email: 'bad-email' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 500 on update error', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue({ id: 's1', deletedAt: null });
            mockPrisma.supplier.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                body: { name: 'Y' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update supplier');
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(suppliersRouter, 'delete', '/:id');

        it('soft-deletes a supplier with no inventory items', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue({
                id: 's1',
                deletedAt: null,
                _count: { inventoryItems: 0 }});
            mockPrisma.$queryRaw.mockResolvedValue([{ id: 's1', name: 'Supplier' }]);
            mockPrisma.supplier.update.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Supplier deleted');
            expect(mockPrisma.supplier.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 's1' },
                    data: { deletedAt: expect.any(Date) }})
            );
        });

        // V7.2 (R7/B11): suppliers with linked inventory items CAN now be soft-deleted.
        // Schema migration set InventoryItem.supplierId FK to ON DELETE SET NULL and
        // added supplierNameSnapshot to preserve "Material X was sourced from Supplier Y"
        // history. So the old "Cannot delete: has inventory items linked" block is gone.
        it('soft-deletes a supplier even when it has linked inventory items (V7.2 R7)', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue({
                id: 's1',
                deletedAt: null,
                _count: { inventoryItems: 3 }});
            mockPrisma.$queryRaw.mockResolvedValue([{ id: 's1', name: 'Supplier' }]);
            mockPrisma.supplier.update.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Supplier deleted');
            expect(mockPrisma.supplier.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 's1' },
                    data: { deletedAt: expect.any(Date) }})
            );
        });

        it('returns 404 when supplier to delete is not found', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            // V7.2 (B12): error envelope is now { code, message } shape
            expect(res.body.error).toEqual({ code: 'SUPPLIER_NOT_FOUND', message: 'Supplier not found' });
        });

        it('returns 500 on unexpected delete error', async () => {
            mockPrisma.supplier.findFirst.mockResolvedValue({
                id: 's1',
                deletedAt: null,
                _count: { inventoryItems: 0 }});
            mockPrisma.$queryRaw.mockResolvedValue([{ id: 's1', name: 'Supplier' }]);
            mockPrisma.supplier.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 's1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            // V7.2 (B12): error envelope is now { code, message } shape
            expect(res.body.error).toEqual({ code: 'SUPPLIER_DELETE_FAILED', message: 'Failed to delete supplier' });
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Notifications Routes', () => {
    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(notificationsRouter, 'get', '/');

        it('returns paginated notifications for the current user', async () => {
            const notifications = [
                { id: 'n1', type: 'MAINTENANCE_DUE', message: 'Due soon', isRead: false, createdAt: new Date() },
                { id: 'n2', type: 'MAINTENANCE_OVERDUE', message: 'Overdue', isRead: true, createdAt: new Date() },
            ];
            mockPrisma.notification.findMany.mockResolvedValue(notifications);
            mockPrisma.notification.count
                .mockResolvedValueOnce(2)   // total
                .mockResolvedValueOnce(1);  // unreadCount

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { page: '1', limit: '20' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(res.body.unreadCount).toBe(1);
            expect(res.body.pagination).toEqual({
                page: 1,
                limit: 20,
                total: 2,
                pages: 1});
        });

        it('filters unread-only notifications', async () => {
            mockPrisma.notification.findMany.mockResolvedValue([]);
            mockPrisma.notification.count
                .mockResolvedValueOnce(0)
                .mockResolvedValueOnce(0);

            const user = createMockUser();
            const req = createMockReq({
                user,
                params: {},
                query: { unreadOnly: 'true' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        userId: user.id,
                        isRead: false})})
            );
        });

        it('filters by notification type', async () => {
            mockPrisma.notification.findMany.mockResolvedValue([]);
            mockPrisma.notification.count
                .mockResolvedValueOnce(0)
                .mockResolvedValueOnce(0);

            const user = createMockUser();
            const req = createMockReq({
                user,
                params: {},
                query: { type: 'MAINTENANCE_DUE' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        type: 'MAINTENANCE_DUE'})})
            );
        });

        it('returns 400 for invalid notification type', async () => {
            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { type: 'INVALID_TYPE' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'INVALID_NOTIFICATION_TYPE',
                    message: 'Invalid notification type',
                },
            });
        });

        it('returns 500 on error', async () => {
            mockPrisma.notification.findMany.mockRejectedValue(new Error('fail'));

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATIONS_FETCH_FAILED',
                    message: 'Failed to fetch notifications',
                },
            });
        });
    });

    // ── GET /unread-count ───────────────────────────────────────────────
    describe('GET /unread-count', () => {
        const handler = getRouteHandler(notificationsRouter, 'get', '/unread-count');

        it('returns the unread notification count', async () => {
            mockPrisma.notification.count.mockResolvedValue(7);

            const user = createMockUser();
            const req = createMockReq({ user, params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.count).toBe(7);
            expect(mockPrisma.notification.count).toHaveBeenCalledWith({
                where: { userId: user.id, companyId: user.companyId, isRead: false }});
        });

        it('returns 500 on error', async () => {
            mockPrisma.notification.count.mockRejectedValue(new Error('fail'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATIONS_UNREAD_COUNT_FAILED',
                    message: 'Failed to get unread count',
                },
            });
        });
    });

    // ── PATCH /:id/read ─────────────────────────────────────────────────
    describe('PATCH /:id/read', () => {
        const handler = getRouteHandler(notificationsRouter, 'patch', '/:id/read');

        it('marks a notification as read', async () => {
            const user = createMockUser();
            mockPrisma.notification.findFirst.mockResolvedValue({
                id: 'n1',
                userId: user.id,
                isRead: false});
            mockPrisma.notification.update.mockResolvedValue({});

            const req = createMockReq({
                user,
                params: { id: 'n1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Notification marked as read');
            expect(mockPrisma.notification.update).toHaveBeenCalledWith({
                where: { id: 'n1' },
                data: { isRead: true }});
        });

        it('returns 404 when notification does not exist', async () => {
            mockPrisma.notification.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATION_NOT_FOUND',
                    message: 'Notification not found',
                },
            });
        });

        it('returns 404 when notification belongs to a different user', async () => {
            // findFirst filters by userId, so if the user doesn't own it, result is null
            mockPrisma.notification.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser({ id: 'different-user' }),
                params: { id: 'n1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATION_NOT_FOUND',
                    message: 'Notification not found',
                },
            });
        });

        it('returns 500 on error', async () => {
            mockPrisma.notification.findFirst.mockResolvedValue({ id: 'n1', userId: 'user-1' });
            mockPrisma.notification.update.mockRejectedValue(new Error('fail'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'n1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATION_UPDATE_FAILED',
                    message: 'Failed to update notification',
                },
            });
        });
    });

    // ── PATCH /read-all ─────────────────────────────────────────────────
    describe('PATCH /read-all', () => {
        const handler = getRouteHandler(notificationsRouter, 'patch', '/read-all');

        it('marks all notifications as read for the current user', async () => {
            const user = createMockUser();
            mockPrisma.notification.updateMany.mockResolvedValue({ count: 5 });

            const req = createMockReq({ user, params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('All notifications marked as read');
            expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
                where: { userId: user.id, companyId: user.companyId, isRead: false },
                data: { isRead: true }});
        });

        it('succeeds even when there are zero unread notifications', async () => {
            mockPrisma.notification.updateMany.mockResolvedValue({ count: 0 });

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
        });

        it('returns 500 on error', async () => {
            mockPrisma.notification.updateMany.mockRejectedValue(new Error('fail'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATIONS_UPDATE_FAILED',
                    message: 'Failed to update notifications',
                },
            });
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(notificationsRouter, 'delete', '/:id');

        it('deletes a notification belonging to the current user', async () => {
            const user = createMockUser();
            mockPrisma.notification.findFirst.mockResolvedValue({
                id: 'n1',
                userId: user.id});
            mockPrisma.notification.delete.mockResolvedValue({});

            const req = createMockReq({
                user,
                params: { id: 'n1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Notification deleted');
            expect(mockPrisma.notification.delete).toHaveBeenCalledWith({
                where: { id: 'n1' }});
        });

        it('returns 404 when notification does not exist', async () => {
            mockPrisma.notification.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATION_NOT_FOUND',
                    message: 'Notification not found',
                },
            });
        });

        it('returns 404 when trying to delete another user notification', async () => {
            mockPrisma.notification.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser({ id: 'other-user' }),
                params: { id: 'n1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATION_NOT_FOUND',
                    message: 'Notification not found',
                },
            });
        });

        it('returns 500 on error', async () => {
            mockPrisma.notification.findFirst.mockResolvedValue({ id: 'n1', userId: 'user-1' });
            mockPrisma.notification.delete.mockRejectedValue(new Error('fail'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'n1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'NOTIFICATION_DELETE_FAILED',
                    message: 'Failed to delete notification',
                },
            });
        });
    });
});
