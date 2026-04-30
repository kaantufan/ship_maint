import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import logger from '../config/logger';

const router = Router();

// ─── Local context type for API key auth ────────────────────────────────

interface ApiKeyContext {
  companyId: string;
  permissions: string[];
  keyId: string;
}

// Store context on locals (avoids global declaration conflicts)
function getApiCtx(res: Response): ApiKeyContext {
  return res.locals.apiKeyCtx as ApiKeyContext;
}

// ─── API Key Authentication Middleware ───────────────────────────────────

async function authenticateExternalApiKey(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const apiKey = req.headers['x-api-key'] as string;
    if (!apiKey) {
      res.status(401).json({ error: { code: 'API_KEY_REQUIRED', message: 'API key required' } });
      return;
    }

    const prefix = apiKey.substring(0, 8);
    const keyRecord = await prisma.apiKey.findFirst({
      where: { prefix, isActive: true },
    });

    if (!keyRecord) {
      res.status(401).json({ error: { code: 'INVALID_API_KEY', message: 'Invalid API key' } });
      return;
    }

    const valid = await bcrypt.compare(apiKey, keyRecord.keyHash);
    if (!valid) {
      res.status(401).json({ error: { code: 'INVALID_API_KEY', message: 'Invalid API key' } });
      return;
    }

    if (keyRecord.expiresAt && keyRecord.expiresAt < new Date()) {
      res.status(401).json({ error: { code: 'API_KEY_EXPIRED', message: 'API key expired' } });
      return;
    }

    // Update lastUsedAt (non-blocking)
    prisma.apiKey.update({ where: { id: keyRecord.id }, data: { lastUsedAt: new Date() } }).catch((err) => logger.warn('API key lastUsedAt update failed', { error: err?.message }));

    const permissions = Array.isArray(keyRecord.permissions) ? keyRecord.permissions as string[] : [];
    res.locals.apiKeyCtx = {
      companyId: keyRecord.companyId,
      permissions,
      keyId: keyRecord.id,
    } satisfies ApiKeyContext;

    next();
  } catch (error) {
    logger.error('API key authentication error', { error });
    res.status(500).json({ error: { code: 'AUTH_ERROR', message: 'Authentication failed' } });
  }
}

// ─── Rate Limiter (per API key) ─────────────────────────────────────────

const apiRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  // express-rate-limit v7+ requires ipKeyGenerator helper for IPv6-safe fallback
  keyGenerator: (req: Request, res: Response) => {
    const apiKey = req.headers['x-api-key'] as string;
    return apiKey ? apiKey.substring(0, 8) : ipKeyGenerator(req as any, res as any);
  },
  message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'API rate limit exceeded. Max 1000 requests per hour.' } },
});

// Apply rate limiter and API key auth to all external routes
router.use(apiRateLimiter);
router.use(authenticateExternalApiKey);

// ─── Helper: generate WO number ─────────────────────────────────────────

async function generateWONumber(companyId: string): Promise<string> {
  const count = await prisma.workOrder.count({ where: { companyId } });
  const seq = String(count + 1).padStart(5, '0');
  return `WO-${seq}`;
}

// ─── Helper: audit log ──────────────────────────────────────────────────

async function logApiCall(companyId: string, userId: string, entityType: string, entityId: string, description: string): Promise<void> {
  try {
    await prisma.activityLog.create({
      data: {
        action: 'CREATE',
        entityType,
        entityId,
        description,
        companyId,
        userId,
      },
    });
  } catch (error) {
    logger.error('Failed to log external API call', { error, entityType });
  }
}

// ─── POST /work-orders — Create Work Order ──────────────────────────────

router.post('/work-orders', async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const { facilityId, title, description, priority, equipmentId, estimatedHours } = req.body;

    if (!facilityId || !title) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'facilityId and title are required' } });
    }

    // Validate facility belongs to company
    const db = getTenantPrisma(ctx.companyId);
    const facility = await db.facility.findFirst({
      where: { id: facilityId, deletedAt: null },
    });

    if (!facility) {
      return res.status(404).json({ error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found or not accessible' } });
    }

    const workOrderNumber = await generateWONumber(ctx.companyId);

    // Find a default user for createdById (first admin of the company)
    const adminUser = await db.user.findFirst({
      where: { role: 'ADMIN', deletedAt: null },
      select: { id: true },
    });

    if (!adminUser) {
      return res.status(400).json({ error: { code: 'NO_ADMIN_USER', message: 'No admin user found for this company' } });
    }

    const validPriorities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
    const woPriority = priority && validPriorities.includes(priority) ? priority : 'MEDIUM';

    const workOrder = await db.workOrder.create({
      data: {
        workOrderNumber,
        title: String(title),
        description: description ? String(description) : null,
        priority: woPriority,
        status: 'OPEN',
        type: 'CORRECTIVE',
        facilityId,
        partId: equipmentId || null,
        estimatedHours: estimatedHours ? Number(estimatedHours) : null,
        createdById: adminUser.id,
        companyId: ctx.companyId,
      },
    });

    await logApiCall(ctx.companyId, adminUser.id, 'WorkOrder', workOrder.id, `External API: Created WO ${workOrder.workOrderNumber}`);

    res.status(201).json({
      success: true,
      data: {
        workOrderId: workOrder.id,
        workOrderNumber: workOrder.workOrderNumber,
        status: workOrder.status,
        createdAt: workOrder.createdAt,
      },
    });
  } catch (error) {
    logger.error('External API: Failed to create work order', { error });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create work order' } });
  }
});

// ─── GET /work-orders — List Work Orders (paginated) ────────────────────

router.get('/work-orders', async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const db = getTenantPrisma(ctx.companyId);
    const { page = '1', limit = '20', status, facilityId } = req.query;
    const take = Math.min(Number(limit) || 20, 100);
    const skip = (Math.max(Number(page) || 1, 1) - 1) * take;

    const where: any = { deletedAt: null };
    if (status) where.status = status as string;
    if (facilityId) where.facilityId = facilityId as string;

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
          completedDate: true,
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      db.workOrder.count({ where }),
    ]);

    res.json({
      success: true,
      data: workOrders,
      pagination: { page: Number(page) || 1, limit: take, total, totalPages: Math.ceil(total / take) },
    });
  } catch (error) {
    logger.error('External API: Failed to list work orders', { error });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list work orders' } });
  }
});

// ─── GET /work-orders/:id — Get Single Work Order ───────────────────────

router.get('/work-orders/:id', async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const db = getTenantPrisma(ctx.companyId);

    const workOrder = await db.workOrder.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: {
        facility: { select: { id: true, name: true } },
        part: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } },
      },
    });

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

router.get('/facilities', async (req: Request, res: Response) => {
  try {
    const ctx = getApiCtx(res);
    const db = getTenantPrisma(ctx.companyId);

    const facilities = await db.facility.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        name: true,
        identifier: true,
        sector: true,
        isActive: true,
        createdAt: true,
      },
      orderBy: { name: 'asc' },
    });

    res.json({ success: true, data: facilities });
  } catch (error) {
    logger.error('External API: Failed to list facilities', { error });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list facilities' } });
  }
});

export default router;
