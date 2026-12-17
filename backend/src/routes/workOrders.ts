import { Router, Request, Response, NextFunction } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, hasPermission } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { assertFacilityAccess, assertWorkOrderAccess, getAccessiblePartFacilityId, getAssignedFacilityIds } from '../middleware/facilityAccess';
import { getAccessibleFacilityIds } from '../services/facilityScopeService';
import { isAdminRole } from '../config/rbac';
import { UserRole, WorkOrderPriority, WorkOrderStatus, WorkOrderType } from '@prisma/client';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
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
    OptimisticLockError,
    InvalidStatusTransitionError,
    BusinessRuleError,
    WorkOrderAuthorizationError,
    WorkOrderMaterialsNotReturnedError,
    WorkOrderPlannedEquipmentLockedError,
    WorkOrderClaimError,
    WorkOrderCompletionRequiredError,
    assertNoUnreturnedMaterials,
    addWorkOrderChecklistItem,
    toggleWorkOrderChecklistItem,
    deleteWorkOrderChecklistItem,
} from '../services/workOrderService';
import {
    validateWorkOrderCreate,
    validateWorkOrderUpdate,
    validateWorkOrderStatusChange,
    validateChecklistItem,
    validateWorkOrderComplete,
    validateWorkOrderAssign,
    validateWaitingReason,
    validateRepeatCheck
} from '../middleware/validators';

const router = Router();

const requesterRestrictedFields = [
    'assignedTo',
    'assignedToId',
    'assignedToNameSnapshot',
    'laborCost',
    'otherCost',
    'partsSubtotal',
    'totalCost',
] as const;

// Who did the work is personnel data; REQUESTER sees only that it was done.
const requesterRestrictedPersonFields = ['completedBy', 'completedById', 'completedByNameSnapshot', 'performedBy', 'performedById', 'performedByNameSnapshot'] as const;

function withoutPersonFields(row: unknown): unknown {
    if (!row || typeof row !== 'object') return row;
    const safeRow = { ...(row as Record<string, unknown>) };
    for (const field of requesterRestrictedPersonFields) {
        delete safeRow[field];
    }
    return safeRow;
}

function serializeWorkOrderForRole<T extends Record<string, unknown>>(workOrder: T, role: UserRole): T {
    if (role !== UserRole.REQUESTER) return workOrder;

    const safeWorkOrder = withoutPersonFields(workOrder) as Record<string, unknown>;
    for (const field of requesterRestrictedFields) {
        delete safeWorkOrder[field];
    }
    for (const nested of ['checklist', 'stockMovements'] as const) {
        if (Array.isArray(safeWorkOrder[nested])) {
            safeWorkOrder[nested] = (safeWorkOrder[nested] as unknown[]).map(withoutPersonFields);
        }
    }
    return safeWorkOrder as T;
}

// ─── Error helper ──────────────────────────────────────────────────────

// shortcut: keyed by the service's English BusinessRuleError text, so a reworded message falls back
// to the generic code; move the codes onto the service errors when that service is next changed.
const WORK_ORDER_RULE_CODES: Record<string, string> = {
    'Work order not found': 'WORK_ORDER_NOT_FOUND',
    'Facility not found': 'FACILITY_NOT_FOUND',
    'System not found': 'SYSTEM_NOT_FOUND',
    'Part not found': 'PART_NOT_FOUND',
    'Facility access denied': 'FACILITY_ACCESS_DENIED',
    'Select a facility before assigning a technician': 'FACILITY_REQUIRED',
    'System must belong to the selected facility': 'WORK_ORDER_EQUIPMENT_MISMATCH',
    'Part must belong to the selected facility': 'WORK_ORDER_EQUIPMENT_MISMATCH',
    'Part must belong to the selected system': 'WORK_ORDER_EQUIPMENT_MISMATCH',
    'Assignee must be active and assigned to the selected facility': 'WORK_ORDER_ASSIGNEE_INVALID',
    'Assignee must be active and assigned to the work order facility': 'WORK_ORDER_ASSIGNEE_INVALID',
    'Cannot modify checklist on completed or cancelled work order': 'WORK_ORDER_CLOSED',
    'Cannot edit completed or cancelled work order': 'WORK_ORDER_CLOSED',
    'Cannot assign completed or cancelled work order': 'WORK_ORDER_CLOSED',
    'Cannot set waiting reason on completed or cancelled work order': 'WORK_ORDER_CLOSED',
    'Work order must be IN_PROGRESS to complete': 'WORK_ORDER_NOT_IN_PROGRESS',
    'status must be DRAFT or OPEN': 'VALIDATION_ERROR',
};

function workOrderRuleCode(message: string, fallback: string): string {
    if (message.startsWith('Cannot record a running-hours reading')) return 'RUNNING_HOURS_BELOW_CURRENT';
    return WORK_ORDER_RULE_CODES[message] ?? fallback;
}

function handleServiceError(res: Response, error: unknown, fallbackMessage: string) {
    if (error instanceof WorkOrderAuthorizationError) {
        res.status(403).json({ error: { code: error.code, message: error.message } });
    } else if (error instanceof WorkOrderMaterialsNotReturnedError) {
        res.status(422).json({ success: false, error: { code: error.code, message: error.message } });
    } else if (error instanceof WorkOrderClaimError) {
        res.status(409).json({ success: false, error: { code: error.code, message: error.message } });
    } else if (error instanceof WorkOrderPlannedEquipmentLockedError) {
        res.status(400).json({ success: false, error: { code: error.code, message: error.message } });
    } else if (error instanceof WorkOrderCompletionRequiredError) {
        // Its own code, not one read from the message: the web shows the translated reason (open checklist item, running timer).
        res.status(422).json({ success: false, error: { code: error.code, message: error.message } });
    } else if (error instanceof OptimisticLockError) {
        res.status(409).json({ success: false, error: { code: 'OPTIMISTIC_LOCK', message: error.message } });
    } else if (error instanceof InvalidStatusTransitionError) {
        res.status(400).json({ success: false, error: { code: 'INVALID_STATUS_TRANSITION', message: error.message } });
    } else if (error instanceof BusinessRuleError) {
        // Map business errors to appropriate HTTP status
        const msg = error.message;
        if (msg.includes('not found')) {
            res.status(404).json({ success: false, error: { code: workOrderRuleCode(msg, 'NOT_FOUND'), message: msg } });
        } else if (msg.includes('Cannot') || msg.includes('must be')) {
            res.status(400).json({ success: false, error: { code: workOrderRuleCode(msg, 'BUSINESS_RULE'), message: msg } });
        } else {
            res.status(422).json({ success: false, error: { code: workOrderRuleCode(msg, 'BUSINESS_RULE'), message: msg } });
        }
    } else {
        logger.error(fallbackMessage, { error });
        res.status(500).json({ success: false, error: fallbackMessage });
    }
}

/** Same rule as the service and the web UI: admins and ranks with WORK_ORDER_MANAGE act on every order in scope. */
function canManageWorkOrders(user: NonNullable<Request['user']>): boolean {
    return isAdminRole(user.role) || Boolean(user.rank?.permissions?.includes('WORK_ORDER_MANAGE'));
}

const ASSIGN_FORBIDDEN = {
    code: 'WORK_ORDER_ASSIGN_FORBIDDEN',
    message: 'Assigning a work order needs the WORK_ORDER_MANAGE permission',
} as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * TEN-07: a caller-generated id (idempotent create boundary) must be a UUID, like every id the
 * schema generates; anything else would create rows the UUID-validated routes cannot reach.
 */
function validateClientWorkOrderId(req: Request, res: Response, next: NextFunction): void {
    const id = req.body?.id;
    if (id === undefined || (typeof id === 'string' && UUID_PATTERN.test(id))) {
        next();
        return;
    }
    res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: [{ msg: 'id must be a valid UUID', path: 'id', location: 'body' }],
    });
}

/** Primary-key (not work-order-number) unique violation raised by a client-supplied id. */
function isWorkOrderIdCollision(error: unknown): boolean {
    const e = error as { code?: unknown; meta?: { target?: unknown } } | null;
    if (e?.code !== 'P2002') return false;
    const target = e.meta?.target;
    return Array.isArray(target) ? target.length === 1 && target[0] === 'id' : /pkey/i.test(String(target));
}

async function requireWorkOrderFacilityAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        if (!req.user) {
            res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
            return;
        }
        if (!(await assertWorkOrderAccess(req.user, req.params.id))) {
            res.status(403).json({ error: { code: 'WORK_ORDER_FORBIDDEN', message: 'No access to this work order' } });
            return;
        }
        next();
    } catch {
        res.status(500).json({ error: { code: 'WORK_ORDER_ACCESS_FAILED', message: 'Failed to verify work order access' } });
    }
}

// ============================================
// LIST work orders
// ============================================
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const {
            status,
            type,
            priority,
            facilityId,
            assignedToId,
            page: rawPage,
            limit: rawLimit,
            search,
            due
        } = req.query;

        if (due !== undefined && due !== 'overdue' && due !== 'week') {
            res.status(400).json({ success: false, error: { code: 'INVALID_DUE_FILTER', message: 'due must be overdue or week' } });
            return;
        }
        // These values go straight into the Prisma filter: an unknown enum value or a repeated
        // parameter (an array) must be a 400, not a 500.
        const enumFilters = { status: WorkOrderStatus, type: WorkOrderType, priority: WorkOrderPriority };
        for (const [name, values] of Object.entries(enumFilters)) {
            const value = req.query[name];
            if (value !== undefined && value !== '' && !(typeof value === 'string' && Object.values<string>(values).includes(value))) {
                res.status(400).json({ success: false, error: { code: 'INVALID_WORK_ORDER_FILTER', message: `${name} must be one of ${Object.values(values).join(', ')}` } });
                return;
            }
        }
        for (const name of ['facilityId', 'assignedToId', 'search']) {
            if (req.query[name] !== undefined && typeof req.query[name] !== 'string') {
                res.status(400).json({ success: false, error: { code: 'INVALID_WORK_ORDER_FILTER', message: `${name} must be a single value` } });
                return;
            }
        }

        const whereClause: any = { deletedAt: null };

        if (status) whereClause.status = status as string;
        if (type) whereClause.type = type as string;
        if (priority) whereClause.priority = priority as string;
        if (facilityId) whereClause.facilityId = facilityId as string;
        if (assignedToId) whereClause.assignedToId = assignedToId as string;

        if (search) {
            whereClause.OR = [
                { title: { contains: search as string, mode: 'insensitive' } },
                { workOrderNumber: { contains: search as string, mode: 'insensitive' } },
                { description: { contains: search as string, mode: 'insensitive' } }
            ];
        }

        // Managers may read across their assigned facilities, but never across
        // a foreign or inactive facility selected by the client. The explicit
        // selector is rejected before either list/count query to avoid leaking
        // whether a work order exists there.
        if (user.role === UserRole.MANAGER) {
            const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
            if (facilityId && !accessibleFacilityIds?.includes(facilityId as string)) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FACILITY_ACCESS_DENIED',
                        message: 'You do not have access to this facility',
                    },
                });
                return;
            }
            if (!facilityId) {
                whereClause.facilityId = { in: accessibleFacilityIds ?? [] };
            }
        }

        // Personnel only see work orders in facilities they are still assigned to.
        // Being the assignee is not enough: RBAC-03 — removing a user from a facility
        // must also end their read access to work orders of that facility. The facility
        // must be live (same predicate as assertFacilityAccess, used by the detail route),
        // or the list would show rows whose detail is refused. A work order with no
        // facility is governed by assignment alone (REV-S-05). Keep search.ts in sync.
        // SB (V7.5 run-2): VIEWER and REQUESTER must be scoped too — previously only
        // TECHNICIAN was, so a VIEWER/REQUESTER saw every facility's work orders.
        if (user.role === UserRole.TECHNICIAN || user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER) {
            const personnelFilter = [
                { facility: { deletedAt: null, isActive: true, assignments: { some: { userId: user.id } } } },
                { facilityId: null, assignedToId: user.id },
            ];

            if (whereClause.OR) {
                // Preserve existing search OR and combine with personnel scope
                const searchOR = whereClause.OR;
                delete whereClause.OR;
                whereClause.AND = [{ OR: searchOR }, { OR: personnelFilter }];
            } else {
                whereClause.OR = personnelFilter;
            }
        }

        // Quick filters. Overdue matches the overdue stat (drafts and paused orders are not overdue);
        // "week" is still-open work due within the next 7 days. AND keeps status/search/scope intact.
        if (due) {
            const now = new Date();
            const dueFilter = due === 'overdue'
                ? { status: { in: ['OPEN', 'IN_PROGRESS'] }, dueDate: { lt: now } }
                : {
                    status: { notIn: ['COMPLETED', 'CANCELLED'] },
                    dueDate: { gte: now, lte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000) },
                };
            whereClause.AND = [...(whereClause.AND ?? []), dueFilter];
        }

        const page = parsePositiveInteger(rawPage, 1, 1_000_000);
        const limit = parsePositiveInteger(rawLimit, 20, 100);
        const skip = (page - 1) * limit;

        // RBAC rule #1 (run-2 #19) — REQUESTER must not see technician assignments.
        const listInclude: any = {
            facility: { select: { id: true, name: true } },
            system: { select: { id: true, name: true } },
            part: { select: { id: true, name: true, partNumber: true } },
            createdBy: { select: { id: true, name: true } },
            checklist: { orderBy: { sortOrder: 'asc' } },
            _count: { select: { documents: true, stockMovements: true } }
        };
        if (user.role !== UserRole.REQUESTER) {
            listInclude.assignedTo = { select: { id: true, name: true, rank: { select: { name: true } } } };
        }

        const [workOrders, total] = await Promise.all([
            db.workOrder.findMany({
                where: whereClause,
                include: listInclude,
                orderBy: [
                    { priority: 'desc' },
                    { dueDate: 'asc' },
                    { createdAt: 'desc' }
                ],
                skip,
                take: Number(limit)
            }),
            db.workOrder.count({ where: whereClause })
        ]);

        res.json({
            success: true,
            data: workOrders.map((workOrder) => serializeWorkOrderForRole(workOrder, user.role)),
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit))
            }
        });
    } catch (error) {
        logger.error('Error fetching work orders', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch work orders' });
    }
});

// ============================================
// REPEAT ISSUE CHECK (must be before /:id)
// ============================================
router.get('/repeat-check',
    authenticate,
    validateRepeatCheck,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { partId, title, days } = req.query;

            if (!(await getAccessiblePartFacilityId(user, partId as string))) {
                res.status(403).json({
                    error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this part' }
                });
                return;
            }

            const result = await findRepeatIssueAlert(
                db,
                user.companyId,
                partId as string,
                title as string,
                days ? Number(days) : 90
            );

            res.json({ success: true, data: result });
        } catch (error) {
            logger.error('Error checking repeat issues', { error });
            res.status(500).json({ success: false, error: 'Failed to check repeat issues' });
        }
    }
);

// ============================================
// ASSIGNABLE PERSONNEL (must be before /:id)
// ============================================
router.get('/assignable-personnel',
    authenticate,
    requireRole('TECHNICIAN'),
    hasPermission('WORK_ORDER_MANAGE'),
    async (req: Request, res: Response) => {
        try {
            const facilityId = typeof req.query.facilityId === 'string'
                ? req.query.facilityId.trim()
                : '';

            if (!facilityId) {
                res.status(400).json({
                    error: { code: 'FACILITY_REQUIRED', message: 'facilityId is required' }
                });
                return;
            }

            const user = req.user!;
            if (!(await assertFacilityAccess(user, facilityId))) {
                res.status(403).json({
                    error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' }
                });
                return;
            }

            const db = getTenantPrisma(user.companyId);
            const personnel = await db.user.findMany({
                where: {
                    role: UserRole.TECHNICIAN,
                    isActive: true,
                    deletedAt: null,
                    facilityAssignments: { some: { facilityId } }
                },
                select: {
                    id: true,
                    name: true,
                    rank: { select: { name: true } }
                },
                orderBy: { name: 'asc' }
            });

            res.json({ success: true, data: personnel });
        } catch (error) {
            logger.error('Error fetching assignable personnel', { error });
            res.status(500).json({
                error: { code: 'ASSIGNABLE_PERSONNEL_FETCH_FAILED', message: 'Failed to fetch assignable personnel' }
            });
        }
    }
);

// ============================================
// TECHNICIAN SUGGESTIONS (must be before /:id)
// ============================================
router.get('/technician-suggestions',
    authenticate,
    requireRole('TECHNICIAN'),
    hasPermission('WORK_ORDER_MANAGE'),
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { facilityId, systemId, partId, limit } = req.query;

            if (typeof facilityId !== 'string' || !facilityId.trim()) {
                res.status(400).json({
                    error: { code: 'FACILITY_REQUIRED', message: 'facilityId is required' }
                });
                return;
            }

            if (!(await assertFacilityAccess(user, facilityId))) {
                res.status(403).json({
                    error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' }
                });
                return;
            }

            const suggestions = await getTechnicianSuggestions(db, user.companyId, {
                facilityId,
                systemId: systemId as string | undefined,
                partId: partId as string | undefined,
                limit: limit ? Number(limit) : 3
            });

            res.json({ success: true, data: suggestions });
        } catch (error) {
            logger.error('Error fetching technician suggestions', { error });
            res.status(500).json({ success: false, error: 'Failed to fetch technician suggestions' });
        }
    }
);

// ============================================
// GET single work order
// ============================================
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const workOrder = await db.workOrder.findFirst({
            where: {
                id: req.params.id,
                deletedAt: null
            },
            include: {
                facility: { select: { id: true, name: true } },
                system: { select: { id: true, name: true } },
                part: {
                    select: {
                        id: true, name: true, partNumber: true, criticality: true,
                        maintenanceIntervalDays: true, lastMaintenanceDate: true, nextMaintenanceDate: true,
                        // The completion dialog asks for the counter, prefilled with the current one.
                        runningHoursEnabled: true, currentRunningHours: true
                    }
                },
                assignedTo: { select: { id: true, name: true, email: true, rank: { select: { name: true } } } },
                createdBy: { select: { id: true, name: true } },
                completedBy: { select: { id: true, name: true } },
                maintenanceRecord: {
                    select: { id: true, performedDate: true, status: true }
                },
                checklist: {
                    orderBy: { sortOrder: 'asc' },
                    include: {
                        completedBy: { select: { id: true, name: true } }
                    }
                },
                documents: {
                    select: {
                        id: true,
                        title: true,
                        description: true,
                        fileName: true,
                        fileType: true,
                        fileSize: true,
                        category: true,
                        createdAt: true,
                    },
                },
                stockMovements: {
                    include: {
                        inventoryItem: { select: { id: true, name: true, unit: true } },
                        performedBy: { select: { id: true, name: true } }
                    }
                }
            }
        });

        if (!workOrder) {
            res.status(404).json({ error: { code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' } });
            return;
        }

        // H1 fix — facility isolation on single work order fetch. The list endpoint
        // scopes non-admins to their assigned facilities, but GET /:id had only a
        // deletedAt filter, so any VIEWER/REQUESTER could read any work order by UUID.
        // Enforce facility access for non-admins. Being the assignee is not enough
        // (RBAC-03): revoking a facility also ends read access to its work orders.
        // Only a work order with no facility is governed by assignment alone (REV-S-05).
        const isAdmin = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN;
        if (!isAdmin) {
            const assignedWithoutFacility = workOrder.facilityId == null && workOrder.assignedToId === user.id;
            if (!assignedWithoutFacility && !(await assertFacilityAccess(user, workOrder.facilityId))) {
                res.status(403).json({ error: { code: 'WORK_ORDER_FORBIDDEN', message: 'No access to this work order' } });
                return;
            }
        }

        // Defense in depth for mocked/legacy Prisma projections: storage keys are
        // internal identifiers and must never ride along in the work-order payload.
        const safeDocuments = workOrder.documents.map((document: any) => {
            const safeDocument = { ...document };
            delete safeDocument.filePath;
            return safeDocument;
        });
        res.json({
            success: true,
            data: serializeWorkOrderForRole({ ...workOrder, documents: safeDocuments }, user.role),
        });
    } catch {
        res.status(500).json({ error: { code: 'WORK_ORDER_FETCH_FAILED', message: 'Failed to fetch work order' } });
    }
});

// ============================================
// CREATE work order
// ============================================
router.post('/',
    authenticate,
    requireRole('TECHNICIAN'),
    hasPermission('WORK_ORDER_CREATE'),
    validateClientWorkOrderId,
    validateWorkOrderCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            // WORK_ORDER_CREATE may assign a new order to oneself; anyone else is a WORK_ORDER_MANAGE action.
            if (req.body.assignedToId && req.body.assignedToId !== user.id && !canManageWorkOrders(user)) {
                res.status(403).json({ success: false, error: ASSIGN_FORBIDDEN });
                return;
            }
            const db = getTenantPrisma(user.companyId);
            const workOrder = await createWorkOrder(db, req.body, user);

            // Check for repeat issues on corrective/emergency orders with a part
            let repeatIssueAlert = null;
            if (req.body.partId && ['CORRECTIVE', 'EMERGENCY'].includes(req.body.type)) {
                try {
                    repeatIssueAlert = await findRepeatIssueAlert(
                        db, user.companyId, req.body.partId, req.body.title
                    );
                } catch { /* non-critical, ignore */ }
            }

            res.status(201).json({ success: true, data: workOrder, repeatIssueAlert });
        } catch (error) {
            // Same answer whether the id exists in this or another tenant: no existence oracle.
            if (isWorkOrderIdCollision(error)) {
                res.status(409).json({ error: { code: 'WORK_ORDER_ID_CONFLICT', message: 'Work order id is not available' } });
                return;
            }
            handleServiceError(res, error, 'Failed to create work order');
        }
    }
);

// ============================================
// UPDATE work order
// ============================================
router.put('/:id',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    hasPermission('WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE'),
    validateWorkOrderUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const canManage = canManageWorkOrders(user);
            // Reassigning is a WORK_ORDER_MANAGE action (PATCH /:id/assign); CREATE alone must not reach it through PUT.
            if (req.body.assignedToId !== undefined && !canManage) {
                res.status(403).json({ success: false, error: ASSIGN_FORBIDDEN });
                return;
            }
            const db = getTenantPrisma(user.companyId);
            const updated = await updateWorkOrder(db, req.params.id, req.body, user, { ownOnly: !canManage });
            res.json({ success: true, data: updated });
        } catch (error) {
            handleServiceError(res, error, 'Failed to update work order');
        }
    }
);

// ============================================
// CHANGE work order status
// ============================================
router.patch('/:id/status',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    validateWorkOrderStatusChange,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { status, version } = req.body;
            const updated = await changeWorkOrderStatus(db, req.params.id, status, version || 0, user);
            res.json({ success: true, data: updated });
        } catch (error) {
            handleServiceError(res, error, 'Failed to update work order status');
        }
    }
);

// ============================================
// COMPLETE work order (with maintenance record creation)
// ============================================
router.post('/:id/complete',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    validateWorkOrderComplete,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const updated = await completeWorkOrder(db, req.params.id, req.body, user);
            res.json({ success: true, data: updated });
        } catch (error) {
            handleServiceError(res, error, 'Failed to complete work order');
        }
    }
);

// ============================================
// ASSIGN work order
// ============================================
router.patch('/:id/assign',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    validateWorkOrderAssign,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { assignedToId, version } = req.body;
            // Without WORK_ORDER_MANAGE the only assignment is "take this job": yourself, needing WORK_ORDER_CREATE.
            const selfClaim = !canManageWorkOrders(user);
            if (selfClaim && !user.rank) {
                res.status(403).json({ error: { code: 'NO_OPERATIONAL_RANK', message: 'No personnel duty (rank) is assigned to your account. Ask an administrator to assign one.' } });
                return;
            }
            if (selfClaim && !user.rank!.permissions.includes('WORK_ORDER_CREATE')) {
                res.status(403).json({ error: { code: 'INSUFFICIENT_PERMISSION', message: 'Your personnel duty (rank) does not include permission for this action.' } });
                return;
            }
            if (selfClaim && assignedToId !== user.id) {
                res.status(403).json({ success: false, error: ASSIGN_FORBIDDEN });
                return;
            }
            const updated = await assignWorkOrder(db, req.params.id, assignedToId, version || 0, user, { selfClaim });
            res.json({ success: true, data: updated });
        } catch (error) {
            handleServiceError(res, error, 'Failed to assign work order');
        }
    }
);

// ============================================
// SET/CLEAR waiting reason
// ============================================
router.patch('/:id/waiting-reason',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    validateWaitingReason,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);

            // Same rule as carrying out the work: the assignee, WORK_ORDER_MANAGE or an admin (super admin too).
            const workOrder = await db.workOrder.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!workOrder) {
                res.status(404).json({ error: { code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' } });
                return;
            }

            if (workOrder.assignedToId !== user.id && !canManageWorkOrders(user)) {
                res.status(403).json({ error: { code: 'WORK_ORDER_WAITING_FORBIDDEN', message: 'Only the assignee or a work-order manager can set the waiting reason' } });
                return;
            }

            const updated = await updateWaitingReason(db, req.params.id, req.body, user);
            res.json({ success: true, data: updated });
        } catch (error) {
            handleServiceError(res, error, 'Failed to update waiting reason');
        }
    }
);

// ============================================
// ADD checklist item
// ============================================
router.post('/:id/checklist',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    validateChecklistItem,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { description } = req.body;
            const item = await addWorkOrderChecklistItem(db, req.params.id, description, user);

            res.status(201).json({ success: true, data: item });
        } catch (error) {
            handleServiceError(res, error, 'Failed to add checklist item');
        }
    }
);

// ============================================
// TOGGLE checklist item completion
// ============================================
router.patch('/:id/checklist/:checklistId',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const updated = await toggleWorkOrderChecklistItem(
                db,
                req.params.id,
                req.params.checklistId,
                user,
            );

            res.json({ success: true, data: updated });
        } catch (error) {
            handleServiceError(res, error, 'Failed to update checklist item');
        }
    }
);

// ============================================
// DELETE checklist item
// ============================================
router.delete('/:id/checklist/:checklistId',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            await deleteWorkOrderChecklistItem(db, req.params.id, req.params.checklistId, user);

            res.json({ success: true, message: 'Checklist item deleted' });
        } catch (error) {
            handleServiceError(res, error, 'Failed to delete checklist item');
        }
    }
);

// ============================================
// DELETE work order
// ============================================
router.delete('/:id',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderFacilityAccess,
    hasPermission('WORK_ORDER_MANAGE'),
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);

            const workOrder = await db.workOrder.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });

            if (!workOrder) {
                res.status(404).json({ success: false, error: { code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' } });
                return;
            }

            if (workOrder.status === 'COMPLETED') {
                res.status(400).json({ success: false, error: { code: 'WORK_ORDER_COMPLETED_LOCKED', message: 'Cannot delete completed work order' } });
                return;
            }

            // Soft delete only: the checklist stays with the row as part of its history.
            // Claim and stock check share one transaction, so issued stock blocks the delete.
            await db.$transaction(async (tx) => {
                const claimed = await tx.workOrder.updateMany({
                    where: { id: req.params.id, companyId: user.companyId, deletedAt: null, status: { not: 'COMPLETED' } },
                    data: { deletedAt: new Date() }
                });
                if (claimed.count !== 1) throw new OptimisticLockError();
                await assertNoUnreturnedMaterials(tx, req.params.id);
            });
            res.json({ success: true, message: 'Work order deleted' });
        } catch (error) {
            if (error instanceof WorkOrderMaterialsNotReturnedError || error instanceof OptimisticLockError) {
                handleServiceError(res, error, 'Failed to delete work order');
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to delete work order' });
        }
    }
);

// ============================================
// GET work order stats (for dashboard)
// ============================================
router.get('/stats/summary', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        // v7.3 B3: optional facility scope so stats match the facility-filtered list
        const rawFacilityId = req.query.facilityId;
        const facilityId = typeof rawFacilityId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawFacilityId)
            ? rawFacilityId
            : undefined;
        // M3 fix — facility isolation on stats. A non-admin must not get aggregate
        // stats for a facility they are not assigned to; scope to their assignment(s).
        let statsScope: string | string[] | undefined = facilityId;
        const isAdmin = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN;
        if (!isAdmin) {
            if (facilityId) {
                if (!(await assertFacilityAccess(user, facilityId))) {
                    res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
                    return;
                }
            } else {
                statsScope = await getAssignedFacilityIds(user);
            }
        }
        const stats = await getWorkOrderStats(db, statsScope);
        res.json({ success: true, data: stats });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch work order stats' });
    }
});

export default router;
