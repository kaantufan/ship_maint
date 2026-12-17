import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockUser, createMockPersonnel } from '../helpers';
import { createMockPrisma, MockPrismaClient } from '../helpers/mockPrisma';
import { buildPart, buildSystem, buildFacility } from '../helpers/factories';

// ─── Module mocks (must be before imports of modules under test) ────────────

vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));

vi.mock('../../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }}));

// POST /parts re-checks the equipment limit under the company lock (tested in routes/parts.test.ts).
vi.mock('../../services/tenantQuotaService', () => ({
    lockAndCheckTenantQuota: vi.fn(async () => ({ allowed: true, current: 0, max: 100 })),
}));

vi.mock('../../middleware', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    requireRole: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkFacilityFeature: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    facilityResolver: vi.fn((_req: any, _res: any, next: any) => next()),
    validatePartCreate: [] as any[],
    validatePartUpdate: [] as any[],
    validateSystemCreate: [] as any[],
    validateSystemUpdate: [] as any[],
    validateRankCreate: [] as any[],
    validateRankUpdate: [] as any[],
    validateFacilityTypeCreate: [] as any[],
    validateFacilityTypeUpdate: [] as any[],
    validateMaintenanceTypeCreate: [] as any[],
    validateMaintenanceTypeUpdate: [] as any[]}));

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
        isInt: vi.fn().mockReturnThis(),
        optional: vi.fn().mockReturnThis(),
        withMessage: vi.fn().mockReturnThis()})),
    param: vi.fn(() => ({
        isUUID: vi.fn().mockReturnThis(),
        withMessage: vi.fn().mockReturnThis()}))}));

// Spread the real enums: parts.ts reaches sectorPresets (Sector) through maintenanceService's due-date helper.
vi.mock('@prisma/client', async () => ({
    ...(await vi.importActual<typeof import('@prisma/client')>('@prisma/client')),
    Prisma: {
        sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values })),
        join: vi.fn((values: unknown[]) => values),
    },
    AdminRole: {
        SUPER_ADMIN: 'SUPER_ADMIN',
        PLATFORM_ADMIN: 'PLATFORM_ADMIN',
        PLATFORM_SUPPORT: 'PLATFORM_SUPPORT',
    },
    LogAction: { UPDATE: 'UPDATE' },
    UserRole: {
        SUPER_ADMIN: 'SUPER_ADMIN',
        ADMIN: 'ADMIN',
        MANAGER: 'MANAGER',
        TECHNICIAN: 'TECHNICIAN',
        VIEWER: 'VIEWER',
        REQUESTER: 'REQUESTER'}}));

// facilityAccess.ts (pulled in by systems/parts/maintenance routes for facility
// isolation) imports the real prisma client — stub it so this test never instantiates
// a real PrismaClient. Admin-role test cases short-circuit before these are called.
vi.mock('../../config/database', () => ({
    prisma: {
        facility: { findFirst: vi.fn() },
        facilityAssignment: { findUnique: vi.fn(), findMany: vi.fn() }}}));

// ─── Now import modules under test ──────────────────────────────────────────

import { getTenantPrisma } from '../../config/tenantPrisma';
import { validationResult } from 'express-validator';

import partsRouter from '../../routes/parts';
import systemsRouter from '../../routes/systems';
import ranksRouter from '../../routes/ranks';
import facilityTypesRouter from '../../routes/facilityTypes';
import maintenanceTypesRouter from '../../routes/maintenanceTypes';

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

// ─── Shared setup ───────────────────────────────────────────────────────────

let mockPrisma: MockPrismaClient;

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = createMockPrisma();
    (getTenantPrisma as any).mockReturnValue(mockPrisma);
});

// ═══════════════════════════════════════════════════════════════════════════
// PARTS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Parts Routes', () => {
    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(partsRouter, 'get', '/');

        it('returns all parts with maintenance status for admin', async () => {
            const futureDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
            const parts = [
                buildPart({
                    name: 'Engine Filter',
                    nextMaintenanceDate: futureDate,
                    warningDaysBefore: 7,
                    system: { facility: { id: 'f1', name: 'Ship A' } },
                    maintenanceRecords: []}),
                buildPart({
                    name: 'Oil Pump',
                    nextMaintenanceDate: futureDate,
                    warningDaysBefore: 7,
                    system: { facility: { id: 'f1', name: 'Ship A' } },
                    maintenanceRecords: []}),
            ];
            mockPrisma.part.findMany.mockResolvedValue(parts);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(res.body.data[0]).toHaveProperty('maintenanceStatus');
            expect(res.body.data[0]).toHaveProperty('daysRemaining');
            expect(mockPrisma.part.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        deletedAt: null,
                        system: {
                            deletedAt: null,
                            facility: { deletedAt: null, isActive: true },
                        },
                    },
                    orderBy: { name: 'asc' }})
            );
        });

        it('filters by systemId query parameter', async () => {
            mockPrisma.part.findMany.mockResolvedValue([]);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { systemId: 'sys-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.part.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        deletedAt: null,
                        systemId: 'sys-1',
                        system: {
                            deletedAt: null,
                            facility: { deletedAt: null, isActive: true },
                        },
                    }})
            );
        });

        it('filters by facilityId query parameter', async () => {
            mockPrisma.part.findMany.mockResolvedValue([]);
            mockPrisma.facility.findFirst.mockResolvedValue(buildFacility({ id: 'fac-1' }));

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { facilityId: 'fac-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.part.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        deletedAt: null,
                        system: {
                            deletedAt: null,
                            facilityId: 'fac-1',
                            facility: { deletedAt: null, isActive: true },
                        },
                    }})
            );
        });

        it('defaults to all active facility parts for TECHNICIAN role', async () => {
            const personnel = createMockPersonnel();
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-1' } as any,
            ]);
            mockPrisma.part.findMany.mockResolvedValue([]);

            const req = createMockReq({ user: personnel, params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.part.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        system: {
                            deletedAt: null,
                            facilityId: { in: ['fac-1'] },
                            facility: { deletedAt: null, isActive: true },
                        },
                    })})
            );
            const where = mockPrisma.part.findMany.mock.calls[0][0].where;
            expect(where.assignments).toBeUndefined();
        });

        it('calculates OVERDUE maintenance status for past-due parts', async () => {
            const pastDate = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
            const parts = [
                buildPart({
                    nextMaintenanceDate: pastDate,
                    warningDaysBefore: 7,
                    system: { facility: { id: 'f1', name: 'Ship A' } },
                    maintenanceRecords: []}),
            ];
            mockPrisma.part.findMany.mockResolvedValue(parts);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.data[0].maintenanceStatus).toBe('OVERDUE');
            expect(res.body.data[0].daysRemaining).toBeLessThan(0);
        });

        it('calculates WARNING maintenance status when within warning period', async () => {
            const warningDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
            const parts = [
                buildPart({
                    nextMaintenanceDate: warningDate,
                    warningDaysBefore: 7,
                    system: { facility: { id: 'f1', name: 'Ship A' } },
                    maintenanceRecords: []}),
            ];
            mockPrisma.part.findMany.mockResolvedValue(parts);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.data[0].maintenanceStatus).toBe('WARNING');
        });

        it('returns 500 when database throws', async () => {
            mockPrisma.part.findMany.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'PART_LIST_FAILED',
                message: 'Failed to fetch parts',
            });
        });
    });

    // ── GET /:id ────────────────────────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(partsRouter, 'get', '/:id');

        it('returns part detail with includes', async () => {
            const part = buildPart({
                id: 'part-1',
                system: { facility: buildFacility() },
                maintenanceRecords: [],
                assignments: []});
            mockPrisma.part.findFirst.mockResolvedValue(part);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('part-1');
            expect(mockPrisma.part.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        id: 'part-1',
                        deletedAt: null,
                        system: {
                            deletedAt: null,
                            facility: { deletedAt: null, isActive: true },
                        },
                    }})
            );
        });

        it('does not expose nested maintenance media storage paths', async () => {
            const part = buildPart({
                id: 'part-1',
                system: { facility: buildFacility() },
                maintenanceRecords: [{
                    id: 'maintenance-1',
                    photos: [{
                        id: 'photo-1',
                        fileName: 'photo-1.jpg',
                        filePath: '/uploads/photos/photo-1.jpg',
                    }],
                    documents: [{
                        id: 'document-1',
                        fileName: 'manual.pdf',
                        filePath: 'uploads/manuals/private-manual.pdf',
                    }],
                }],
                assignments: [],
            } as any);
            mockPrisma.part.findFirst.mockResolvedValue(part);
            const res = createMockRes();

            await handler(createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                query: {},
            }), res);

            const record = res.body.data.maintenanceRecords[0];
            expect(record.photos[0]).not.toHaveProperty('filePath');
            expect(record.photos[0].url).toBe(
                '/api/maintenance/maintenance-1/photos/photo-1/download',
            );
            expect(record.documents[0]).not.toHaveProperty('filePath');
            expect(JSON.stringify(record)).not.toContain('/uploads/');
        });

        it('returns 404 when part not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error.code).toBe('PART_NOT_FOUND');
        });

        it('returns 500 on internal error', async () => {
            mockPrisma.part.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('PART_FETCH_FAILED');
        });
    });

    // ── POST / ──────────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(partsRouter, 'post', '/');

        it('creates a part successfully when system exists', async () => {
            const system = buildSystem({ id: 'sys-1' });
            mockPrisma.system.findFirst.mockResolvedValue(system);

            const newPart = buildPart({ name: 'New Filter', systemId: 'sys-1' });
            mockPrisma.part.create.mockResolvedValue(newPart);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'New Filter',
                    partNumber: 'PN-001',
                    description: 'A filter',
                    criticality: 'HIGH',
                    maintenanceIntervalDays: 60,
                    warningDaysBefore: 14,
                    systemId: 'sys-1'},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(mockPrisma.part.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        name: 'New Filter',
                        systemId: 'sys-1',
                        companyId: 'company-1',
                        maintenanceIntervalDays: 60,
                        warningDaysBefore: 14,
                        criticality: 'HIGH'})})
            );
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
            expect(res.body.details).toBeDefined();
        });

        it('returns 404 when system does not exist', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Filter', systemId: 'nonexistent-sys' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error.code).toBe('SYSTEM_NOT_FOUND');
        });

        it('applies default values when optional fields are omitted', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(buildSystem({ id: 'sys-1' }));
            mockPrisma.part.create.mockResolvedValue(buildPart());

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Basic Part', systemId: 'sys-1' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.part.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        criticality: 'MEDIUM',
                        maintenanceIntervalDays: 90,
                        warningDaysBefore: 7})})
            );
        });

        it('returns 500 on creation error', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(buildSystem({ id: 'sys-1' }));
            mockPrisma.part.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Part', systemId: 'sys-1' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({ code: 'PART_CREATE_FAILED', message: 'Failed to create part' });
        });
    });

    // ── PUT /:id ────────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(partsRouter, 'put', '/:id');

        it('updates a part successfully', async () => {
            const existing = buildPart({ id: 'part-1', version: 3 });
            const updated = { ...existing, name: 'Updated Filter', version: 4 };
            mockPrisma.part.findFirst
                .mockResolvedValueOnce(existing)
                .mockResolvedValueOnce(updated);
            mockPrisma.part.updateMany.mockResolvedValue({ count: 1 });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                body: { name: 'Updated Filter', expectedVersion: 3 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Filter');
            expect(res.body.data.version).toBe(4);
            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            expect(mockPrisma.part.updateMany).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    id: 'part-1',
                    companyId: 'company-1',
                    version: 3,
                }),
                data: expect.objectContaining({
                    name: 'Updated Filter',
                    version: { increment: 1 },
                }),
            });
            expect(mockPrisma.part.update).not.toHaveBeenCalled();
        });

        it('returns 404 when part to update is not found', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X', expectedVersion: 1 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'PART_NOT_FOUND',
                    message: 'Part not found',
                },
            });
            expect(mockPrisma.part.updateMany).not.toHaveBeenCalled();
        });

        it('returns 400 when validation fails on update', async () => {
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'name too long' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                body: { name: 'x'.repeat(300), expectedVersion: 1 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Validation failed',
                },
                details: [{ msg: 'name too long' }],
            });
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });

        it('distinguishes optimistic conflicts from internal update errors', async () => {
            const existing = buildPart({ id: 'part-1', version: 2 });
            mockPrisma.part.findFirst.mockResolvedValue(existing);
            mockPrisma.part.updateMany
                .mockResolvedValueOnce({ count: 0 })
                .mockRejectedValueOnce(new Error('DB error'));

            const conflictReq = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                body: { name: 'Y', expectedVersion: 2 },
                query: {}});
            const conflictRes = createMockRes();

            await handler(conflictReq, conflictRes);

            expect(conflictRes.statusCode).toBe(409);
            expect(conflictRes.body).toEqual({
                success: false,
                error: {
                    code: 'OPTIMISTIC_LOCK',
                    message: 'Part changed; refresh and retry',
                },
            });

            const failureReq = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                body: { name: 'Z', expectedVersion: 2 },
                query: {}});
            const failureRes = createMockRes();

            await handler(failureReq, failureRes);

            expect(failureRes.statusCode).toBe(500);
            expect(failureRes.body).toEqual({
                success: false,
                error: {
                    code: 'PART_UPDATE_FAILED',
                    message: 'Failed to update part',
                },
            });
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(partsRouter, 'delete', '/:id');

        it('soft-deletes a part successfully', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            mockPrisma.part.update.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Part deleted successfully');
            expect(mockPrisma.part.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'part-1' },
                    data: { deletedAt: expect.any(Date) }})
            );
        });

        it('returns 404 when part to delete does not exist', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'PART_NOT_FOUND', message: 'Part not found' });
        });

        it('returns 500 on unexpected delete error', async () => {
            mockPrisma.part.findFirst.mockResolvedValue(buildPart({ id: 'part-1' }));
            mockPrisma.part.update.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'part-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete part');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SYSTEMS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Systems Routes', () => {
    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(systemsRouter, 'get', '/');

        it('returns all systems for admin users', async () => {
            const systems = [
                buildSystem({ name: 'Main Engine' }),
                buildSystem({ name: 'Navigation' }),
            ];
            mockPrisma.system.findMany.mockResolvedValue(systems);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(mockPrisma.system.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        deletedAt: null,
                        facility: { deletedAt: null, isActive: true },
                    },
                    orderBy: { name: 'asc' }})
            );
        });

        it('filters by facilityId query parameter', async () => {
            mockPrisma.system.findMany.mockResolvedValue([]);
            mockPrisma.facility.findFirst.mockResolvedValue(buildFacility({ id: 'fac-1' }));

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { facilityId: 'fac-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.system.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        deletedAt: null,
                        facility: { deletedAt: null, isActive: true },
                        facilityId: 'fac-1',
                    }})
            );
        });

        it('scopes systems to assigned facilities for TECHNICIAN role', async () => {
            const personnel = createMockPersonnel();
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'fac-1' } as any,
            ]);
            mockPrisma.system.findMany.mockResolvedValue([]);

            const req = createMockReq({ user: personnel, params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.system.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        facilityId: { in: ['fac-1'] },
                    })})
            );
        });

        it('returns 500 when database throws', async () => {
            mockPrisma.system.findMany.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'SYSTEM_LIST_FAILED',
                message: 'Failed to fetch systems',
            });
        });
    });

    // ── GET /:id ────────────────────────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(systemsRouter, 'get', '/:id');

        it('returns system detail with facility and parts', async () => {
            const system = buildSystem({
                id: 'sys-1',
                facility: buildFacility(),
                parts: [buildPart()]});
            mockPrisma.system.findFirst.mockResolvedValue(system);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'sys-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('sys-1');
            expect(mockPrisma.system.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        id: 'sys-1',
                        deletedAt: null,
                        facility: { deletedAt: null, isActive: true },
                    }})
            );
        });

        it('returns 404 when system not found', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'SYSTEM_NOT_FOUND',
                message: 'System not found',
            });
        });

        it('returns 500 on internal error', async () => {
            mockPrisma.system.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'sys-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'SYSTEM_FETCH_FAILED',
                message: 'Failed to fetch system',
            });
        });
    });

    // ── POST / ──────────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(systemsRouter, 'post', '/');

        it('creates a system successfully when facility exists', async () => {
            mockPrisma.$queryRaw.mockResolvedValue([{
                id: 'fac-1',
                isActive: true,
            }]);

            const newSystem = buildSystem({ name: 'Propulsion', facilityId: 'fac-1' });
            mockPrisma.system.create.mockResolvedValue(newSystem);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'Propulsion',
                    description: 'Main propulsion system',
                    facilityId: 'fac-1'},
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            const lockQuery = mockPrisma.$queryRaw.mock.calls[0][0];
            expect(lockQuery.strings.join('?')).toContain('FROM "facilities"');
            expect(lockQuery.strings.join('?')).toContain('"deletedAt" IS NULL');
            expect(lockQuery.strings.join('?')).toContain('FOR UPDATE');
            expect(lockQuery.values).toEqual(['fac-1', 'company-1']);
            expect(mockPrisma.system.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        name: 'Propulsion',
                        facilityId: 'fac-1',
                        companyId: 'company-1'})})
            );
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
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Validation failed',
                },
                details: [{ msg: 'name is required' }],
            });
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });

        it('returns 404 when facility does not exist', async () => {
            mockPrisma.$queryRaw.mockResolvedValue([]);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Engine', facilityId: 'nonexistent-fac' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'FACILITY_NOT_FOUND',
                    message: 'Facility not found',
                },
            });
            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            expect(mockPrisma.system.create).not.toHaveBeenCalled();
        });

        it('trims description whitespace and sets null for empty', async () => {
            mockPrisma.$queryRaw.mockResolvedValue([{
                id: 'fac-1',
                isActive: true,
            }]);
            mockPrisma.system.create.mockResolvedValue(buildSystem());

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Sys', description: '   ', facilityId: 'fac-1' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.system.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        description: null})})
            );
        });

        it('returns 500 on creation error', async () => {
            mockPrisma.$queryRaw.mockResolvedValue([{
                id: 'fac-1',
                isActive: true,
            }]);
            mockPrisma.system.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'System', facilityId: 'fac-1' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                success: false,
                error: {
                    code: 'SYSTEM_CREATE_FAILED',
                    message: 'Failed to create system',
                },
            });
        });
    });

    // ── PUT /:id ────────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(systemsRouter, 'put', '/:id');

        it('updates a system successfully', async () => {
            const existing = buildSystem({ id: 'sys-1' });
            mockPrisma.system.findFirst.mockResolvedValue(existing);
            const updated = { ...existing, name: 'Updated Engine' };
            mockPrisma.system.update.mockResolvedValue(updated);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'sys-1' },
                body: { name: 'Updated Engine' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Engine');
        });

        it('returns 404 when system to update is not found', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'SYSTEM_NOT_FOUND', message: 'System not found' });
        });

        it('returns 400 when validation fails on update', async () => {
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'name too long' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'sys-1' },
                body: { name: 'x'.repeat(300) },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 500 on update error', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(buildSystem({ id: 'sys-1' }));
            mockPrisma.system.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'sys-1' },
                body: { name: 'Y' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update system');
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(systemsRouter, 'delete', '/:id');

        it('soft-deletes a system successfully', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(buildSystem({ id: 'sys-1' }));
            mockPrisma.system.update.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'sys-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('System deleted successfully');
            expect(mockPrisma.system.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'sys-1' },
                    data: { deletedAt: expect.any(Date) }})
            );
        });

        it('returns 404 when system to delete does not exist', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'SYSTEM_NOT_FOUND', message: 'System not found' });
        });

        it('returns 500 on unexpected delete error', async () => {
            mockPrisma.system.findFirst.mockResolvedValue(buildSystem({ id: 'sys-1' }));
            mockPrisma.system.update.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'sys-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete system');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// RANKS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Ranks Routes', () => {
    beforeEach(() => {
        mockPrisma.user.findFirst.mockResolvedValue({
            ...createMockUser(),
            email: 'admin@example.com',
            passwordHash: 'hashed-password',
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
    });

    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(ranksRouter, 'get', '/');

        it('returns all ranks with user counts ordered by level', async () => {
            const ranks = [
                { id: 'r1', name: 'Captain', level: 1, canApprove: true, _count: { users: 2 } },
                { id: 'r2', name: 'Engineer', level: 3, canApprove: false, _count: { users: 5 } },
            ];
            mockPrisma.rank.findMany.mockResolvedValue(ranks);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(mockPrisma.rank.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    include: { _count: { select: { users: true } } },
                    orderBy: { level: 'asc' }})
            );
        });

        it('returns 500 when database throws', async () => {
            mockPrisma.rank.findMany.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe('Failed to fetch ranks');
        });
    });

    // ── POST / ──────────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(ranksRouter, 'post', '/');

        it('creates a rank successfully', async () => {
            const newRank = { id: 'r-new', name: 'Officer', level: 2, canApprove: true, companyId: 'company-1' };
            mockPrisma.rank.create.mockResolvedValue(newRank);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Officer', level: 2, canApprove: true },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Officer');
            expect(mockPrisma.rank.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        name: 'Officer',
                        level: 2,
                        canApprove: true,
                        companyId: 'company-1'})})
            );
        });

        it('applies default values for optional fields', async () => {
            mockPrisma.rank.create.mockResolvedValue({ id: 'r1', name: 'Basic', level: 0, canApprove: false });

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Basic' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.rank.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        level: 0,
                        canApprove: false})})
            );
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

        it('returns 400 on duplicate name (P2002)', async () => {
            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.rank.create.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Duplicate' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Rank name already exists' });
        });

        it('returns 500 on general creation error', async () => {
            mockPrisma.rank.create.mockRejectedValue(new Error('random fail'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Rank' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create rank');
        });
    });

    // ── PUT /:id ────────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(ranksRouter, 'put', '/:id');

        it('updates a rank successfully', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue({ id: 'r1', name: 'Old Rank', level: 1 });
            mockPrisma.rank.update.mockResolvedValue({ id: 'r1', name: 'Updated Rank', level: 2 });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'r1' },
                body: { name: 'Updated Rank', level: 2 },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Rank');
            expect(mockPrisma.rank.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'r1' },
                    data: expect.objectContaining({ name: 'Updated Rank', level: 2 })})
            );
        });

        it('returns 404 when rank to update is not found', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            // The update path still answers a bare string; the global normalizer gives it NOT_FOUND.
            expect(res.body.error).toBe('Rank not found');
        });

        it('returns 400 when validation fails on update', async () => {
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'level must be an integer' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'r1' },
                body: { level: 'bad' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 400 on duplicate name during update (P2002)', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue({ id: 'r1', name: 'Old' });
            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.rank.update.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'r1' },
                body: { name: 'Taken' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Rank name already exists' });
        });

        it('returns 500 on general update error', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue({ id: 'r1', name: 'Old' });
            mockPrisma.rank.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'r1' },
                body: { name: 'Y' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update rank');
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(ranksRouter, 'delete', '/:id');

        it('deletes a rank with no assigned users', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue({
                id: 'r1',
                name: 'Unused Rank',
                _count: { users: 0 }});
            mockPrisma.rank.delete.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'r1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Rank deleted');
            expect(mockPrisma.rank.delete).toHaveBeenCalledWith({
                where: { id: 'r1' }});
        });

        it('returns 400 when rank is assigned to users (constraint)', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue({
                id: 'r1',
                name: 'Active Rank',
                _count: { users: 3 }});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'r1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'RANK_IN_USE', message: 'Cannot delete: rank is assigned to users' });
            expect(mockPrisma.rank.delete).not.toHaveBeenCalled();
        });

        it('returns 404 when rank to delete does not exist', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'Rank not found' });
        });

        it('returns 500 on unexpected delete error', async () => {
            mockPrisma.rank.findFirst.mockResolvedValue({
                id: 'r1',
                _count: { users: 0 }});
            mockPrisma.rank.delete.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'r1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete rank');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// FACILITY TYPES ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('FacilityTypes Routes', () => {
    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(facilityTypesRouter, 'get', '/');

        it('returns all facility types with facility counts', async () => {
            const types = [
                { id: 'ft1', name: 'Cargo Ship', _count: { facilities: 4 } },
                { id: 'ft2', name: 'Tanker', _count: { facilities: 2 } },
            ];
            mockPrisma.facilityType.findMany.mockResolvedValue(types);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(mockPrisma.facilityType.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    include: { _count: { select: { facilities: true } } },
                    orderBy: { name: 'asc' }})
            );
        });

        it('lists the types without tenant-wide counts for non-admins', async () => {
            mockPrisma.facilityType.findMany.mockResolvedValue([{ id: 't1', name: 'Type' }]);

            const res = createMockRes();
            await handler(createMockReq({ user: createMockPersonnel(), params: {}, query: {} }), res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.facilityType.findMany).toHaveBeenCalledWith({ where: {}, orderBy: { name: 'asc' } });
        });

        it('returns 500 when database throws', async () => {
            mockPrisma.facilityType.findMany.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe('Failed to fetch facility types');
        });
    });

    // ── POST / ──────────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(facilityTypesRouter, 'post', '/');

        it('creates a facility type successfully', async () => {
            const newType = { id: 'ft-new', name: 'Submarine', description: 'Underwater vessel', companyId: 'company-1' };
            mockPrisma.facilityType.create.mockResolvedValue(newType);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Submarine', description: 'Underwater vessel' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Submarine');
            expect(mockPrisma.facilityType.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        name: 'Submarine',
                        description: 'Underwater vessel',
                        companyId: 'company-1'})})
            );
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

        it('returns 400 on duplicate name (P2002)', async () => {
            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.facilityType.create.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Duplicate Type' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Facility type name already exists' });
        });

        it('returns 500 on general creation error', async () => {
            mockPrisma.facilityType.create.mockRejectedValue(new Error('random fail'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Type' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create facility type');
        });
    });

    // ── PUT /:id ────────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(facilityTypesRouter, 'put', '/:id');

        it('updates a facility type successfully', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue({ id: 'ft1', name: 'Old Type' });
            mockPrisma.facilityType.update.mockResolvedValue({ id: 'ft1', name: 'Updated Type', description: 'New desc' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ft1' },
                body: { name: 'Updated Type', description: 'New desc' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Type');
            expect(mockPrisma.facilityType.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'ft1' },
                    data: expect.objectContaining({ name: 'Updated Type', description: 'New desc' })})
            );
        });

        it('returns 404 when facility type to update is not found', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Facility type not found');
        });

        it('returns 400 when validation fails on update', async () => {
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'name too long' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ft1' },
                body: { name: 'x'.repeat(300) },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 400 on duplicate name during update (P2002)', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue({ id: 'ft1', name: 'Old' });
            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.facilityType.update.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ft1' },
                body: { name: 'Taken' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Facility type name already exists' });
        });

        it('returns 500 on general update error', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue({ id: 'ft1', name: 'Old' });
            mockPrisma.facilityType.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ft1' },
                body: { name: 'Y' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update facility type');
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(facilityTypesRouter, 'delete', '/:id');

        it('deletes a facility type with no facilities using it', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue({
                id: 'ft1',
                name: 'Unused Type',
                _count: { facilities: 0 }});
            mockPrisma.facilityType.delete.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ft1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Facility type deleted');
            expect(mockPrisma.facilityType.delete).toHaveBeenCalledWith({
                where: { id: 'ft1' }});
        });

        it('returns 400 when facility type is in use (constraint)', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue({
                id: 'ft1',
                name: 'Active Type',
                _count: { facilities: 5 }});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ft1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'FACILITY_TYPE_IN_USE', message: 'Cannot delete: facility type is in use' });
            expect(mockPrisma.facilityType.delete).not.toHaveBeenCalled();
        });

        it('returns 404 when facility type to delete does not exist', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Facility type not found');
        });

        it('returns 500 on unexpected delete error', async () => {
            mockPrisma.facilityType.findFirst.mockResolvedValue({
                id: 'ft1',
                _count: { facilities: 0 }});
            mockPrisma.facilityType.delete.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ft1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete facility type');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MAINTENANCE TYPES ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('MaintenanceTypes Routes', () => {
    // ── GET / ───────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(maintenanceTypesRouter, 'get', '/');

        it('returns all maintenance types with record counts', async () => {
            const types = [
                { id: 'mt1', name: 'Routine Check', color: '#00FF00', _count: { maintenanceRecords: 10 } },
                { id: 'mt2', name: 'Overhaul', color: '#FF0000', _count: { maintenanceRecords: 2 } },
            ];
            mockPrisma.maintenanceType.findMany.mockResolvedValue(types);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(mockPrisma.maintenanceType.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    include: { _count: { select: { maintenanceRecords: true } } },
                    orderBy: { name: 'asc' }})
            );
        });

        it('lists the types without tenant-wide counts for non-admins', async () => {
            mockPrisma.maintenanceType.findMany.mockResolvedValue([{ id: 't1', name: 'Type' }]);

            const res = createMockRes();
            await handler(createMockReq({ user: createMockPersonnel(), params: {}, query: {} }), res);

            expect(res.body.success).toBe(true);
            expect(mockPrisma.maintenanceType.findMany).toHaveBeenCalledWith({ where: {}, orderBy: { name: 'asc' } });
        });

        it('returns 500 when database throws', async () => {
            mockPrisma.maintenanceType.findMany.mockRejectedValue(new Error('DB down'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe('Failed to fetch maintenance types');
        });
    });

    // ── POST / ──────────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(maintenanceTypesRouter, 'post', '/');

        it('creates a maintenance type successfully', async () => {
            const newType = {
                id: 'mt-new',
                name: 'Inspection',
                description: 'Regular inspection',
                color: '#0000FF',
                companyId: 'company-1'};
            mockPrisma.maintenanceType.create.mockResolvedValue(newType);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Inspection', description: 'Regular inspection', color: '#0000FF' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Inspection');
            expect(mockPrisma.maintenanceType.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        name: 'Inspection',
                        description: 'Regular inspection',
                        color: '#0000FF',
                        companyId: 'company-1'})})
            );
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

        it('returns 400 on duplicate name (P2002)', async () => {
            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.maintenanceType.create.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Duplicate Type' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Maintenance type name already exists' });
        });

        it('returns 500 on general creation error', async () => {
            mockPrisma.maintenanceType.create.mockRejectedValue(new Error('random fail'));

            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Type' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create maintenance type');
        });
    });

    // ── PUT /:id ────────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(maintenanceTypesRouter, 'put', '/:id');

        it('updates a maintenance type successfully', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue({ id: 'mt1', name: 'Old Type' });
            mockPrisma.maintenanceType.update.mockResolvedValue({
                id: 'mt1',
                name: 'Updated Type',
                description: 'Updated desc',
                color: '#AABBCC'});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mt1' },
                body: { name: 'Updated Type', description: 'Updated desc', color: '#AABBCC' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Type');
            expect(mockPrisma.maintenanceType.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'mt1' },
                    data: expect.objectContaining({
                        name: 'Updated Type',
                        description: 'Updated desc',
                        color: '#AABBCC'})})
            );
        });

        it('returns 404 when maintenance type to update is not found', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { name: 'X' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Maintenance type not found');
        });

        it('returns 400 when validation fails on update', async () => {
            (validationResult as any).mockReturnValueOnce({
                isEmpty: () => false,
                array: () => [{ msg: 'name too long' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mt1' },
                body: { name: 'x'.repeat(300) },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 400 on duplicate name during update (P2002)', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue({ id: 'mt1', name: 'Old' });
            const prismaError: any = new Error('Unique constraint');
            prismaError.code = 'P2002';
            mockPrisma.maintenanceType.update.mockRejectedValue(prismaError);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mt1' },
                body: { name: 'Taken' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Maintenance type name already exists' });
        });

        it('returns 500 on general update error', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue({ id: 'mt1', name: 'Old' });
            mockPrisma.maintenanceType.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mt1' },
                body: { name: 'Y' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update maintenance type');
        });
    });

    // ── DELETE /:id ─────────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(maintenanceTypesRouter, 'delete', '/:id');

        it('deletes a maintenance type with no records using it', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue({
                id: 'mt1',
                name: 'Unused Type',
                _count: { maintenanceRecords: 0 }});
            mockPrisma.maintenanceType.delete.mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mt1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Maintenance type deleted');
            expect(mockPrisma.maintenanceType.delete).toHaveBeenCalledWith({
                where: { id: 'mt1' }});
        });

        it('returns 400 when maintenance type is in use (constraint)', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue({
                id: 'mt1',
                name: 'Active Type',
                _count: { maintenanceRecords: 8 }});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mt1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_TYPE_IN_USE', message: 'Cannot delete: maintenance type is in use' });
            expect(mockPrisma.maintenanceType.delete).not.toHaveBeenCalled();
        });

        it('returns 404 when maintenance type to delete does not exist', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ghost' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Maintenance type not found');
        });

        it('returns 500 on unexpected delete error', async () => {
            mockPrisma.maintenanceType.findFirst.mockResolvedValue({
                id: 'mt1',
                _count: { maintenanceRecords: 0 }});
            mockPrisma.maintenanceType.delete.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mt1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete maintenance type');
        });
    });
});
