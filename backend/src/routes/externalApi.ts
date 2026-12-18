import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { WorkOrderStatus, type Prisma, type WorkOrder } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticateApiKey, requireApiPermission } from '../middleware/apiKeyAuth';
import logger from '../config/logger';

const router = Router();

// ─── Local context type for API key auth ────────────────────────────────

interface ApiKeyContext {
  companyId: string;
  permissions: string[];
  facilityIds: string[];
  keyId: string;
  keyName: string;
}

interface ExternalWorkOrderInput {
  facilityId: string;
  title: string;
  description: string | null;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  equipmentId: string | null;
  estimatedHours: number | null;
}

type ExternalComparableWorkOrder = Pick<WorkOrder,
  'facilityId' | 'title' | 'description' | 'priority' | 'partId' | 'estimatedHours'>;
type ExternalWorkOrderResult = Pick<WorkOrder,
  'id' | 'workOrderNumber' | 'status' | 'createdAt'>;

const EXTERNAL_WORK_ORDER_PRIORITIES: readonly ExternalWorkOrderInput['priority'][] = [
  'LOW', 'MEDIUM', 'HIGH', 'CRITICAL',
];

// Store context on locals (avoids global declaration conflicts)
function isApiKeyContext(value: unknown): value is ApiKeyContext {
  return typeof value === 'object' && value !== null
    && 'companyId' in value && typeof value.companyId === 'string'
    && 'permissions' in value && Array.isArray(value.permissions)
    && value.permissions.every((permission) => typeof permission === 'string')
    && 'facilityIds' in value && Array.isArray(value.facilityIds)
    && value.facilityIds.every((facilityId) => typeof facilityId === 'string')
    && 'keyId' in value && typeof value.keyId === 'string'
    && 'keyName' in value && typeof value.keyName === 'string';
}

function getApiCtx(res: Response): ApiKeyContext {
  const value: unknown = res.locals.apiKeyCtx;
  if (!isApiKeyContext(value)) throw new Error('API key context is malformed');
  return value;
}

function normalizedIdempotencyKey(req: Request): string | null {
  const raw = req.headers['idempotency-key'];
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return /^[A-Za-z0-9._:-]{1,200}$/.test(value) ? value : null;
}

function idempotentWorkOrderNumber(keyId: string, idempotencyKey: string): string {
  const digest = crypto.createHash('sha256').update(`${keyId}\0${idempotencyKey}`).digest('hex');
  return `API-${digest.slice(0, 24).toUpperCase()}`;
}

function sameExternalWorkOrder(existing: ExternalComparableWorkOrder, input: ExternalWorkOrderInput): boolean {
  return existing.facilityId === input.facilityId
    && existing.title === input.title
    && (existing.description ?? null) === input.description
    && existing.priority === input.priority
    && (existing.partId ?? null) === input.equipmentId
    && (existing.estimatedHours ?? null) === input.estimatedHours;
}

function externalWorkOrderResponse(workOrder: ExternalWorkOrderResult, replayed: boolean) {
  return {
    success: true,
    data: {
      workOrderId: workOrder.id,
      workOrderNumber: workOrder.workOrderNumber,
      status: workOrder.status,
      createdAt: workOrder.createdAt,
      replayed,
    },
  };
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null
    && 'code' in error && error.code === code;
}

function isExternalWorkOrderPriority(value: unknown): value is ExternalWorkOrderInput['priority'] {
  return typeof value === 'string'
    && EXTERNAL_WORK_ORDER_PRIORITIES.some((priority) => priority === value);
}

function isWorkOrderStatus(value: unknown): value is WorkOrderStatus {
  return typeof value === 'string'
    && Object.values(WorkOrderStatus).some((status) => status === value);
}

// ─── API Key Authentication (unified) ────────────────────────────────────
// M5/H6 fix — delegate to the canonical authenticateApiKey middleware
// (apiKeyAuth.ts): correct 12-char prefix lookup, bcrypt verify, plan-gate
// enforcement, and per-key-ID rate limiting (replacing the prior 8-char-prefix
// limiter that could be shared/bypassed). Backward-compatible: the legacy
// `X-Api-Key: gemi_xxx` header is still accepted by mapping it onto the canonical
// `Authorization: Bearer gemi_xxx` header. The external route handlers read
// res.locals.apiKeyCtx, which we populate from the authenticated request.
async function externalApiKeyAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey && !req.headers.authorization) {
    req.headers.authorization = `Bearer ${xApiKey}`;
  }
  let authenticated = false;
  await authenticateApiKey(req, res, () => { authenticated = true; });
  if (!authenticated) return;
  try {
    // A key may name only active facilities when it is saved; one deactivated or deleted since then leaves its scope.
    const companyId = req.user!.companyId;
    const scoped = req.apiKeyFacilityIds || [];
    const live = await getTenantPrisma(companyId).facility.findMany({
      where: { id: { in: scoped }, isActive: true, deletedAt: null },
      select: { id: true }});
    const liveIds = new Set(live.map((facility) => facility.id));
    res.locals.apiKeyCtx = {
      companyId,
      permissions: req.apiKeyPermissions || [],
      facilityIds: scoped.filter((id) => liveIds.has(id)),
      keyId: req.apiKeyId!,
      keyName: req.apiKeyName || 'API key'} satisfies ApiKeyContext;
  } catch (error) {
    next(error);
    return;
  }
  next();
}

// Apply unified API key auth (includes per-key rate limiting) to all routes
router.use(externalApiKeyAuth);

// ─── Helper: audit log ──────────────────────────────────────────────────

async function logApiCall(db: ReturnType<typeof getTenantPrisma>, companyId: string, userId: string, entityType: string, entityId: string, description: string): Promise<void> {
  try {
    await db.activityLog.create({
      data: {
        action: 'CREATE',
        entityType,
        entityId,
        description,
        companyId,
        userId}});
  } catch (error) {
    logger.error('Failed to log external API call', { error, entityType });
  }
}

// ─── GET /auth — Scoped API-key identity for connector authentication ─────

router.get('/auth', (req: Request, res: Response) => {
  const ctx = getApiCtx(res);
  res.json({
    success: true,
    data: {
      tenantId: ctx.companyId,
      apiKeyId: ctx.keyId,
      name: ctx.keyName,
      permissions: ctx.permissions,
      facilityIds: ctx.facilityIds,
    },
  });
});

// ─── POST /work-orders — Create Work Order ──────────────────────────────

router.post('/work-orders', requireApiPermission('write:work-orders'), async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const { facilityId, title, description, priority, equipmentId, estimatedHours } = req.body;
    const idempotencyKey = normalizedIdempotencyKey(req);

    if (!facilityId || !title) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'facilityId and title are required' } });
    }
    if (!idempotencyKey) {
      return res.status(400).json({ error: { code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'A valid Idempotency-Key header is required' } });
    }

    if (!ctx.facilityIds.includes(String(facilityId))) {
      return res.status(403).json({ error: { code: 'FACILITY_SCOPE_DENIED', message: 'Facility is outside this API key scope' } });
    }

    // Validate facility belongs to company
    const db = getTenantPrisma(ctx.companyId);
    const facility = await db.facility.findFirst({
      where: { id: facilityId, deletedAt: null }});

    if (!facility) {
      return res.status(404).json({ error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found or not accessible' } });
    }

    const normalizedHours = estimatedHours === undefined || estimatedHours === null || estimatedHours === ''
      ? null
      : Number(estimatedHours);
    if (normalizedHours !== null && (!Number.isFinite(normalizedHours) || normalizedHours < 0)) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'estimatedHours must be a non-negative number' } });
    }
    const input: ExternalWorkOrderInput = {
      facilityId: String(facilityId),
      title: String(title).trim(),
      description: description === undefined || description === null || description === '' ? null : String(description),
      priority: isExternalWorkOrderPriority(priority)
        ? priority
        : 'MEDIUM',
      equipmentId: equipmentId ? String(equipmentId) : null,
      estimatedHours: normalizedHours,
    };
    if (!input.title || input.title.length > 255) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'title must be between 1 and 255 characters' } });
    }
    if (input.equipmentId) {
      // partId has no tenant-aware FK check; keep the link inside the key's facility.
      const equipment = await db.part.findFirst({
        where: { id: input.equipmentId, system: { facilityId: input.facilityId, deletedAt: null } },
        select: { id: true }});
      if (!equipment) {
        return res.status(404).json({ error: { code: 'EQUIPMENT_NOT_FOUND', message: 'Equipment not found in this facility' } });
      }
    }
    const workOrderNumber = idempotentWorkOrderNumber(ctx.keyId, idempotencyKey);
    const idempotentWhere: Prisma.WorkOrderWhereInput = {
      workOrderNumber,
      deletedAt: null,
      facilityId: { in: ctx.facilityIds },
    };
    const existing = await db.workOrder.findFirst({ where: idempotentWhere });
    if (existing) {
      if (!sameExternalWorkOrder(existing, input)) {
        return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different payload' } });
      }
      return res.status(200).json(externalWorkOrderResponse(existing, true));
    }

    // Find a default user for createdById (first admin of the company)
    const adminUser = await db.user.findFirst({
      where: { role: 'ADMIN', deletedAt: null },
      select: { id: true }});

    if (!adminUser) {
      return res.status(400).json({ error: { code: 'NO_ADMIN_USER', message: 'No admin user found for this company' } });
    }

    let workOrder: WorkOrder;
    try {
      workOrder = await db.workOrder.create({
        data: {
          workOrderNumber,
          title: input.title,
          description: input.description,
          priority: input.priority,
          status: 'OPEN',
          type: 'CORRECTIVE',
          facilityId: input.facilityId,
          partId: input.equipmentId,
          estimatedHours: input.estimatedHours,
          createdById: adminUser.id,
          companyId: ctx.companyId}});
    } catch (error: unknown) {
      if (!hasErrorCode(error, 'P2002')) throw error;
      const winner = await db.workOrder.findFirst({ where: idempotentWhere });
      if (!winner || !sameExternalWorkOrder(winner, input)) {
        return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different payload' } });
      }
      return res.status(200).json(externalWorkOrderResponse(winner, true));
    }

    await logApiCall(db, ctx.companyId, adminUser.id, 'WorkOrder', workOrder.id, `External API: Created WO ${workOrder.workOrderNumber}`);

    res.status(201).json(externalWorkOrderResponse(workOrder, false));
  } catch (error) {
    logger.error('External API: Failed to create work order', { error });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create work order' } });
  }
});

// ─── GET /work-orders — List Work Orders (paginated) ────────────────────

router.get('/work-orders', requireApiPermission('read:work-orders'), async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const db = getTenantPrisma(ctx.companyId);
    const { page = '1', limit = '20', status, facilityId } = req.query;
    const take = Math.min(Number(limit) || 20, 100);
    const skip = (Math.max(Number(page) || 1, 1) - 1) * take;

    const where: Prisma.WorkOrderWhereInput = {
      deletedAt: null,
      facilityId: { in: ctx.facilityIds },
    };
    if (status !== undefined) {
      if (!isWorkOrderStatus(status)) {
        return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'status is invalid' } });
      }
      where.status = status;
    }
    if (facilityId !== undefined) {
      if (typeof facilityId !== 'string' || !ctx.facilityIds.includes(facilityId)) {
        return res.status(403).json({ error: { code: 'FACILITY_SCOPE_DENIED', message: 'Facility is outside this API key scope' } });
      }
      where.facilityId = facilityId;
    }

    const [workOrders, total] = await Promise.all([
      db.workOrder.findMany({
        where,
        select: {
          id: true,
          workOrderNumber: true,
          title: true,
          status: true,
          priority: true,
          type: true,
          facilityId: true,
          createdAt: true,
          dueDate: true,
          completedDate: true},
        orderBy: { createdAt: 'desc' },
        skip,
        take}),
      db.workOrder.count({ where }),
    ]);

    res.json({
      success: true,
      data: workOrders,
      pagination: { page: Number(page) || 1, limit: take, total, totalPages: Math.ceil(total / take) }});
  } catch (error) {
    logger.error('External API: Failed to list work orders', { error });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list work orders' } });
  }
});

// ─── GET /work-orders/:id — Get Single Work Order ───────────────────────

router.get('/work-orders/:id', requireApiPermission('read:work-orders'), async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const db = getTenantPrisma(ctx.companyId);

    const workOrder = await db.workOrder.findFirst({
      where: { id: req.params.id, deletedAt: null, facilityId: { in: ctx.facilityIds } },
      include: {
        facility: { select: { id: true, name: true } },
        part: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } }}});

    if (!workOrder) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Work order not found' } });
    }

    res.json({ success: true, data: workOrder });
  } catch (error) {
    logger.error('External API: Failed to get work order', { error });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to get work order' } });
  }
});

// ─── GET /facilities — List Facilities ──────────────────────────────────

router.get('/facilities', requireApiPermission('read:facilities'), async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const db = getTenantPrisma(ctx.companyId);

    const facilities = await db.facility.findMany({
      where: { deletedAt: null, id: { in: ctx.facilityIds } },
      select: {
        id: true,
        name: true,
        identifier: true,
        sector: true,
        isActive: true,
        createdAt: true},
      orderBy: { name: 'asc' }});

    res.json({ success: true, data: facilities });
  } catch (error) {
    logger.error('External API: Failed to list facilities', { error });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list facilities' } });
  }
});

export default router;
