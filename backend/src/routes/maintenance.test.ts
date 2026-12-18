import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Request, Response } from 'express';
import { createMockReq, createMockRes, createMockNext, createMockUser, createMockPersonnel } from '../__tests__/helpers';
import { createMockPrisma, MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { buildMaintenanceRecord, buildInventoryItem, buildFacility, buildPart } from '../__tests__/helpers/factories';

// ─── Hoisted mocks ──────────────────────────────────────────────────────────

const { mockGetTenantPrisma, mockValidationResult } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockValidationResult: vi.fn()}));

const {
    mockCreateMaintenanceRecord,
    mockUpdateMaintenanceRecord,
    mockReviewMaintenanceRecord,
    mockDeleteMaintenanceRecord} = vi.hoisted(() => ({
    mockCreateMaintenanceRecord: vi.fn(),
    mockUpdateMaintenanceRecord: vi.fn(),
    mockReviewMaintenanceRecord: vi.fn(),
    mockDeleteMaintenanceRecord: vi.fn()}));

// ─── vi.mock calls ──────────────────────────────────────────────────────────

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mockGetTenantPrisma}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }}));

vi.mock('express-validator', () => {
    const makeChain = (): any => {
        const fn: any = (_req: any, _res: any, next: any) => next?.();
        const methods = ['isString', 'trim', 'notEmpty', 'isLength', 'optional', 'isIn',
            'isInt', 'isFloat', 'isISO8601', 'isUUID', 'isArray', 'withMessage',
            'isBoolean', 'isNumeric', 'isEmail', 'matches', 'toInt', 'bail', 'escape', 'custom'];
        for (const m of methods) {
            fn[m] = vi.fn(() => fn);
        }
        return fn;
    };
    return {
        validationResult: mockValidationResult,
        body: () => makeChain(),
        param: () => makeChain(),
        query: () => makeChain()};
});

// Mock middleware to pass-through
vi.mock('../middleware', () => ({
    authenticate: (_req: any, _res: any, next: any) => next(),
    authorize: () => (_req: any, _res: any, next: any) => next(),
    requireRole: () => (_req: any, _res: any, next: any) => next(),
    checkFacilityFeature: () => (_req: any, _res: any, next: any) => next(),
    validateMaintenanceCreate: (_req: any, _res: any, next: any) => next(),
    validateMaintenanceUpdate: (_req: any, _res: any, next: any) => next(),
    validateMaintenanceReview: (_req: any, _res: any, next: any) => next()}));

vi.mock('../services/maintenanceService', () => ({
    createMaintenanceRecord: mockCreateMaintenanceRecord,
    updateMaintenanceRecord: mockUpdateMaintenanceRecord,
    reviewMaintenanceRecord: mockReviewMaintenanceRecord,
    deleteMaintenanceRecord: mockDeleteMaintenanceRecord}));

vi.mock('../services/workOrderService', () => {
    class BusinessRuleError extends Error {
        constructor(m: string) { super(m); this.name = 'BusinessRuleError'; }
    }
    class OptimisticLockError extends Error {
        constructor(m: string) { super(m); this.name = 'OptimisticLockError'; }
    }
    return { BusinessRuleError, OptimisticLockError };
});

// ─── Imports (must come after vi.mock) ──────────────────────────────────────

import maintenanceRouter from './maintenance';
import { BusinessRuleError, OptimisticLockError } from '../services/workOrderService';
import { InventoryServiceError } from '../services/inventoryService';

// ─── Helper to extract route handlers from Express Router ──────────────────

function getRouteHandler(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

// ─── Shared state ───────────────────────────────────────────────────────────

let mockPrisma: MockPrismaClient;

const INTERNAL_RAG_DOCUMENT = {
    id: 'doc-rag-1',
    fileName: 'maintenance-proof.pdf',
    filePath: 'company-1/documents/private-proof.pdf',
    ragAttemptToken: 'internal-rag-attempt-token',
    malwareScanAttemptToken: 'internal-malware-attempt-token',
};

const PUBLIC_RAG_DOCUMENT = {
    id: 'doc-rag-1',
    fileName: 'maintenance-proof.pdf',
};

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = createMockPrisma();
    mockGetTenantPrisma.mockReturnValue(mockPrisma);
    // Default: validation passes
    mockValidationResult.mockReturnValue({ isEmpty: () => true, array: () => [] });
});

// ═══════════════════════════════════════════════════════════════════════════
//  MAINTENANCE ROUTES
// ═══════════════════════════════════════════════════════════════════════════

describe('Maintenance Routes', () => {
    // ─── GET / ────────────────────────────────────────────────────────────

    describe('GET / - list maintenance records', () => {
        const handler = getRouteHandler(maintenanceRouter, 'get', '/');

        it('returns paginated maintenance records with default pagination', async () => {
            const records = [
                {
                    ...buildMaintenanceRecord({ id: 'mr-1' }),
                    documents: [INTERNAL_RAG_DOCUMENT],
                },
                buildMaintenanceRecord({ id: 'mr-2' }),
            ];
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue(records);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(2);

            const req = createMockReq({
                user: createMockUser(),
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(res.body.data[0]).toEqual({
                ...records[0],
                documents: [PUBLIC_RAG_DOCUMENT],
            });
            expect(res.body.pagination).toEqual({
                page: 1,
                limit: 20,
                total: 2,
                pages: 1});
        });

        it('applies custom page and limit', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(50);

            const req = createMockReq({
                user: createMockUser(),
                query: { page: '3', limit: '10' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({ skip: 20, take: 10 }),
            );
            expect(res.body.pagination.page).toBe(3);
            expect(res.body.pagination.limit).toBe(10);
        });

        it('falls back to the first page for page=0 instead of a negative skip', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { page: '0', limit: 'abc' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({ skip: 0, take: 20 }),
            );
            expect(res.statusCode).toBe(200);
        });

        it('filters by partId', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { partId: 'part-42' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ partId: 'part-42' })}),
            );
        });

        it('filters by facilityId via nested part.system', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);
            mockPrisma.facility.findFirst.mockResolvedValue(buildFacility({ id: 'fac-1' }));

            const req = createMockReq({
                user: createMockUser(),
                query: { facilityId: 'fac-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        part: expect.objectContaining({
                            system: {
                                deletedAt: null,
                                facilityId: 'fac-1',
                                facility: { deletedAt: null, isActive: true },
                            }})})}),
            );
        });

        it('filters by status (non-OVERDUE)', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { status: 'PENDING' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ status: 'PENDING' })}),
            );
        });

        it('filters by OVERDUE status via part.nextMaintenanceDate, with the shared overdue cutoff', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { status: 'OVERDUE' }});
            const res = createMockRes();

            await handler(req, res);

            const call = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0];
            expect(call.where.part).toBeDefined();
            expect(call.where.part.nextMaintenanceDate).toBeDefined();
            // The shared rule (utils/maintenanceDue.ts): overdue only from the day after the due day.
            const cutoff: Date = call.where.part.nextMaintenanceDate.lte;
            expect(cutoff).toBeInstanceOf(Date);
            expect(call.where.part.nextMaintenanceDate.lt).toBeUndefined();
            const now = Date.now();
            const startOfToday = Math.floor(now / 86_400_000) * 86_400_000;
            const overdue = (due: number) => due <= cutoff.getTime();
            expect(overdue(startOfToday)).toBe(false); // due today
            expect(overdue(startOfToday - 86_400_000)).toBe(true); // due yesterday
            expect(overdue(startOfToday + 3 * 86_400_000)).toBe(false); // due in three days
            // status should NOT be in where clause for OVERDUE
            expect(call.where.status).toBeUndefined();
        });

        it('filters by maintenanceTypeId', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { maintenanceTypeId: 'mt-5' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ maintenanceTypeId: 'mt-5' })}),
            );
        });

        it('filters by performedById', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { performedById: 'user-99' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ performedById: 'user-99' })}),
            );
        });

        it('filters by date range (fromDate and toDate)', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { fromDate: '2025-01-01', toDate: '2025-06-30' }});
            const res = createMockRes();

            await handler(req, res);

            const call = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0];
            expect(call.where.performedDate).toBeDefined();
            expect(call.where.performedDate.gte).toEqual(new Date('2025-01-01'));
            const toDate = call.where.performedDate.lte as Date;
            expect(toDate.getFullYear()).toBe(2025);
            expect(toDate.getMonth()).toBe(5); // June = 5
            expect(toDate.getDate()).toBe(30);
            expect(toDate.getHours()).toBe(23);
            expect(toDate.getMinutes()).toBe(59);
        });

        it('returns 400 for invalid fromDate', async () => {
            const req = createMockReq({
                user: createMockUser(),
                query: { fromDate: 'not-a-date' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'INVALID_DATE', message: 'Invalid fromDate' });
        });

        it('returns 400 for invalid toDate', async () => {
            const req = createMockReq({
                user: createMockUser(),
                query: { toDate: 'garbage' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'INVALID_DATE', message: 'Invalid toDate' });
        });

        it('filters by search query q', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { q: 'oil change' }});
            const res = createMockRes();

            await handler(req, res);

            const call = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0];
            expect(call.where.OR).toBeDefined();
            expect(call.where.OR).toHaveLength(6);
            expect(call.where.OR[0]).toEqual({
                workDescription: { contains: 'oil change', mode: 'insensitive' }});
        });

        it('ignores blank search query', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                user: createMockUser(),
                query: { q: '   ' }});
            const res = createMockRes();

            await handler(req, res);

            const call = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0];
            expect(call.where.OR).toBeUndefined();
        });

        it('shows facility-scoped records to a TECHNICIAN with zero part assignments', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'facility-1' } as any,
            ]);

            const personnelUser = createMockPersonnel();
            const req = createMockReq({
                user: personnelUser,
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            const call = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0];
            expect(call.where.part).toEqual({
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facilityId: { in: ['facility-1'] },
                    facility: { deletedAt: null, isActive: true },
                },
            });
            expect(call.where.part.assignments).toBeUndefined();
        });

        it('does not fetch or serialize technician and approver identities for REQUESTER', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([{
                ...buildMaintenanceRecord({ id: 'mr-requester' }),
                performedById: 'tech-1',
                performedByNameSnapshot: 'Technician Secret',
                approvedById: 'admin-1',
                approvedByNameSnapshot: 'Approver Secret',
                performedBy: { id: 'tech-1', name: 'Technician Secret', email: 'tech@example.com', rank: { name: 'Chief' } },
                approvedBy: { id: 'admin-1', name: 'Approver Secret', email: 'admin@example.com' },
                documents: [{
                    id: 'doc-1',
                    fileName: 'proof.pdf',
                    uploadedById: 'tech-1',
                    uploadedBy: { id: 'tech-1', email: 'tech@example.com' },
                }],
            }]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(1);

            const req = createMockReq({
                user: createMockUser({ role: 'REQUESTER' as any }),
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            const query = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0];
            expect(query.include).not.toHaveProperty('performedBy');
            expect(query.include).not.toHaveProperty('approvedBy');
            expect(query.include.documents.select).not.toHaveProperty('uploadedById');
            expect(query.include.documents.select).not.toHaveProperty('uploadedBy');
            expect(res.body.data[0]).not.toHaveProperty('performedBy');
            expect(res.body.data[0]).not.toHaveProperty('approvedBy');
            expect(res.body.data[0]).not.toHaveProperty('performedById');
            expect(res.body.data[0]).not.toHaveProperty('approvedById');
            expect(res.body.data[0]).not.toHaveProperty('performedByNameSnapshot');
            expect(res.body.data[0]).not.toHaveProperty('approvedByNameSnapshot');
            expect(res.body.data[0].documents[0]).not.toHaveProperty('uploadedById');
            expect(res.body.data[0].documents[0]).not.toHaveProperty('uploadedBy');
        });

        it('does not let REQUESTER infer personnel identities through search or filters', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);
            const requester = createMockUser({ role: 'REQUESTER' as any });
            const searchRes = createMockRes();

            await handler(createMockReq({
                user: requester,
                query: { q: 'technician secret' },
            }), searchRes);

            const searchWhere = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0].where;
            expect(JSON.stringify(searchWhere.OR)).not.toContain('performedBy');

            mockPrisma.maintenanceRecord.findMany.mockClear();
            const filterRes = createMockRes();
            await handler(createMockReq({
                user: requester,
                query: { performedById: 'tech-1' },
            }), filterRes);

            expect(filterRes.statusCode).toBe(403);
            expect(filterRes.body.error.code).toBe('MAINTENANCE_PERSONNEL_FILTER_FORBIDDEN');
            expect(mockPrisma.maintenanceRecord.findMany).not.toHaveBeenCalled();
        });

        it('returns 500 on database error', async () => {
            mockPrisma.maintenanceRecord.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'MAINTENANCE_LIST_FAILED',
                message: 'Failed to fetch maintenance records',
            });
        });
    });

    // ─── GET /:id ──────────────────────────────────────────────────────────

    describe('GET /:id - get maintenance record', () => {
        const handler = getRouteHandler(maintenanceRouter, 'get', '/:id');

        it('returns a record when found', async () => {
            const record = {
                ...buildMaintenanceRecord({ id: 'mr-100' }),
                documents: [INTERNAL_RAG_DOCUMENT],
            };
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue(record);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-100' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toEqual({
                ...record,
                documents: [PUBLIC_RAG_DOCUMENT],
            });
        });

        it('does not fetch or serialize technician and approver identities for REQUESTER detail', async () => {
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue({
                ...buildMaintenanceRecord({ id: 'mr-requester-detail' }),
                performedById: 'tech-1',
                performedByNameSnapshot: 'Technician Secret',
                approvedById: 'admin-1',
                approvedByNameSnapshot: 'Approver Secret',
                performedBy: { id: 'tech-1', name: 'Technician Secret', email: 'tech@example.com', rank: { name: 'Chief' } },
                approvedBy: { id: 'admin-1', name: 'Approver Secret', email: 'admin@example.com' },
                documents: [{
                    id: 'doc-1',
                    fileName: 'proof.pdf',
                    uploadedById: 'tech-1',
                    uploadedBy: { id: 'tech-1', email: 'tech@example.com' },
                }],
            });

            const req = createMockReq({
                user: createMockUser({ role: 'REQUESTER' as any }),
                params: { id: 'mr-requester-detail' },
            });
            const res = createMockRes();

            await handler(req, res);

            const query = mockPrisma.maintenanceRecord.findFirst.mock.calls[0][0];
            expect(query.include).not.toHaveProperty('performedBy');
            expect(query.include).not.toHaveProperty('approvedBy');
            expect(query.include.documents.select).not.toHaveProperty('uploadedById');
            expect(query.include.documents.select).not.toHaveProperty('uploadedBy');
            expect(res.body.data).not.toHaveProperty('performedBy');
            expect(res.body.data).not.toHaveProperty('approvedBy');
            expect(res.body.data).not.toHaveProperty('performedById');
            expect(res.body.data).not.toHaveProperty('approvedById');
            expect(res.body.data).not.toHaveProperty('performedByNameSnapshot');
            expect(res.body.data).not.toHaveProperty('approvedByNameSnapshot');
            expect(res.body.data.documents[0]).not.toHaveProperty('uploadedById');
            expect(res.body.data.documents[0]).not.toHaveProperty('uploadedBy');
        });

        it('returns 404 when record not found', async () => {
            mockPrisma.maintenanceRecord.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'MAINTENANCE_NOT_FOUND',
                message: 'Maintenance record not found',
            });
        });

        it('returns 500 on database error', async () => {
            mockPrisma.maintenanceRecord.findFirst.mockRejectedValue(new Error('DB crash'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'MAINTENANCE_FETCH_FAILED',
                message: 'Failed to fetch maintenance record',
            });
        });
    });

    // ─── POST / ────────────────────────────────────────────────────────────

    describe('POST / - create maintenance record', () => {
        const handler = getRouteHandler(maintenanceRouter, 'post', '/');

        it('creates a record successfully and returns 201', async () => {
            const created = {
                ...buildMaintenanceRecord({ id: 'mr-new' }),
                documents: [INTERNAL_RAG_DOCUMENT],
            };
            mockCreateMaintenanceRecord.mockResolvedValue(created);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    partId: 'part-1',
                    performedDate: '2025-03-15',
                    workDescription: 'Oil change performed'}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toEqual({
                ...created,
                documents: [PUBLIC_RAG_DOCUMENT],
            });
            expect(mockCreateMaintenanceRecord).toHaveBeenCalledWith(
                mockPrisma,
                req.body,
                expect.objectContaining({ id: 'user-1', companyId: 'company-1' }),
            );
        });

        it('returns 400 when validation fails', async () => {
            mockValidationResult.mockReturnValue({
                isEmpty: () => false,
                array: () => [{ msg: 'partId is required', path: 'partId' }]});

            const req = createMockReq({
                user: createMockUser(),
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
            expect(res.body.details).toHaveLength(1);
            expect(mockCreateMaintenanceRecord).not.toHaveBeenCalled();
        });

        it('returns 404 when BusinessRuleError contains "not found"', async () => {
            mockCreateMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Part not found'),
            );

            const req = createMockReq({
                user: createMockUser(),
                body: { partId: 'nonexistent', performedDate: '2025-01-01', workDescription: 'test' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'PART_NOT_FOUND', message: 'Part not found' },
            });
        });

        it('returns 403 when BusinessRuleError contains "No access"', async () => {
            mockCreateMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('No access to this part'),
            );

            const req = createMockReq({
                user: createMockPersonnel(),
                body: { partId: 'part-1', performedDate: '2025-01-01', workDescription: 'test' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toEqual({ code: 'FORBIDDEN', message: 'No access to this part' });
        });

        it('returns 400 for other BusinessRuleErrors', async () => {
            mockCreateMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Invalid date format'),
            );

            const req = createMockReq({
                user: createMockUser(),
                body: { partId: 'part-1', performedDate: 'bad', workDescription: 'test' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'BUSINESS_RULE', message: 'Invalid date format' });
        });

        it('returns 500 on unexpected error', async () => {
            mockCreateMaintenanceRecord.mockRejectedValue(new Error('Unexpected'));

            const req = createMockReq({
                user: createMockUser(),
                body: { partId: 'part-1', performedDate: '2025-01-01', workDescription: 'test' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create maintenance record');
        });
    });

    // ─── PUT /:id ──────────────────────────────────────────────────────────

    describe('PUT /:id - update maintenance record', () => {
        const handler = getRouteHandler(maintenanceRouter, 'put', '/:id');

        it('updates a record successfully', async () => {
            const updated = {
                ...buildMaintenanceRecord({
                    id: 'mr-1',
                    workDescription: 'Updated description',
                }),
                documents: [INTERNAL_RAG_DOCUMENT],
            };
            mockUpdateMaintenanceRecord.mockResolvedValue(updated);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { workDescription: 'Updated description' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toEqual({
                ...updated,
                documents: [PUBLIC_RAG_DOCUMENT],
            });
            expect(mockUpdateMaintenanceRecord).toHaveBeenCalledWith(
                mockPrisma,
                'mr-1',
                req.body,
                expect.objectContaining({ id: 'user-1' }),
            );
        });

        it('returns 400 when validation fails', async () => {
            mockValidationResult.mockReturnValue({
                isEmpty: () => false,
                array: () => [{ msg: 'Invalid field' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 404 when record not found', async () => {
            mockUpdateMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Record not found'),
            );

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { workDescription: 'new' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_NOT_FOUND', message: 'Record not found' });
        });

        it('returns 403 when "Cannot edit" error', async () => {
            mockUpdateMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Cannot edit this record'),
            );

            const req = createMockReq({
                user: createMockPersonnel(),
                params: { id: 'mr-1' },
                body: { workDescription: 'new' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_NOT_OWN_RECORD', message: 'Cannot edit this record' });
        });

        it('returns 403 when "No access" error', async () => {
            mockUpdateMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('No access'),
            );

            const req = createMockReq({
                user: createMockPersonnel(),
                params: { id: 'mr-1' },
                body: { workDescription: 'new' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toEqual({ code: 'FORBIDDEN', message: 'No access' });
        });

        it.each([
            ['Cannot edit a reviewed record', 403, 'MAINTENANCE_ALREADY_REVIEWED'],
            ['Edit window has expired (24 hours)', 400, 'MAINTENANCE_EDIT_WINDOW_EXPIRED'],
            ['No access to this facility', 403, 'FACILITY_ACCESS_DENIED'],
        ])('answers "%s" with status %i and code %s', async (message, status, code) => {
            mockUpdateMaintenanceRecord.mockRejectedValue(new BusinessRuleError(message));
            const req = createMockReq({ user: createMockPersonnel(), params: { id: 'mr-1' }, body: { workDescription: 'new' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(status);
            expect(res.body.error).toEqual({ code, message });
        });

        it('returns 500 on unexpected error', async () => {
            mockUpdateMaintenanceRecord.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { workDescription: 'new' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update maintenance record');
        });
    });

    // ─── PATCH /:id/review ─────────────────────────────────────────────────

    describe('PATCH /:id/review - review maintenance record', () => {
        const handler = getRouteHandler(maintenanceRouter, 'patch', '/:id/review');

        it('approves a record successfully', async () => {
            const reviewed = {
                ...buildMaintenanceRecord({ id: 'mr-1', status: 'APPROVED' }),
                documents: [INTERNAL_RAG_DOCUMENT],
            };
            mockReviewMaintenanceRecord.mockResolvedValue(reviewed);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { status: 'APPROVED', reviewComment: 'Looks good' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toEqual({
                ...reviewed,
                documents: [PUBLIC_RAG_DOCUMENT],
            });
            expect(mockReviewMaintenanceRecord).toHaveBeenCalledWith(
                mockPrisma,
                'mr-1',
                { status: 'APPROVED', reviewComment: 'Looks good' },
                expect.objectContaining({ id: 'user-1', role: 'ADMIN' }),
            );
        });

        it('rejects a record successfully', async () => {
            const reviewed = buildMaintenanceRecord({ id: 'mr-1', status: 'REJECTED' });
            mockReviewMaintenanceRecord.mockResolvedValue(reviewed);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { status: 'REJECTED', reviewComment: 'Incomplete work' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.status).toBe('REJECTED');
        });

        it('returns 400 when validation fails', async () => {
            mockValidationResult.mockReturnValue({
                isEmpty: () => false,
                array: () => [{ msg: 'status is required' }]});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Validation failed');
        });

        it('returns 404 when record not found', async () => {
            mockReviewMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Record not found'),
            );

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { status: 'APPROVED' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body).toEqual({
                error: { code: 'MAINTENANCE_NOT_FOUND', message: 'Record not found' },
            });
        });

        it('returns 403 when user has no approval rights', async () => {
            mockReviewMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('No approval rights'),
            );

            const req = createMockReq({
                user: createMockPersonnel(),
                params: { id: 'mr-1' },
                body: { status: 'APPROVED' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body).toEqual({ error: { code: 'FORBIDDEN', message: 'No approval rights' } });
        });

        it('returns a canonical conflict when the record was already reviewed', async () => {
            mockReviewMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Record has already been reviewed'),
            );

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { status: 'APPROVED' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({
                error: { code: 'MAINTENANCE_ALREADY_REVIEWED', message: 'Record has already been reviewed' },
            });
        });

        it('returns 409 on OptimisticLockError', async () => {
            mockReviewMaintenanceRecord.mockRejectedValue(
                new OptimisticLockError('Part was modified by another user during approval. Please try again.'),
            );

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { status: 'APPROVED' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({
                error: {
                    code: 'OPTIMISTIC_LOCK',
                    message: 'Part was modified by another user during approval. Please try again.',
                },
            });
        });

        it('returns canonical mapping-unavailable errors', async () => {
            mockReviewMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Inventory mapping unavailable for maintenance BOM'),
            );
            const req = createMockReq({ user: createMockUser(), params: { id: 'mr-1' }, body: { status: 'APPROVED' } });
            const res = createMockRes();
            await handler(req, res);
            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({
                error: {
                    code: 'INVENTORY_MAPPING_UNAVAILABLE',
                    message: 'Inventory mapping unavailable for maintenance BOM',
                },
            });
        });

        it('preserves canonical inventory errors from transactional BOM deduction', async () => {
            mockReviewMaintenanceRecord.mockRejectedValue(
                new InventoryServiceError(409, 'INSUFFICIENT_STOCK', 'Insufficient stock'),
            );
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { status: 'APPROVED' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({ error: { code: 'INSUFFICIENT_STOCK', message: 'Insufficient stock' } });
        });

        it('returns 500 on unexpected error', async () => {
            mockReviewMaintenanceRecord.mockRejectedValue(new Error('Something blew up'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' },
                body: { status: 'APPROVED' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update maintenance record');
        });
    });

    // ─── DELETE /:id ───────────────────────────────────────────────────────

    describe('DELETE /:id - delete maintenance record', () => {
        const handler = getRouteHandler(maintenanceRouter, 'delete', '/:id');

        it('deletes a record successfully', async () => {
            mockDeleteMaintenanceRecord.mockResolvedValue(undefined);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Record deleted successfully');
            expect(mockDeleteMaintenanceRecord).toHaveBeenCalledWith(
                mockPrisma,
                'mr-1',
                expect.objectContaining({ id: 'user-1' }),
            );
        });

        it('returns 404 when record not found', async () => {
            mockDeleteMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Record not found'),
            );

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_NOT_FOUND', message: 'Record not found' });
        });

        it('returns 403 when user cannot delete', async () => {
            mockDeleteMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Cannot delete this record'),
            );

            const req = createMockReq({
                user: createMockPersonnel(),
                params: { id: 'mr-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_NOT_OWN_RECORD', message: 'Cannot delete this record' });
        });

        it('returns 403 when trying to delete approved record as non-admin', async () => {
            mockDeleteMaintenanceRecord.mockRejectedValue(
                new BusinessRuleError('Cannot delete approved record'),
            );

            const req = createMockReq({
                user: createMockPersonnel(),
                params: { id: 'mr-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_IMMUTABLE', message: 'Cannot delete approved record' });
        });

        it('returns 500 on unexpected error', async () => {
            mockDeleteMaintenanceRecord.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'mr-1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete maintenance record');
        });
    });
});
