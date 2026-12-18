import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Request, Response } from 'express';
import { UserRole } from '@prisma/client';

// ─── Mocks ────────────────────────────────────────────────────────────
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }}));
vi.mock('../middleware', () => ({
    authenticate: (_req: any, _res: any, next: any) => next(),
    authorize: () => (_req: any, _res: any, next: any) => next(),
    hasPermission: (..._perms: string[]) => (_req: any, _res: any, next: any) => next(),
    validateWorkOrderCreate: [],
    validateWorkOrderUpdate: [],
    validateWorkOrderStatusChange: [],
    validateChecklistItem: [],
    validateWorkOrderComplete: [],
    validateWorkOrderAssign: [],
    validateWaitingReason: [],
    validateRepeatCheck: []}));
// Create a chainable mock that is also a valid Express middleware (callable)
function createValidatorChain(): any {
    const fn: any = (_req: any, _res: any, next: any) => next();
    fn.trim = () => createValidatorChain();
    fn.isLength = () => createValidatorChain();
    fn.isEmail = () => createValidatorChain();
    fn.normalizeEmail = () => createValidatorChain();
    fn.optional = () => createValidatorChain();
    fn.isUUID = () => createValidatorChain();
    fn.isArray = () => createValidatorChain();
    fn.isBoolean = () => createValidatorChain();
    fn.isInt = () => createValidatorChain();
    fn.isIn = () => createValidatorChain();
    fn.isFloat = () => createValidatorChain();
    fn.isISO8601 = () => createValidatorChain();
    fn.isURL = () => createValidatorChain();
    fn.matches = () => createValidatorChain();
    fn.isString = () => createValidatorChain();
    fn.notEmpty = () => createValidatorChain();
    fn.toInt = () => createValidatorChain();
    fn.toFloat = () => createValidatorChain();
    fn.toBoolean = () => createValidatorChain();
    fn.toDate = () => createValidatorChain();
    fn.toLowerCase = () => createValidatorChain();
    fn.toUpperCase = () => createValidatorChain();
    fn.escape = () => createValidatorChain();
    fn.unescape = () => createValidatorChain();
    fn.bail = () => createValidatorChain();
    fn.exists = () => createValidatorChain();
    fn.if = () => createValidatorChain();
    fn.withMessage = () => createValidatorChain();
    fn.custom = () => createValidatorChain();
    fn.customSanitizer = () => createValidatorChain();
    fn.run = vi.fn();
    return fn;
}

vi.mock('express-validator', () => ({
    validationResult: vi.fn(),
    body: () => createValidatorChain(),
    query: () => createValidatorChain(),
    param: () => createValidatorChain()}));

vi.mock('../services/workOrderService', () => {
    const _OptimisticLockError = class extends Error {
        constructor(m = 'Record was modified by another user.') { super(m); this.name = 'OptimisticLockError'; }
    };
    const _InvalidStatusTransitionError = class extends Error {
        constructor(m = 'Invalid transition') { super(m); this.name = 'InvalidStatusTransitionError'; }
    };
    const _BusinessRuleError = class extends Error {
        constructor(m: string) { super(m); this.name = 'BusinessRuleError'; }
    };
    const _WorkOrderAuthorizationError = class extends _BusinessRuleError {
        readonly code = 'WORK_ORDER_FORBIDDEN';
        constructor(m = 'Work order completion access denied') {
            super(m);
            this.name = 'WorkOrderAuthorizationError';
        }
    };
    const _WorkOrderMaterialsNotReturnedError = class extends _BusinessRuleError {
        readonly code = 'WORK_ORDER_MATERIALS_NOT_RETURNED';
        constructor(m = 'Materials are recorded as used on this work order, so it cannot be deleted.') {
            super(m);
            this.name = 'WorkOrderMaterialsNotReturnedError';
        }
    };
    const _WorkOrderPlannedEquipmentLockedError = class extends _BusinessRuleError {
        readonly code = 'WORK_ORDER_PLANNED_EQUIPMENT_LOCKED';
        constructor(m = 'The system and part of a planned maintenance work order cannot be changed') {
            super(m);
            this.name = 'WorkOrderPlannedEquipmentLockedError';
        }
    };
    const _WorkOrderClaimError = class extends _BusinessRuleError {
        constructor(readonly code: string) { super('claim'); this.name = 'WorkOrderClaimError'; }
    };
    const _WorkOrderCompletionRequiredError = class extends _BusinessRuleError {
        readonly code = 'WORK_ORDER_COMPLETION_REQUIRED';
        constructor(m = 'Use the completion workflow to complete a work order') {
            super(m);
            this.name = 'WorkOrderCompletionRequiredError';
        }
    };
    return {
        WorkOrderCompletionRequiredError: _WorkOrderCompletionRequiredError,
        WorkOrderClaimError: _WorkOrderClaimError,
        WorkOrderPlannedEquipmentLockedError: _WorkOrderPlannedEquipmentLockedError,
        assertNoUnreturnedMaterials: vi.fn(),
        WorkOrderMaterialsNotReturnedError: _WorkOrderMaterialsNotReturnedError,
        createWorkOrder: vi.fn(),
        updateWorkOrder: vi.fn(),
        changeWorkOrderStatus: vi.fn(),
        completeWorkOrder: vi.fn(),
        assignWorkOrder: vi.fn(),
        getWorkOrderStats: vi.fn(),
        updateWaitingReason: vi.fn(),
        findRepeatIssueAlert: vi.fn(),
        getTechnicianSuggestions: vi.fn(),
        addWorkOrderChecklistItem: vi.fn(),
        toggleWorkOrderChecklistItem: vi.fn(),
        deleteWorkOrderChecklistItem: vi.fn(),
        OptimisticLockError: _OptimisticLockError,
        InvalidStatusTransitionError: _InvalidStatusTransitionError,
        BusinessRuleError: _BusinessRuleError,
        WorkOrderAuthorizationError: _WorkOrderAuthorizationError};
});

import { getTenantPrisma } from '../config/tenantPrisma';
import { validationResult } from 'express-validator';
import {
    createWorkOrder,
    updateWorkOrder,
    changeWorkOrderStatus,
    completeWorkOrder,
    assignWorkOrder,
    getWorkOrderStats,
    updateWaitingReason,
    findRepeatIssueAlert,
    getTechnicianSuggestions,
    addWorkOrderChecklistItem,
    toggleWorkOrderChecklistItem,
    deleteWorkOrderChecklistItem,
    OptimisticLockError,
    InvalidStatusTransitionError,
    BusinessRuleError,
    WorkOrderMaterialsNotReturnedError,
    WorkOrderPlannedEquipmentLockedError,
    WorkOrderClaimError,
    WorkOrderAuthorizationError,
    WorkOrderCompletionRequiredError,
    assertNoUnreturnedMaterials} from '../services/workOrderService';
import { createMockReq, createMockRes, createMockUser, createMockPersonnel } from '../__tests__/helpers';
import { createMockPrisma } from '../__tests__/helpers/mockPrisma';
import { buildWorkOrder, buildFacility } from '../__tests__/helpers/factories';

// ─── Router import and handler extraction ─────────────────────────────
import router from './workOrders';

function getRouteHandler(r: any, method: string, path: string) {
    for (const layer of r.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function getRouteMiddleware(r: any, method: string, path: string, index: number) {
    for (const layer of r.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            return layer.route.stack[index].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

type RouteLayer = { route?: { path: string; methods: Record<string, boolean>; stack: { name: string; handle: (...args: never[]) => unknown }[] } };

/** Look a route-level middleware up by function name so tests do not depend on stack position. */
function getRouteStackHandle(r: unknown, method: string, path: string, name: string) {
    for (const layer of (r as { stack: RouteLayer[] }).stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const entry = layer.route.stack.find((item) => item.name === name);
            if (entry) return entry.handle as unknown as (req: unknown, res: unknown, next: () => void) => void;
        }
    }
    throw new Error(`Middleware ${name} on ${method} ${path} not found`);
}

// ─── Shared state ─────────────────────────────────────────────────────
let mockPrisma: ReturnType<typeof createMockPrisma>;

function validRequest() {
    (validationResult as any).mockReturnValue({ isEmpty: () => true, array: () => [] });
}

function invalidRequest(errors: any[] = [{ msg: 'Invalid', path: 'title' }]) {
    (validationResult as any).mockReturnValue({ isEmpty: () => false, array: () => errors });
}

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = createMockPrisma();
    (getTenantPrisma as any).mockReturnValue(mockPrisma);
    validRequest();
});

// =====================================================================
// GET / - List work orders
// =====================================================================
describe('GET / - list work orders', () => {
    const handler = getRouteHandler(router, 'get', '/');

    it('rejects a MANAGER facility selector outside the actor active-facility scope', async () => {
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        const req = createMockReq({
            user: createMockUser({ role: 'MANAGER' as any }),
            query: { facilityId: 'facility-foreign' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toEqual({
            code: 'FACILITY_ACCESS_DENIED',
            message: 'You do not have access to this facility',
        });
        expect(mockPrisma.workOrder.findMany).not.toHaveBeenCalled();
    });

    it('falls back to safe pagination for invalid page and limit values', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.count.mockResolvedValue(0);
        const req = createMockReq({ user: createMockUser(), query: { page: '0', limit: '100000' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.workOrder.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ skip: 0, take: 100 }),
        );
        expect(res.body.pagination).toEqual(expect.objectContaining({ page: 1, limit: 100 }));
    });

    it('should return paginated work orders for admin', async () => {
        const workOrders = [buildWorkOrder(), buildWorkOrder()];
        mockPrisma.workOrder.findMany.mockResolvedValue(workOrders);
        mockPrisma.workOrder.count.mockResolvedValue(2);

        const req = createMockReq({ user: createMockUser(), query: {} });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toHaveLength(2);
        expect(res.body.pagination).toBeDefined();
        expect(res.body.pagination.total).toBe(2);
    });

    it('does not expose assignment or cost fields in requester list responses', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([buildWorkOrder({
            assignedToId: 'tech-1',
            assignedToNameSnapshot: 'Ada Tech',
            assignedTo: { id: 'tech-1', name: 'Ada Tech' },
            laborCost: 100,
            otherCost: 25,
            partsSubtotal: 50,
            totalCost: 175,
        })]);
        mockPrisma.workOrder.count.mockResolvedValue(1);
        const req = createMockReq({
            user: createMockUser({ role: UserRole.REQUESTER }),
            query: {},
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data[0]).not.toHaveProperty('assignedTo');
        expect(res.body.data[0]).not.toHaveProperty('assignedToId');
        expect(res.body.data[0]).not.toHaveProperty('assignedToNameSnapshot');
        expect(res.body.data[0]).not.toHaveProperty('laborCost');
        expect(res.body.data[0]).not.toHaveProperty('otherCost');
        expect(res.body.data[0]).not.toHaveProperty('partsSubtotal');
        expect(res.body.data[0]).not.toHaveProperty('totalCost');
    });

    it('should apply filter for TECHNICIAN role users', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.count.mockResolvedValue(0);

        const personnelUser = createMockPersonnel();
        const req = createMockReq({ user: personnelUser, query: {} });
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.workOrder.findMany.mock.calls[0][0];
        // RBAC-03: personnel see only work orders of facilities they are still assigned to (live
        // facility, same predicate as the detail route); being the assignee does not widen that
        // scope, except for a work order with no facility (REV-S-05).
        expect(callArgs.where.OR).toEqual([
            { facility: { deletedAt: null, isActive: true, assignments: { some: { userId: personnelUser.id } } } },
            { facilityId: null, assignedToId: personnelUser.id },
        ]);
    });

    describe.each(['TECHNICIAN', 'VIEWER', 'REQUESTER'] as const)('personnel visibility predicate for %s', (role) => {
        type Clause = {
            facility?: { deletedAt: null; isActive: true; assignments: { some: { userId: string } } };
            facilityId?: null;
            assignedToId?: string;
        };
        type Facility = { deletedAt: Date | null; isActive: boolean; assignedUserIds: string[] };
        type Row = { facility: Facility | null; assignedToId: string | null };

        // Evaluates exactly the clause shapes the route emits, the way the database would.
        const matches = (clause: Clause, row: Row): boolean => {
            if (clause.facility) {
                const { deletedAt, isActive, assignments } = clause.facility;
                if (!row.facility) return false;
                if (row.facility.deletedAt !== deletedAt || row.facility.isActive !== isActive) return false;
                if (!row.facility.assignedUserIds.includes(assignments.some.userId)) return false;
            }
            if ('facilityId' in clause && clause.facilityId === null && row.facility !== null) return false;
            if ('assignedToId' in clause && row.assignedToId !== clause.assignedToId) return false;
            return true;
        };

        const visibleTo = async (userId: string, row: Row): Promise<boolean> => {
            mockPrisma.workOrder.findMany.mockResolvedValue([]);
            mockPrisma.workOrder.count.mockResolvedValue(0);
            await handler(
                createMockReq({ user: createMockPersonnel({ id: userId, role }), query: {} }),
                createMockRes(),
            );
            const where = mockPrisma.workOrder.findMany.mock.calls.at(-1)![0].where as { OR: Clause[] };
            return where.OR.some((clause) => matches(clause, row));
        };

        const liveFacility = (assignedUserIds: string[]): Facility => ({ deletedAt: null, isActive: true, assignedUserIds });

        it('shows a work order of a live facility the user is assigned to', async () => {
            expect(await visibleTo('u1', { facility: liveFacility(['u1']), assignedToId: null })).toBe(true);
        });

        it('hides an assigned work order once the user lost access to its facility', async () => {
            expect(await visibleTo('u1', { facility: liveFacility(['someone-else']), assignedToId: 'u1' })).toBe(false);
        });

        it('hides an assigned work order of an inactive or deleted facility', async () => {
            const inactive = { ...liveFacility(['u1']), isActive: false };
            const deleted = { ...liveFacility(['u1']), deletedAt: new Date('2026-01-01') };
            expect(await visibleTo('u1', { facility: inactive, assignedToId: 'u1' })).toBe(false);
            expect(await visibleTo('u1', { facility: deleted, assignedToId: 'u1' })).toBe(false);
        });

        it('shows a facility-less work order to its assignee only', async () => {
            expect(await visibleTo('u1', { facility: null, assignedToId: 'u1' })).toBe(true);
            expect(await visibleTo('u1', { facility: null, assignedToId: 'u2' })).toBe(false);
            expect(await visibleTo('u1', { facility: null, assignedToId: null })).toBe(false);
        });
    });

    it('should apply query filters (status, priority, facilityId)', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.count.mockResolvedValue(0);

        const req = createMockReq({
            user: createMockUser(),
            query: { status: 'OPEN', priority: 'HIGH', facilityId: 'f1' }});
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.workOrder.findMany.mock.calls[0][0];
        expect(callArgs.where.status).toBe('OPEN');
        expect(callArgs.where.priority).toBe('HIGH');
        expect(callArgs.where.facilityId).toBe('f1');
    });

    it('should apply search filter to title, workOrderNumber, and description', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.count.mockResolvedValue(0);

        const req = createMockReq({
            user: createMockUser(),
            query: { search: 'engine' }});
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.workOrder.findMany.mock.calls[0][0];
        expect(callArgs.where.OR).toBeDefined();
        expect(callArgs.where.OR).toHaveLength(3);
    });

    it('should combine search and personnel filter using AND', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.count.mockResolvedValue(0);

        const personnelUser = createMockPersonnel();
        const req = createMockReq({
            user: personnelUser,
            query: { search: 'pump' }});
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.workOrder.findMany.mock.calls[0][0];
        expect(callArgs.where.AND).toBeDefined();
        expect(callArgs.where.AND).toHaveLength(2);
    });

    describe('quick due filters', () => {
        const NOW = new Date('2026-11-29T10:00:00.000Z');
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(NOW);
            mockPrisma.workOrder.findMany.mockResolvedValue([]);
            mockPrisma.workOrder.count.mockResolvedValue(0);
        });
        afterEach(() => vi.useRealTimers());

        it('limits overdue to open or in-progress work past its due date, on both queries, next to the status filter', async () => {
            const res = createMockRes();
            await handler(createMockReq({ user: createMockUser(), query: { due: 'overdue', status: 'OPEN', assignedToId: 'tech-1' } }), res);

            expect(res.statusCode).toBe(200);
            const where = mockPrisma.workOrder.findMany.mock.calls[0][0].where;
            expect(where.status).toBe('OPEN');
            expect(where.assignedToId).toBe('tech-1');
            expect(where.AND).toEqual([{ status: { in: ['OPEN', 'IN_PROGRESS'] }, dueDate: { lt: NOW } }]);
            expect(mockPrisma.workOrder.count).toHaveBeenCalledWith({ where });
        });

        it('limits week to unfinished work due within the next 7 days', async () => {
            await handler(createMockReq({ user: createMockUser(), query: { due: 'week' } }), createMockRes());

            const where = mockPrisma.workOrder.findMany.mock.calls[0][0].where;
            expect(where.AND).toEqual([{
                status: { notIn: ['COMPLETED', 'CANCELLED'] },
                dueDate: { gte: NOW, lte: new Date('2026-12-06T10:00:00.000Z') },
            }]);
        });

        it('keeps the personnel scope and search when a due filter is added', async () => {
            const personnelUser = createMockPersonnel();
            await handler(createMockReq({ user: personnelUser, query: { due: 'overdue', search: 'pump' } }), createMockRes());

            const where = mockPrisma.workOrder.findMany.mock.calls[0][0].where;
            expect(where.AND).toHaveLength(3);
            expect(where.AND[1].OR).toEqual(expect.arrayContaining([{ facilityId: null, assignedToId: personnelUser.id }]));
            expect(where.AND[2]).toEqual({ status: { in: ['OPEN', 'IN_PROGRESS'] }, dueDate: { lt: NOW } });
        });

        it('rejects an unknown due filter before querying', async () => {
            const res = createMockRes();
            await handler(createMockReq({ user: createMockUser(), query: { due: 'month' } }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_DUE_FILTER');
            expect(mockPrisma.workOrder.findMany).not.toHaveBeenCalled();
        });
    });

    it.each([
        ['an unknown status', { status: 'DONE' }, 'status must be one of'],
        ['an unknown type', { type: 'URGENT' }, 'type must be one of'],
        ['an unknown priority', { priority: 'low' }, 'priority must be one of'],
        ['a repeated status', { status: ['OPEN', 'DRAFT'] }, 'status must be one of'],
        ['a repeated facility', { facilityId: ['f1', 'f2'] }, 'facilityId must be a single value'],
    ])('answers 400 for %s before querying', async (_label, query, message) => {
        const res = createMockRes();
        await handler(createMockReq({ user: createMockUser(), query }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_WORK_ORDER_FILTER');
        expect(res.body.error.message).toContain(message);
        expect(mockPrisma.workOrder.findMany).not.toHaveBeenCalled();
    });

    it('still treats an empty enum filter as no filter', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.count.mockResolvedValue(0);
        const res = createMockRes();
        await handler(createMockReq({ user: createMockUser(), query: { status: '', type: 'PLANNED' } }), res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.workOrder.findMany.mock.calls[0][0].where).toMatchObject({ type: 'PLANNED' });
        expect(mockPrisma.workOrder.findMany.mock.calls[0][0].where.status).toBeUndefined();
    });

    it('should handle pagination parameters', async () => {
        mockPrisma.workOrder.findMany.mockResolvedValue([]);
        mockPrisma.workOrder.count.mockResolvedValue(50);

        const req = createMockReq({
            user: createMockUser(),
            query: { page: '3', limit: '10' }});
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.workOrder.findMany.mock.calls[0][0];
        expect(callArgs.skip).toBe(20); // (3-1) * 10
        expect(callArgs.take).toBe(10);
        expect(res.body.pagination.page).toBe(3);
        expect(res.body.pagination.pages).toBe(5);
    });

    it('should return 500 when database throws', async () => {
        mockPrisma.workOrder.findMany.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), query: {} });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to fetch work orders');
    });
});

// =====================================================================
// GET /assignable-personnel - Facility-scoped assignment candidates
// =====================================================================
describe('GET /assignable-personnel', () => {
    const handler = getRouteHandler(router, 'get', '/assignable-personnel');

    it('requires a facility before loading personnel', async () => {
        const req = createMockReq({ user: createMockUser(), query: {} });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('FACILITY_REQUIRED');
        expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
    });

    it('lists active admins, managers and technicians who can work in the selected facility', async () => {
        const facilityId = 'facility-1';
        const personnel = [{ id: 'tech-1', name: 'Ada Tech', rank: { name: 'Senior' } }];
        mockPrisma.facility.findFirst.mockResolvedValue({ id: facilityId });
        mockPrisma.user.findMany.mockResolvedValue(personnel);
        const req = createMockReq({ user: createMockUser(), query: { facilityId } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual(personnel);
        expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
            where: {
                role: { in: ['ADMIN', 'MANAGER', 'TECHNICIAN'] },
                isActive: true,
                status: 'APPROVED',
                deletedAt: null,
                // An ADMIN reaches every facility without an assignment row; others need one.
                OR: [
                    { role: 'ADMIN' },
                    { facilityAssignments: { some: { facilityId, companyId: 'company-1' } } }
                ]
            },
            select: {
                id: true,
                name: true,
                rank: { select: { name: true } }
            },
            orderBy: { name: 'asc' }
        });
    });

    it('rejects a facility outside the caller access scope', async () => {
        const req = createMockReq({
            user: createMockPersonnel(),
            query: { facilityId: 'facility-outside-scope' }
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_FORBIDDEN');
        expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
    });
});

// =====================================================================
// GET /technician-suggestions - Facility-scoped suggestions
// =====================================================================
describe('GET /technician-suggestions', () => {
    const handler = getRouteHandler(router, 'get', '/technician-suggestions');

    it('requires a facility even when another suggestion filter is supplied', async () => {
        const req = createMockReq({ user: createMockUser(), query: { partId: 'part-1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('FACILITY_REQUIRED');
        expect(getTechnicianSuggestions).not.toHaveBeenCalled();
    });

    it('passes the authorized facility into suggestion scoring', async () => {
        mockPrisma.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        (getTechnicianSuggestions as any).mockResolvedValue([]);
        const req = createMockReq({
            user: createMockUser(),
            query: { facilityId: 'facility-1', systemId: 'system-1', limit: '2' }
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(getTechnicianSuggestions).toHaveBeenCalledWith(mockPrisma, 'company-1', {
            facilityId: 'facility-1',
            systemId: 'system-1',
            partId: undefined,
            limit: 2
        });
    });
});

describe('GET /technician-suggestions - role guard', () => {
    it('blocks REQUESTER before technician data is loaded', () => {
        const roleGuard = getRouteMiddleware(router, 'get', '/technician-suggestions', 1);
        const req = createMockReq({ user: createMockUser({ role: UserRole.REQUESTER }) });
        const res = createMockRes();
        const next = vi.fn();

        roleGuard(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(next).not.toHaveBeenCalled();
    });
});

// =====================================================================
// GET /repeat-check - Facility-scoped repeat issue alert
// =====================================================================
describe('GET /repeat-check', () => {
    const handler = getRouteHandler(router, 'get', '/repeat-check');

    it('rejects a part in a facility outside the caller scope', async () => {
        mockPrisma.part.findFirst.mockResolvedValue({ system: { facilityId: 'facility-foreign' } });
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue(null);
        const req = createMockReq({
            user: createMockPersonnel(),
            query: { partId: 'part-foreign', title: 'Pump leak' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_FORBIDDEN');
        expect(findRepeatIssueAlert).not.toHaveBeenCalled();
    });

    it('returns the alert for a part in an accessible facility', async () => {
        mockPrisma.part.findFirst.mockResolvedValue({ system: { facilityId: 'facility-1' } });
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        vi.mocked(findRepeatIssueAlert).mockResolvedValue({ hasRepeat: false, count: 0 } as never);
        const req = createMockReq({
            user: createMockPersonnel(),
            query: { partId: 'part-1', title: 'Pump leak' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(findRepeatIssueAlert).toHaveBeenCalledWith(mockPrisma, 'company-1', 'part-1', 'Pump leak', 90);
    });
});

// =====================================================================
// GET /:id - Get single work order
// =====================================================================
describe('GET /:id - get work order detail', () => {
    const handler = getRouteHandler(router, 'get', '/:id');

    it('should return work order with full details', async () => {
        const wo = buildWorkOrder({
            id: 'wo-1',
            checklist: [],
            documents: [],
            stockMovements: []});
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);

        const req = createMockReq({ user: createMockUser(), params: { id: 'wo-1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual(wo);
    });

    it('never exposes nested document storage keys in work-order detail', async () => {
        const wo = buildWorkOrder({
            id: 'wo-1',
            checklist: [],
            documents: [{
                id: 'doc-1',
                fileName: 'service-report.pdf',
                filePath: 'tenant/documents/private-storage-key.pdf',
                fileSize: 123,
                createdAt: new Date(),
            }],
            stockMovements: [],
        });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);

        const req = createMockReq({ user: createMockUser(), params: { id: 'wo-1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.documents[0]).not.toHaveProperty('filePath');
        expect(JSON.stringify(res.body)).not.toContain('private-storage-key');
        const query = mockPrisma.workOrder.findFirst.mock.calls[0][0];
        expect(query.include.documents.select).not.toHaveProperty('filePath');
    });

    it('REV-S-05: shows the assignee a work order that has no facility, without a facility lookup', async () => {
        const personnel = createMockPersonnel({ id: 'tech-1' });
        const wo = buildWorkOrder({
            id: 'wo-1', facilityId: null, assignedToId: 'tech-1', checklist: [], documents: [], stockMovements: [],
        });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await handler(createMockReq({ user: personnel, params: { id: 'wo-1' } }), res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.facilityAssignment.findFirst).not.toHaveBeenCalled();
    });

    it('REV-S-05: still refuses a work order with no facility that is assigned to someone else', async () => {
        const personnel = createMockPersonnel({ id: 'tech-1' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            id: 'wo-1', facilityId: null, assignedToId: 'tech-2', checklist: [], documents: [], stockMovements: [],
        }));
        const res = createMockRes();

        await handler(createMockReq({ user: personnel, params: { id: 'wo-1' } }), res);

        expect(res.statusCode).toBe(403);
    });

    it('REV-S-05: detail checks the same live-facility predicate the list filters on', async () => {
        const personnel = createMockPersonnel({ id: 'tech-1' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            id: 'wo-1', facilityId: 'facility-1', assignedToId: 'tech-1', checklist: [], documents: [], stockMovements: [],
        }));
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue(null);

        await handler(createMockReq({ user: personnel, params: { id: 'wo-1' } }), createMockRes());

        expect(mockPrisma.facilityAssignment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                userId: 'tech-1',
                facilityId: 'facility-1',
                facility: { deletedAt: null, isActive: true },
            }),
        }));
    });

    it('shows the assignee a facility work order while their facility assignment is live', async () => {
        const personnel = createMockPersonnel({ id: 'tech-1' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            id: 'wo-1', facilityId: 'facility-1', assignedToId: 'tech-1', checklist: [], documents: [], stockMovements: [],
        }));
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        const res = createMockRes();

        await handler(createMockReq({ user: personnel, params: { id: 'wo-1' } }), res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.id).toBe('wo-1');
    });

    it('RBAC-03: denies the assignee a work order once their facility assignment is gone', async () => {
        const personnel = createMockPersonnel({ id: 'tech-1' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            id: 'wo-1', facilityId: 'facility-1', assignedToId: 'tech-1', checklist: [], documents: [], stockMovements: [],
        }));
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await handler(createMockReq({ user: personnel, params: { id: 'wo-1' } }), res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('WORK_ORDER_FORBIDDEN');
        expect(JSON.stringify(res.body)).not.toContain('wo-1');
    });

    it('does not expose assignment or cost fields in requester detail responses', async () => {
        const wo = buildWorkOrder({
            id: 'wo-1',
            facilityId: 'facility-1',
            assignedToId: 'tech-1',
            assignedToNameSnapshot: 'Ada Tech',
            assignedTo: { id: 'tech-1', name: 'Ada Tech' },
            laborCost: 100,
            otherCost: 25,
            partsSubtotal: 50,
            totalCost: 175,
            checklist: [],
            documents: [],
            stockMovements: [],
        });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
        const req = createMockReq({
            user: createMockUser({ role: UserRole.REQUESTER }),
            params: { id: 'wo-1' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).not.toHaveProperty('assignedTo');
        expect(res.body.data).not.toHaveProperty('assignedToId');
        expect(res.body.data).not.toHaveProperty('assignedToNameSnapshot');
        expect(res.body.data).not.toHaveProperty('laborCost');
        expect(res.body.data).not.toHaveProperty('otherCost');
        expect(res.body.data).not.toHaveProperty('partsSubtotal');
        expect(res.body.data).not.toHaveProperty('totalCost');
    });

    it('hides who completed or performed work from requesters but not from viewers', async () => {
        const wo = () => buildWorkOrder({
            id: 'wo-1',
            facilityId: 'facility-1',
            completedById: 'tech-1',
            completedByNameSnapshot: 'Ada Tech',
            completedBy: { id: 'tech-1', name: 'Ada Tech' },
            checklist: [{ id: 'c-1', isCompleted: true, completedById: 'tech-1', completedBy: { id: 'tech-1', name: 'Ada Tech' } }],
            documents: [],
            stockMovements: [{ id: 'm-1', performedById: 'tech-1', performedBy: { id: 'tech-1', name: 'Ada Tech' } }],
        });
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });

        mockPrisma.workOrder.findFirst.mockResolvedValue(wo());
        const requesterRes = createMockRes();
        await handler(createMockReq({ user: createMockUser({ role: UserRole.REQUESTER }), params: { id: 'wo-1' } }), requesterRes);
        expect(requesterRes.statusCode).toBe(200);
        expect(JSON.stringify(requesterRes.body)).not.toContain('Ada Tech');
        expect(JSON.stringify(requesterRes.body)).not.toContain('tech-1');
        expect(requesterRes.body.data.checklist[0].isCompleted).toBe(true);

        mockPrisma.workOrder.findFirst.mockResolvedValue(wo());
        const viewerRes = createMockRes();
        await handler(createMockReq({ user: createMockUser({ role: UserRole.VIEWER }), params: { id: 'wo-1' } }), viewerRes);
        expect(viewerRes.body.data.completedBy).toEqual({ id: 'tech-1', name: 'Ada Tech' });
        expect(viewerRes.body.data.checklist[0].completedBy).toEqual({ id: 'tech-1', name: 'Ada Tech' });
    });

    it('should return 404 when work order not found', async () => {
        mockPrisma.workOrder.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'non-existent' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('WORK_ORDER_NOT_FOUND');
        expect(res.body.error.message).toBe('Work order not found');
    });

    it('should return 500 when database throws', async () => {
        mockPrisma.workOrder.findFirst.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), params: { id: 'wo-1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('WORK_ORDER_FETCH_FAILED');
        expect(res.body.error.message).toBe('Failed to fetch work order');
    });
});

// =====================================================================
// POST / - Create work order
// =====================================================================
describe('POST / - create work order', () => {
    const handler = getRouteHandler(router, 'post', '/');

    it('blocks VIEWER before permission middleware even if a rank grants create', () => {
        const roleGuard = getRouteMiddleware(router, 'post', '/', 1);
        const req = createMockReq({
            user: {
                ...createMockUser(),
                role: 'VIEWER',
                rank: { permissions: ['WORK_ORDER_CREATE'] },
            } as any,
        });
        const res = createMockRes();
        const next = vi.fn();

        roleGuard(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
        expect(next).not.toHaveBeenCalled();
    });

    it('should create a work order successfully', async () => {
        const wo = buildWorkOrder({ id: 'new-wo', title: 'Fix pump' });
        (createWorkOrder as any).mockResolvedValue(wo);

        const req = createMockReq({
            user: createMockUser(),
            body: { title: 'Fix pump', facilityId: 'f1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual(wo);
        expect(createWorkOrder).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['assigns a new order to themselves', 'user-2', 201],
        ['assigns a new order to someone else', 'tech-9', 403],
    ])('a create-only technician who %s', async (_label, assignedToId, status) => {
        vi.mocked(createWorkOrder).mockResolvedValue(buildWorkOrder({ id: 'new-wo' }) as never);
        const createOnly = createMockPersonnel({ rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_CREATE'] } });
        const res = createMockRes();
        await handler(createMockReq({ user: createOnly, body: { title: 'Fix pump', facilityId: 'f1', assignedToId } }), res);

        expect(res.statusCode).toBe(status);
        if (status === 403) {
            expect(res.body.error.code).toBe('WORK_ORDER_ASSIGN_FORBIDDEN');
            expect(createWorkOrder).not.toHaveBeenCalled();
        }
    });

    it('lets a work-order manager assign anyone at creation', async () => {
        vi.mocked(createWorkOrder).mockResolvedValue(buildWorkOrder({ id: 'new-wo' }) as never);
        const manager = createMockPersonnel({ rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_MANAGE'] } });
        const res = createMockRes();
        await handler(createMockReq({ user: manager, body: { title: 'Fix pump', facilityId: 'f1', assignedToId: 'tech-9' } }), res);
        expect(res.statusCode).toBe(201);
    });

    it('should return 400 when validation fails', async () => {
        invalidRequest([{ msg: 'title required', path: 'title' }]);

        const req = createMockReq({ user: createMockUser(), body: {} });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Validation failed');
    });

    it('should check for repeat issues on corrective orders', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', type: 'CORRECTIVE' });
        (createWorkOrder as any).mockResolvedValue(wo);
        (findRepeatIssueAlert as any).mockResolvedValue({ isRepeat: true, count: 3 });

        const req = createMockReq({
            user: createMockUser(),
            body: { title: 'Fix pump', partId: 'p1', type: 'CORRECTIVE' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(res.body.repeatIssueAlert).toEqual({ isRepeat: true, count: 3 });
    });

    it('should handle OptimisticLockError from service', async () => {
        (createWorkOrder as any).mockRejectedValue(new OptimisticLockError());

        const req = createMockReq({
            user: createMockUser(),
            body: { title: 'Fix pump' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(409);
    });

    it('should handle InvalidStatusTransitionError from service', async () => {
        (createWorkOrder as any).mockRejectedValue(new InvalidStatusTransitionError('DRAFT', 'COMPLETED'));

        const req = createMockReq({
            user: createMockUser(),
            body: { title: 'Fix pump' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });

    it('should handle BusinessRuleError with "not found" message as 404', async () => {
        (createWorkOrder as any).mockRejectedValue(new BusinessRuleError('Work order not found'));

        const req = createMockReq({
            user: createMockUser(),
            body: { title: 'Fix pump' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
    });

    it('should handle BusinessRuleError with "Cannot" message as 400', async () => {
        (createWorkOrder as any).mockRejectedValue(new BusinessRuleError('Cannot assign to inactive user'));

        const req = createMockReq({
            user: createMockUser(),
            body: { title: 'Fix pump' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });

    it('should handle generic errors as 500', async () => {
        (createWorkOrder as any).mockRejectedValue(new Error('Unexpected'));

        const req = createMockReq({
            user: createMockUser(),
            body: { title: 'Fix pump' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to create work order');
    });

    describe('client-supplied id (TEN-07)', () => {
        const CLIENT_ID = '3f2b8c1e-9a4d-4e7b-8c55-0d1f6a7b9e21';
        const idGuard = getRouteStackHandle(router, 'post', '/', 'validateClientWorkOrderId');

        const runGuard = (body: unknown) => {
            const res = createMockRes();
            const next = vi.fn();
            idGuard(createMockReq({ user: createMockUser(), body }), res, next);
            return { res, next };
        };

        it('lets a request without an id through to the generated-id path', () => {
            const { res, next } = runGuard({ title: 'Fix pump' });
            expect(next).toHaveBeenCalledOnce();
            expect(res.body).toBeNull();
        });

        it('lets a UUID (any case) through', () => {
            expect(runGuard({ id: CLIENT_ID }).next).toHaveBeenCalledOnce();
            expect(runGuard({ id: CLIENT_ID.toUpperCase() }).next).toHaveBeenCalledOnce();
        });

        it.each([
            ['a non-UUID string', 'not-a-uuid'],
            ['an empty string', ''],
            ['null', null],
            ['a number', 42],
            ['an object', { $ne: null }],
            ['a UUID with trailing garbage', `${CLIENT_ID}x`],
        ])('rejects %s with 400 before anything is created', (_label, id) => {
            const { res, next } = runGuard({ id });
            expect(next).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                success: false,
                error: 'Validation failed',
                details: [{ msg: 'id must be a valid UUID', path: 'id', location: 'body' }],
            });
            expect(createWorkOrder).not.toHaveBeenCalled();
        });

        it('answers a primary-key collision with 409 and a body that does not say which tenant owns the id', async () => {
            const bodies: unknown[] = [];
            // Array target (driver adapter) and constraint-name target (native engine) of the same collision.
            for (const target of [['id'], 'work_orders_pkey']) {
                vi.mocked(createWorkOrder).mockRejectedValueOnce(
                    Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target } }),
                );
                const res = createMockRes();
                await handler(createMockReq({ user: createMockUser(), body: { id: CLIENT_ID, title: 'Fix pump' } }), res);
                expect(res.statusCode).toBe(409);
                bodies.push(res.body);
            }
            expect(bodies[0]).toEqual({
                error: { code: 'WORK_ORDER_ID_CONFLICT', message: 'Work order id is not available' },
            });
            expect(bodies[1]).toEqual(bodies[0]);
        });

        it('does not report other unique violations (for example the work order number) as an id conflict', async () => {
            for (const target of [['companyId', 'workOrderNumber'], ['id', 'companyId'], undefined]) {
                vi.mocked(createWorkOrder).mockRejectedValueOnce(
                    Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target } }),
                );
                const res = createMockRes();
                await handler(createMockReq({ user: createMockUser(), body: { id: CLIENT_ID, title: 'Fix pump' } }), res);
                expect(res.statusCode).toBe(500);
                expect(res.body.error).toBe('Failed to create work order');
            }
        });

        it('does not treat a non-P2002 error as an id conflict', async () => {
            vi.mocked(createWorkOrder).mockRejectedValueOnce(
                Object.assign(new Error('boom'), { code: 'P2003', meta: { target: ['id'] } }),
            );
            const res = createMockRes();
            await handler(createMockReq({ user: createMockUser(), body: { id: CLIENT_ID, title: 'Fix pump' } }), res);
            expect(res.statusCode).toBe(500);
        });
    });
});

// =====================================================================
// PUT /:id - Update work order
// =====================================================================
describe('PUT /:id - update work order', () => {
    const handler = getRouteHandler(router, 'put', '/:id');

    it('blocks a technician from mutating a work order in another facility', async () => {
        const accessGuard = getRouteMiddleware(router, 'put', '/:id', 2);
        const personnel = createMockPersonnel();
        mockPrisma.workOrder.findFirst.mockResolvedValue(buildWorkOrder({
            id: 'wo-foreign',
            facilityId: 'facility-foreign',
        }));
        mockPrisma.facilityAssignment.findFirst.mockResolvedValue(null);
        const req = createMockReq({ user: personnel, params: { id: 'wo-foreign' } });
        const res = createMockRes();
        const next = vi.fn();

        await accessGuard(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('WORK_ORDER_FORBIDDEN');
        expect(next).not.toHaveBeenCalled();
    });

    it.each([
        ['a create-only technician, limited to own orders', createMockPersonnel({ rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_CREATE'] } }), true],
        ['a work-order manager', createMockPersonnel({ rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_MANAGE'] } }), false],
        ['an admin', createMockUser(), false],
    ])('passes the edit scope for %s', async (_label, user, ownOnly) => {
        vi.mocked(updateWorkOrder).mockResolvedValue(buildWorkOrder({ id: 'wo-1' }) as never);
        await handler(createMockReq({ user, params: { id: 'wo-1' }, body: { title: 'T', version: 1 } }), createMockRes());
        expect(updateWorkOrder).toHaveBeenCalledWith(mockPrisma, 'wo-1', { title: 'T', version: 1 }, user, { ownOnly });
    });

    it('answers 403 WORK_ORDER_EDIT_FORBIDDEN when a create-only editor edits an order that is not theirs', async () => {
        vi.mocked(updateWorkOrder).mockRejectedValue(Object.assign(
            new WorkOrderAuthorizationError('Only its creator, its assignee or a work-order manager may edit this work order'),
            { code: 'WORK_ORDER_EDIT_FORBIDDEN' },
        ));
        const res = createMockRes();
        await handler(createMockReq({ user: createMockUser(), params: { id: 'wo-1' }, body: { title: 'T', version: 1 } }), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('WORK_ORDER_EDIT_FORBIDDEN');
    });

    it('answers a coded 400 when a planned order would move to another part', async () => {
        vi.mocked(updateWorkOrder).mockRejectedValue(new WorkOrderPlannedEquipmentLockedError());
        const res = createMockRes();
        await handler(createMockReq({ user: createMockUser(), params: { id: 'wo-1' }, body: { partId: 'p2', version: 1 } }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('WORK_ORDER_PLANNED_EQUIPMENT_LOCKED');
    });

    it('should update work order successfully', async () => {
        const updated = buildWorkOrder({ id: 'wo-1', title: 'Updated' });
        (updateWorkOrder as any).mockResolvedValue(updated);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { title: 'Updated', version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual(updated);
    });

    it('rejects an assignee change from a rank with only WORK_ORDER_CREATE', async () => {
        const personnel = createMockPersonnel({
            rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_CREATE'] },
        });
        const req = createMockReq({
            user: personnel,
            params: { id: 'wo-1' },
            body: { assignedToId: personnel.id, version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('WORK_ORDER_ASSIGN_FORBIDDEN');
        expect(updateWorkOrder).not.toHaveBeenCalled();
    });

    it('rejects an explicit unassign from a rank with only WORK_ORDER_CREATE', async () => {
        const personnel = createMockPersonnel({
            rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_CREATE'] },
        });
        const req = createMockReq({
            user: personnel,
            params: { id: 'wo-1' },
            body: { assignedToId: null, version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(updateWorkOrder).not.toHaveBeenCalled();
    });

    it('allows a create-only rank to edit other fields and a MANAGE rank to reassign', async () => {
        vi.mocked(updateWorkOrder).mockResolvedValue(buildWorkOrder({ id: 'wo-1' }) as never);
        const createOnly = createMockPersonnel({
            rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_CREATE'] },
        });
        const manager = createMockPersonnel({
            rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_MANAGE'] },
        });

        const editRes = createMockRes();
        await handler(createMockReq({ user: createOnly, params: { id: 'wo-1' }, body: { title: 'x', version: 0 } }), editRes);
        const assignRes = createMockRes();
        await handler(createMockReq({ user: manager, params: { id: 'wo-1' }, body: { assignedToId: 'tech-9', version: 0 } }), assignRes);

        expect(editRes.statusCode).toBe(200);
        expect(assignRes.statusCode).toBe(200);
        expect(updateWorkOrder).toHaveBeenCalledTimes(2);
    });

    it('should return 400 on validation failure', async () => {
        invalidRequest();

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: {}});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });

    it('should handle OptimisticLockError as 409', async () => {
        (updateWorkOrder as any).mockRejectedValue(new OptimisticLockError());

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { title: 'Updated', version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(409);
    });
});

// =====================================================================
// PATCH /:id/status - Change work order status
// =====================================================================
describe('PATCH /:id/status - change status', () => {
    const handler = getRouteHandler(router, 'patch', '/:id/status');

    it('should change status successfully', async () => {
        const updated = buildWorkOrder({ id: 'wo-1', status: 'OPEN' });
        (changeWorkOrderStatus as any).mockResolvedValue(updated);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { status: 'OPEN', version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('OPEN');
        expect(changeWorkOrderStatus).toHaveBeenCalledWith(
            mockPrisma, 'wo-1', 'OPEN', 0, expect.any(Object),
        );
    });

    it('should return 400 on validation failure', async () => {
        invalidRequest([{ msg: 'status required', path: 'status' }]);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: {}});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });

    it('should handle InvalidStatusTransitionError as 400', async () => {
        (changeWorkOrderStatus as any).mockRejectedValue(new InvalidStatusTransitionError('DRAFT', 'COMPLETED'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { status: 'COMPLETED', version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });

    it('should default version to 0 when not provided', async () => {
        const updated = buildWorkOrder({ id: 'wo-1', status: 'OPEN' });
        (changeWorkOrderStatus as any).mockResolvedValue(updated);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { status: 'OPEN' }});
        const res = createMockRes();

        await handler(req, res);

        expect(changeWorkOrderStatus).toHaveBeenCalledWith(
            mockPrisma, 'wo-1', 'OPEN', 0, expect.any(Object),
        );
    });
});

// =====================================================================
// POST /:id/complete - Complete work order
// =====================================================================
describe('POST /:id/complete - complete work order', () => {
    const handler = getRouteHandler(router, 'post', '/:id/complete');

    it('should complete work order successfully', async () => {
        const completed = buildWorkOrder({ id: 'wo-1', status: 'COMPLETED' });
        (completeWorkOrder as any).mockResolvedValue(completed);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { workDescription: 'Replaced pump', actualHours: 3, version: 1 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('COMPLETED');
        expect(completeWorkOrder).toHaveBeenCalledWith(
            mockPrisma, 'wo-1', req.body, expect.any(Object),
        );
    });

    it('rejects an invalid completion body before calling the service', async () => {
        invalidRequest([{ msg: 'version is required for optimistic locking', path: 'version' }]);
        const req = createMockReq({ user: createMockUser(), params: { id: 'wo-1' }, body: {} });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(completeWorkOrder).not.toHaveBeenCalled();
    });

    it('should handle BusinessRuleError as appropriate status', async () => {
        (completeWorkOrder as any).mockRejectedValue(
            new BusinessRuleError('Cannot complete: checklist items incomplete'),
        );

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { version: 1 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });

    it.each([
        'Complete every checklist item before completing the work order',
        'Stop every active timer before completing the work order',
    ])('keeps the completion error code for "%s" so the web can translate it', async (message) => {
        vi.mocked(completeWorkOrder).mockRejectedValue(new WorkOrderCompletionRequiredError(message));
        const req = createMockReq({ user: createMockUser(), params: { id: 'wo-1' }, body: { version: 1 } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(422);
        expect(res.body.error).toEqual({ code: 'WORK_ORDER_COMPLETION_REQUIRED', message });
    });
});

// =====================================================================
// PATCH /:id/assign - Assign work order
// =====================================================================
describe('PATCH /:id/assign - assign work order', () => {
    const handler = getRouteHandler(router, 'patch', '/:id/assign');

    it('should assign technician successfully', async () => {
        const assigned = buildWorkOrder({ id: 'wo-1', assignedToId: 'tech-1' });
        (assignWorkOrder as any).mockResolvedValue(assigned);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { assignedToId: 'tech-1', version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.assignedToId).toBe('tech-1');
        expect(assignWorkOrder).toHaveBeenCalledWith(
            mockPrisma, 'wo-1', 'tech-1', 0, expect.any(Object), { selfClaim: false },
        );
    });

    describe('take this job', () => {
        const ranked = () => createMockPersonnel({ rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_CREATE'] } });

        it('lets a technician whose rank may create work orders take the job through the self-claim branch', async () => {
            vi.mocked(assignWorkOrder).mockResolvedValue(buildWorkOrder({ id: 'wo-1', assignedToId: 'user-2' }) as never);
            const user = ranked();
            const res = createMockRes();
            await handler(createMockReq({ user, params: { id: 'wo-1' }, body: { assignedToId: 'user-2', version: 3 } }), res);

            expect(res.statusCode).toBe(200);
            expect(assignWorkOrder).toHaveBeenCalledWith(mockPrisma, 'wo-1', 'user-2', 3, user, { selfClaim: true });
        });

        it.each([
            ['assigns someone else', ranked(), 'tech-9', 'WORK_ORDER_ASSIGN_FORBIDDEN'],
            ['has no rank', createMockPersonnel({ rank: null }), 'user-2', 'NO_OPERATIONAL_RANK'],
            ['has a view-only rank', createMockPersonnel(), 'user-2', 'INSUFFICIENT_PERMISSION'],
        ])('refuses a technician who %s', async (_label, user, assignedToId, code) => {
            const res = createMockRes();
            await handler(createMockReq({ user, params: { id: 'wo-1' }, body: { assignedToId, version: 3 } }), res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe(code);
            expect(assignWorkOrder).not.toHaveBeenCalled();
        });

        it('answers a coded 409 when someone else got there first', async () => {
            vi.mocked(assignWorkOrder).mockRejectedValue(new WorkOrderClaimError('WORK_ORDER_ALREADY_TAKEN'));
            const res = createMockRes();
            await handler(createMockReq({ user: ranked(), params: { id: 'wo-1' }, body: { assignedToId: 'user-2', version: 3 } }), res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('WORK_ORDER_ALREADY_TAKEN');
        });
    });

    it('rejects a missing assignee instead of silently unassigning', async () => {
        invalidRequest([{ msg: 'assignedToId is required', path: 'assignedToId' }]);
        const req = createMockReq({ user: createMockUser(), params: { id: 'wo-1' }, body: { version: 0 } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(assignWorkOrder).not.toHaveBeenCalled();
    });

    it('should handle service error during assignment', async () => {
        (assignWorkOrder as any).mockRejectedValue(new Error('DB failure'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { assignedToId: 'tech-1', version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to assign work order');
    });
});

// =====================================================================
// PATCH /:id/waiting-reason - Set/clear waiting reason
// =====================================================================
describe('PATCH /:id/waiting-reason - set waiting reason', () => {
    const handler = getRouteHandler(router, 'patch', '/:id/waiting-reason');

    it('should set waiting reason when user is assignee', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', assignedToId: 'user-1' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        (updateWaitingReason as any).mockResolvedValue({ ...wo, waitingReason: 'PARTS' });

        const req = createMockReq({
            user: createMockUser({ id: 'user-1' }),
            params: { id: 'wo-1' },
            body: { waitingReason: 'PARTS' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
    });

    it('should set waiting reason when user is admin', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', assignedToId: 'other-user' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        (updateWaitingReason as any).mockResolvedValue({ ...wo, waitingReason: 'APPROVAL' });

        const req = createMockReq({
            user: createMockUser({ id: 'admin-1', role: 'ADMIN' as any }),
            params: { id: 'wo-1' },
            body: { waitingReason: 'APPROVAL' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
    });

    it('should return 403 when non-assignee personnel tries to set waiting reason', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', assignedToId: 'other-user' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);

        const req = createMockReq({
            user: createMockPersonnel({ id: 'not-assignee' }),
            params: { id: 'wo-1' },
            body: { waitingReason: 'PARTS' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('WORK_ORDER_WAITING_FORBIDDEN');
        expect(res.body.error.message).toBe('Only the assignee or a work-order manager can set the waiting reason');
    });

    it.each([
        ['a work-order manager', createMockPersonnel({ id: 'mgr-1', rank: { ...createMockPersonnel().rank!, permissions: ['WORK_ORDER_MANAGE'] } })],
        ['a super admin', createMockUser({ id: 'root-1', role: 'SUPER_ADMIN' as never })],
    ])('lets %s set the waiting reason of an order assigned to someone else', async (_label, user) => {
        const wo = buildWorkOrder({ id: 'wo-1', assignedToId: 'other-user' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        vi.mocked(updateWaitingReason).mockResolvedValue({ ...wo, waitReasonCode: 'WAITING_PART' } as never);
        const res = createMockRes();
        await handler(createMockReq({ user, params: { id: 'wo-1' }, body: { waitReasonCode: 'WAITING_PART' } }), res);
        expect(res.statusCode).toBe(200);
    });

    it('should return 404 when work order not found', async () => {
        mockPrisma.workOrder.findFirst.mockResolvedValue(null);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'non-existent' },
            body: { waitingReason: 'PARTS' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('WORK_ORDER_NOT_FOUND');
        expect(res.body.error.message).toBe('Work order not found');
    });

    it('should return 400 when validation fails', async () => {
        invalidRequest([{ msg: 'waitingReason invalid', path: 'waitingReason' }]);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: {}});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });
});

// =====================================================================
// POST /:id/checklist - Add checklist item
// =====================================================================
describe('POST /:id/checklist - add checklist item', () => {
    const handler = getRouteHandler(router, 'post', '/:id/checklist');

    it('should add checklist item successfully', async () => {
        const newItem = { id: 'cl-1', description: 'Check valve', sortOrder: 4, isCompleted: false };
        vi.mocked(addWorkOrderChecklistItem).mockResolvedValue(newItem as never);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { description: 'Check valve' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(res.body.data).toEqual(newItem);
        expect(addWorkOrderChecklistItem).toHaveBeenCalledWith(
            mockPrisma,
            'wo-1',
            'Check valve',
            expect.any(Object),
        );
    });

    it('should start sort order at 1 when no existing items', async () => {
        vi.mocked(addWorkOrderChecklistItem).mockResolvedValue({ id: 'cl-1', sortOrder: 1 } as never);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { description: 'First item' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.body.data.sortOrder).toBe(1);
    });

    it('should return 404 when work order not found', async () => {
        vi.mocked(addWorkOrderChecklistItem).mockRejectedValue(new BusinessRuleError('Work order not found'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'non-existent' },
            body: { description: 'Item' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
    });

    it('should return 400 when validation fails', async () => {
        invalidRequest();

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: {}});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });
});

// =====================================================================
// PATCH /:id/checklist/:checklistId - Toggle checklist item
// =====================================================================
describe('PATCH /:id/checklist/:checklistId - toggle checklist item', () => {
    const handler = getRouteHandler(router, 'patch', '/:id/checklist/:checklistId');

    it('should toggle item from incomplete to complete', async () => {
        const item = { id: 'cl-1', workOrderId: 'wo-1', isCompleted: false, completedById: null };
        vi.mocked(toggleWorkOrderChecklistItem).mockResolvedValue({
            ...item,
            isCompleted: true,
            completedById: 'user-1',
        } as never);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1', checklistId: 'cl-1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.isCompleted).toBe(true);
        expect(res.body.data.completedById).toBe('user-1');
    });

    it('should toggle item from complete to incomplete', async () => {
        const item = { id: 'cl-1', workOrderId: 'wo-1', isCompleted: true, completedById: 'user-1' };
        vi.mocked(toggleWorkOrderChecklistItem).mockResolvedValue({
            ...item,
            isCompleted: false,
            completedById: null,
        } as never);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1', checklistId: 'cl-1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.isCompleted).toBe(false);
        expect(res.body.data.completedById).toBeNull();
    });

    it('should return 404 when work order not found', async () => {
        vi.mocked(toggleWorkOrderChecklistItem).mockRejectedValue(new BusinessRuleError('Work order not found'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1', checklistId: 'cl-1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({ code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' });
    });

    it('should return 404 when checklist item not found', async () => {
        vi.mocked(toggleWorkOrderChecklistItem).mockRejectedValue(new BusinessRuleError('Checklist item not found'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1', checklistId: 'non-existent' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'Checklist item not found' });
    });

    it.each([
        [new OptimisticLockError(), 409, 'OPTIMISTIC_LOCK'],
        [new InvalidStatusTransitionError('OPEN', 'COMPLETED'), 400, 'INVALID_STATUS_TRANSITION'],
        [new BusinessRuleError('Cannot modify checklist on completed or cancelled work order'), 400, 'WORK_ORDER_CLOSED'],
        [new BusinessRuleError('Part must belong to the selected system'), 400, 'WORK_ORDER_EQUIPMENT_MISMATCH'],
        [new BusinessRuleError('Assignee must be active and assigned to the selected facility'), 400, 'WORK_ORDER_ASSIGNEE_INVALID'],
        [new BusinessRuleError('Work order must be IN_PROGRESS to complete'), 400, 'WORK_ORDER_NOT_IN_PROGRESS'],
        [new BusinessRuleError('Cannot record a running-hours reading (5) below the current counter (9)'), 400, 'RUNNING_HOURS_BELOW_CURRENT'],
        [new BusinessRuleError('Some other refusal must be shown'), 400, 'BUSINESS_RULE'],
        [new BusinessRuleError('Facility access denied'), 422, 'FACILITY_ACCESS_DENIED'],
        [new BusinessRuleError('Select a facility before assigning a technician'), 422, 'FACILITY_REQUIRED'],
        [new BusinessRuleError('Something unexpected'), 422, 'BUSINESS_RULE'],
        [new BusinessRuleError('Part not found'), 404, 'PART_NOT_FOUND'],
    ])('answers %s with status %i and code %s, keeping the English message', async (error, status, code) => {
        vi.mocked(toggleWorkOrderChecklistItem).mockRejectedValue(error);
        const req = createMockReq({ user: createMockUser(), params: { id: 'wo-1', checklistId: 'cl-1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(status);
        expect(res.body.error).toEqual({ code, message: (error as Error).message });
    });
});

describe('DELETE /:id/checklist/:checklistId - delete checklist item', () => {
    const handler = getRouteHandler(router, 'delete', '/:id/checklist/:checklistId');

    it('binds the child item to the authorized parent work order', async () => {
        vi.mocked(deleteWorkOrderChecklistItem).mockResolvedValue({ count: 1 } as never);
        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1', checklistId: 'cl-1' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(deleteWorkOrderChecklistItem).toHaveBeenCalledWith(
            mockPrisma,
            'wo-1',
            'cl-1',
            expect.any(Object),
        );
        expect(res.statusCode).toBe(200);
    });

    it('does not delete a checklist item from another work order', async () => {
        vi.mocked(deleteWorkOrderChecklistItem).mockRejectedValue(new BusinessRuleError('Checklist item not found'));
        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1', checklistId: 'cl-from-other-wo' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'Checklist item not found' });
    });
});

// =====================================================================
// DELETE /:id - Soft delete work order
// =====================================================================
describe('DELETE /:id - soft delete work order', () => {
    const handler = getRouteHandler(router, 'delete', '/:id');

    it('should soft delete work order successfully', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', status: 'DRAFT' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        mockPrisma.workOrder.updateMany.mockResolvedValue({ count: 1 });

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.message).toBe('Work order deleted');
    });

    it('should return 404 when work order not found', async () => {
        mockPrisma.workOrder.findFirst.mockResolvedValue(null);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'non-existent' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
    });

    it('should return 400 when trying to delete a COMPLETED work order', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', status: 'COMPLETED' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'WORK_ORDER_COMPLETED_LOCKED', message: 'Cannot delete completed work order' });
    });

    it('keeps the checklist of a soft-deleted work order as history', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', status: 'OPEN' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        mockPrisma.workOrder.updateMany.mockResolvedValue({ count: 1 });
        const user = createMockUser();

        const req = createMockReq({
            user,
            params: { id: 'wo-1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.workOrderChecklist.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.workOrder.updateMany).toHaveBeenCalledWith({
            where: { id: 'wo-1', companyId: user.companyId, deletedAt: null, status: { not: 'COMPLETED' } },
            data: { deletedAt: expect.any(Date) } });
        expect(assertNoUnreturnedMaterials).toHaveBeenCalledWith(mockPrisma, 'wo-1');
    });

    it('refuses to delete, in the same transaction, while issued material is not returned', async () => {
        mockPrisma.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ id: 'wo-1', status: 'IN_PROGRESS' }));
        mockPrisma.workOrder.updateMany.mockResolvedValue({ count: 1 });
        vi.mocked(assertNoUnreturnedMaterials).mockRejectedValueOnce(new WorkOrderMaterialsNotReturnedError());
        const res = createMockRes();

        await handler(createMockReq({ user: createMockUser(), params: { id: 'wo-1' } }), res);

        expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBe(422);
        expect(res.body.error.code).toBe('WORK_ORDER_MATERIALS_NOT_RETURNED');
    });

    it('answers 409 when the work order changed before the delete was claimed', async () => {
        mockPrisma.workOrder.findFirst.mockResolvedValue(buildWorkOrder({ id: 'wo-1', status: 'OPEN' }));
        mockPrisma.workOrder.updateMany.mockResolvedValue({ count: 0 });
        const res = createMockRes();

        await handler(createMockReq({ user: createMockUser(), params: { id: 'wo-1' } }), res);

        expect(res.statusCode).toBe(409);
        expect(assertNoUnreturnedMaterials).not.toHaveBeenCalled();
    });

    it('should return 500 when database throws', async () => {
        const wo = buildWorkOrder({ id: 'wo-1', status: 'DRAFT' });
        mockPrisma.workOrder.findFirst.mockResolvedValue(wo);
        mockPrisma.workOrder.updateMany.mockRejectedValue(new Error('DB fail'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to delete work order');
    });
});

// =====================================================================
// GET /stats/summary - Work order statistics
// =====================================================================
describe('GET /stats/summary - work order stats', () => {
    const handler = getRouteHandler(router, 'get', '/stats/summary');

    it('should return work order statistics', async () => {
        const stats = { total: 50, open: 10, inProgress: 15, completed: 20, cancelled: 5 };
        (getWorkOrderStats as any).mockResolvedValue(stats);

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual(stats);
    });

    it('should return 500 when stats service fails', async () => {
        (getWorkOrderStats as any).mockRejectedValue(new Error('Stats error'));

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to fetch work order stats');
    });
});

// =====================================================================
// BusinessRuleError mapping edge cases
// =====================================================================
describe('handleServiceError - BusinessRuleError mapping', () => {
    const handler = getRouteHandler(router, 'put', '/:id');

    it('answers 400 (not 422) for an invalid creation status, like the other create validation errors', async () => {
        const create = getRouteHandler(router, 'post', '/');
        vi.mocked(createWorkOrder).mockRejectedValue(new BusinessRuleError('status must be DRAFT or OPEN'));
        const res = createMockRes();
        await create(createMockReq({ user: createMockUser(), body: { title: 'T', status: 'COMPLETED' } }), res);
        expect(res.statusCode).toBe(400);
    });

    it('should map BusinessRuleError with "must be" to 400', async () => {
        (updateWorkOrder as any).mockRejectedValue(
            new BusinessRuleError('Version must be provided'),
        );

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'wo-1' },
            body: { title: 'Test', version: 0 }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
    });

        it('should map generic BusinessRuleError to 422', async () => {
            (updateWorkOrder as any).mockRejectedValue(
                new BusinessRuleError('Something unexpected happened'),
            );

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'wo-1' },
                body: { title: 'Test', version: 0 }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(422);
        });
    });
