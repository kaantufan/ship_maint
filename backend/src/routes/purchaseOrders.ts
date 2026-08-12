import { Router, Request, Response, NextFunction } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { purchaseOrderService } from '../services/purchaseOrderService';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { getTenantPrisma } from '../config/tenantPrisma';
import { UserRole, PurchaseOrderStatus } from '@prisma/client';
import { isAdminRole } from '../config/rbac';
import { assertFacilityAccess, getAssignedFacilityIds } from '../middleware/facilityAccess';
import { receivePurchaseOrder } from '../services/purchaseReceiptService';
import { parseMoneyDecimalString, parseQuantityDecimalString } from '../lib/decimalString';
import {
  approvePurchaseOrderDurable,
  cancelPurchaseOrderDurable,
  createPurchaseOrderDurable,
  rejectPurchaseOrderDurable,
  reopenPurchaseOrderDurable,
  sendPurchaseOrderDurable,
  submitPurchaseOrderDurable,
  updatePurchaseOrderDraftDurable,
  mapPurchaseOrderItemInventoryDurable,
} from '../services/procurementWorkflowService';
import { resolvePurchaseOrderAllowedActions } from '../services/procurementAuthorizationService';
import {
  canSeePurchaseOrderCommercial,
  serializePurchaseOrderForActor,
  serializePurchaseOrderReceiptForActor,
  serializePurchaseOrderStatsForActor,
} from '../services/procurementResponsePolicy';

const router = Router();

// v7.3 B4: express-validator chains were declared but their results were never
// checked, so e.g. GET /purchase-orders/create reached the service with the
// literal string "create" as an id and blew up with a 500. This middleware
// turns validator failures into a proper 400.
const checkValidation = (req: Request, res: Response, next: NextFunction) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request parameters' }
    });
  }
  next();
};

// Validation helpers
const validatePOStatusChange = (allowedStatuses: PurchaseOrderStatus[]) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await db.purchaseOrder.findFirst({
        where: { id: req.params.id, companyId: req.user!.companyId }
      });

      if (!po) {
        return res.status(404).json({
          error: { code: 'PURCHASE_ORDER_NOT_FOUND', message: 'Purchase order not found' }
        });
      }

      if (!allowedStatuses.includes(po.status)) {
        return res.status(400).json({
          error: {
            code: 'INVALID_PURCHASE_ORDER_STATUS',
            message: `Cannot perform this action on a ${po.status} purchase order`
          }
        });
      }

      next();
    } catch (error) {
      next(error);
    }
  };
};

const resolveFacilityScope = async (req: Request, res: Response) => {
  const facilityId = req.query.facilityId as string | undefined;
  if (facilityId && !(await assertFacilityAccess(req.user!, facilityId))) {
    res.status(403).json({
      error: { code: 'FACILITY_ACCESS_DENIED', message: 'You do not have access to this facility' }
    });
    return null;
  }

  return {
    facilityId,
    facilityIds: !facilityId && !isAdminRole(req.user!.role)
      ? await getAssignedFacilityIds(req.user!)
      : undefined,
  };
};

const requirePurchaseOrderAccess = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getTenantPrisma(req.user!.companyId);
    const purchaseOrderId = req.params.id ?? req.params.purchaseOrderId;
    const po = await db.purchaseOrder.findFirst({
      where: { id: purchaseOrderId, companyId: req.user!.companyId },
      select: { facilityId: true },
    });
    if (!po) {
      return res.status(404).json({
        error: { code: 'PURCHASE_ORDER_NOT_FOUND', message: 'Purchase order not found' }
      });
    }
    if (!(await assertFacilityAccess(req.user!, po.facilityId))) {
      return res.status(403).json({
        error: { code: 'FACILITY_ACCESS_DENIED', message: 'You do not have access to this facility' }
      });
    }
    next();
  } catch (error) {
    next(error);
  }
};

function procurementActor(req: Request) {
  const user = req.user!;
  return { id: user.id, companyId: user.companyId, name: user.name, role: user.role };
}

function serializePurchaseOrderCommand(req: Request, command: { result: unknown; replayed: boolean; commandId: string }) {
  return {
    ...command,
    result: serializePurchaseOrderForActor(procurementActor(req), command.result as Record<string, any>),
  };
}

function requireIdempotencyKey(req: Request, res: Response): string | null {
  const key = req.header('Idempotency-Key');
  if (!key || !key.trim()) {
    res.status(400).json({
      error: { code: 'PROCUREMENT_IDEMPOTENCY_REQUIRED', message: 'Idempotency-Key header is required' },
    });
    return null;
  }
  return key.trim();
}

/**
 * Decimal quantities and money are canonical strings on the HTTP wire.
 * Reject every JSON number so binary floating-point values cannot enter the
 * commercial command or its idempotency hash.
 */
const canonicalQuantity = (value: unknown): boolean => {
  try {
    parseQuantityDecimalString(value);
    return true;
  } catch {
    return false;
  }
};

const canonicalMoney = (value: unknown): boolean => {
  try {
    parseMoneyDecimalString(value);
    return true;
  } catch {
    return false;
  }
};

// GET /api/purchase-orders - List all POs
router.get(
  '/',
  authenticate,
  requireRole(UserRole.VIEWER),
  [
    query('page').optional().isInt({ min: 1 }).toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('status').optional().isIn(Object.values(PurchaseOrderStatus)),
    query('vendorName').optional().isString().trim().isLength({ max: 200 }),
    query('search').optional().isString().trim().isLength({ max: 200 }),
    query('facilityId').optional().isUUID(),
    query('startDate').optional().isISO8601(),
    query('endDate').optional().isISO8601()
  ],
  checkValidation,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const facilityScope = await resolveFacilityScope(req, res);
      if (!facilityScope) return;
      const db = getTenantPrisma(req.user!.companyId);
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const actor = procurementActor(req);
      if (req.query.vendorName && !canSeePurchaseOrderCommercial(actor)) {
        return res.status(403).json({
          error: { code: 'PROCUREMENT_COMMERCIAL_FILTER_FORBIDDEN', message: 'Commercial purchase-order filters require manager permission' },
        });
      }
      const filters = {
        status: req.query.status as PurchaseOrderStatus | undefined,
        ...facilityScope,
        vendorName: req.query.vendorName as string | undefined,
        search: req.query.search as string | undefined,
        canSeeCommercial: canSeePurchaseOrderCommercial(actor),
        startDate: req.query.startDate ? new Date(req.query.startDate as string) : undefined,
        endDate: req.query.endDate ? new Date(req.query.endDate as string) : undefined
      };

      const result = await purchaseOrderService.getAll(
        db,
        req.user!.companyId,
        filters,
        { page, limit }
      );

      res.json({
        success: true,
        data: {
          items: result.items.map((purchaseOrder) => serializePurchaseOrderForActor(actor, purchaseOrder)),
          total: result.total,
          page: result.page,
          limit: result.limit,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/purchase-orders/stats - Facility-scoped PO summary
router.get(
  '/stats',
  authenticate,
  requireRole(UserRole.VIEWER),
  [query('facilityId').optional().isUUID()],
  checkValidation,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const facilityScope = await resolveFacilityScope(req, res);
      if (!facilityScope) return;
      const db = getTenantPrisma(req.user!.companyId);
      const stats = await purchaseOrderService.getStats(
        db,
        req.user!.companyId,
        facilityScope.facilityId,
        facilityScope.facilityIds
      );
      res.json({ success: true, data: serializePurchaseOrderStatsForActor(procurementActor(req), stats) });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/purchase-orders/:id - Get PO details
router.get(
  '/:id',
  authenticate,
  requireRole(UserRole.VIEWER),
  [param('id').isUUID()],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.getById(
        db,
        req.user!.companyId,
        req.params.id
      );
      const allowedActions = await resolvePurchaseOrderAllowedActions(db, procurementActor(req), po);

      res.json({ success: true, data: { ...serializePurchaseOrderForActor(procurementActor(req), po), allowedActions } });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders - Create new PO
router.post(
  '/',
  authenticate,
  requireRole(UserRole.TECHNICIAN),
  [
    body('facilityId').isUUID().withMessage('Valid facility ID is required'),
    body('vendorName').trim().notEmpty().withMessage('Vendor name is required'),
    body('vendorEmail').optional({ nullable: true }).isEmail().normalizeEmail(),
    body('vendorPhone').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('notes').optional({ nullable: true }).isString().isLength({ max: 5000 }),
    body('expectedDate').optional({ nullable: true }).isISO8601().toDate(),
    body('items').isArray({ min: 1 }).withMessage('At least one item is required'),
    body('items.*.partId').optional({ nullable: true }).isUUID(),
    body('items.*.description').trim().notEmpty().withMessage('Item description is required'),
    body('items.*.quantity').custom(canonicalQuantity).withMessage('Quantity must be a canonical positive decimal string'),
    body('items.*.unitPrice').custom(canonicalMoney).withMessage('Unit price must be a canonical decimal amount')
  ],
  checkValidation,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const db = getTenantPrisma(req.user!.companyId);
      const command = await createPurchaseOrderDurable(
        db,
        procurementActor(req),
        req.body,
        key,
      );

      const response = serializePurchaseOrderCommand(req, command);
      res.status(201).json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  }
);

// PUT /api/purchase-orders/:id - Update PO (only DRAFT)
router.put(
  '/:id',
  authenticate,
  requireRole(UserRole.TECHNICIAN),
  [
    param('id').isUUID(),
    body('expectedVersion').isInt({ min: 1 }).toInt(),
    body('vendorName').optional().isString().trim().notEmpty(),
    body('vendorEmail').optional({ nullable: true }).isEmail().normalizeEmail(),
    body('vendorPhone').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('notes').optional({ nullable: true }).isString().isLength({ max: 5000 }),
    body('expectedDate').optional({ nullable: true }).isISO8601().toDate(),
    body('items').optional().isArray({ min: 1 }),
    body('items.*.partId').optional({ nullable: true }).isUUID(),
    body('items.*.description').optional().isString().trim().notEmpty(),
    body('items.*.quantity').optional().custom(canonicalQuantity).withMessage('Quantity must be a canonical positive decimal string'),
    body('items.*.unitPrice').optional().custom(canonicalMoney).withMessage('Unit price must be a canonical decimal amount'),
  ],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.DRAFT]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const { expectedVersion, ...changes } = req.body as Record<string, unknown>;
      const command = await updatePurchaseOrderDraftDurable(
        db,
        procurementActor(req),
        req.params.id,
        expectedVersion,
        changes,
        key,
      );

      const response = serializePurchaseOrderCommand(req, command);
      res.json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  }
);

// DELETE /api/purchase-orders/:id - Legacy hard-delete is intentionally disabled.
// Purchase orders are durable commercial records; callers must use the
// versioned, idempotent and audited cancel transition instead.
router.delete(
  '/:id',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID()],
  checkValidation,
  (_req: Request, res: Response) => {
    res.status(410).json({
      error: {
        code: 'PROCUREMENT_LEGACY_MUTATOR_DISABLED',
        message: 'Purchase order deletion is disabled; use the audited cancel transition',
      },
    });
  }
);

// POST /api/purchase-orders/:id/submit - Submit for approval
router.post(
  '/:id/submit',
  authenticate,
  requireRole(UserRole.TECHNICIAN),
  [param('id').isUUID(), body('expectedVersion').isInt({ min: 1 })],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const db = getTenantPrisma(req.user!.companyId);
      const command = await submitPurchaseOrderDurable(
        db,
        procurementActor(req),
        req.params.id,
        req.body.expectedVersion,
        key,
      );

      const response = serializePurchaseOrderCommand(req, command);
      res.json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders/:id/approve - Approve PO
router.post(
  '/:id/approve',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID(), body('expectedVersion').isInt({ min: 1 })],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const db = getTenantPrisma(req.user!.companyId);
      const command = await approvePurchaseOrderDurable(
        db,
        procurementActor(req),
        req.params.id,
        req.body.expectedVersion,
        key,
      );

      const response = serializePurchaseOrderCommand(req, command);
      res.json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders/:id/reject - Reject a pending PO with a durable command
router.post(
  '/:id/reject',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID(), body('expectedVersion').isInt({ min: 1 }), body('reason').isString().trim().isLength({ min: 1, max: 1000 })],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const db = getTenantPrisma(req.user!.companyId);
      const command = await rejectPurchaseOrderDurable(
        db,
        procurementActor(req),
        req.params.id,
        req.body.expectedVersion,
        req.body.reason,
        key,
      );

      const response = serializePurchaseOrderCommand(req, command);
      res.json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  },
);

// POST /api/purchase-orders/:id/reopen - Return a rejected PO to draft
router.post(
  '/:id/reopen',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID(), body('expectedVersion').isInt({ min: 1 })],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const command = await reopenPurchaseOrderDurable(
        getTenantPrisma(req.user!.companyId),
        procurementActor(req),
        req.params.id,
        req.body.expectedVersion,
        key,
      );
      const response = serializePurchaseOrderCommand(req, command);
      res.json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  },
);

// POST /api/purchase-orders/:id/order - Mark as ordered
router.post(
  '/:id/order',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID(), body('expectedVersion').isInt({ min: 1 })],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const db = getTenantPrisma(req.user!.companyId);
      const command = await sendPurchaseOrderDurable(
        db,
        procurementActor(req),
        req.params.id,
        req.body.expectedVersion,
        key,
      );

      const response = serializePurchaseOrderCommand(req, command);
      res.json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders/:purchaseOrderId/items/:itemId/inventory-mapping
// Legacy converted requests have no audited receipt destination. A manager
// resolves that historical ambiguity once; the service owns the CAS + audit.
router.post(
  '/:purchaseOrderId/items/:itemId/inventory-mapping',
  authenticate,
  requireRole(UserRole.MANAGER),
  [
    param('purchaseOrderId').isUUID(),
    param('itemId').isUUID(),
    body('inventoryItemId').isUUID(),
    body('expectedItemVersion').isInt({ min: 1 }).toInt(),
    body('idempotencyKey').isString().trim().isLength({ min: 1, max: 200 }).matches(/^[\x21-\x7E]+$/),
  ],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const command = await mapPurchaseOrderItemInventoryDurable(
        getTenantPrisma(req.user!.companyId),
        procurementActor(req),
        req.params.purchaseOrderId,
        req.params.itemId,
        req.body,
      );
      // This result deliberately contains only the audited mapping fields;
      // commercial data remains behind the existing role-shaped PO serializer.
      res.json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
      next(error);
    }
  },
);

// POST /api/purchase-orders/:id/receive - Receive items
router.post(
  '/:id/receive',
  authenticate,
  requireRole(UserRole.MANAGER),
  [
    param('id').isUUID(),
    body('expectedPurchaseOrderVersion').isInt({ min: 1 }).toInt(),
    body('items').isArray({ min: 1 }).withMessage('At least one item is required'),
    body('items.*.purchaseOrderItemId').isUUID().withMessage('Valid purchase-order item ID is required'),
    body('items.*.quantity').isString().matches(/^(0|[1-9]\d*)(?:\.\d*[1-9])?$/).withMessage('Quantity must be a canonical decimal string'),
    body('items.*.expectedReceivedQuantity').isString().matches(/^(0|[1-9]\d*)(?:\.\d*[1-9])?$/).withMessage('Expected received quantity must be a canonical decimal string'),
    // A part/BOM relationship is not a receipt destination. Operators must
    // select the concrete stock item for every stock-linked PO line.
    body('items.*.inventoryItemId').optional().isUUID().withMessage('Valid inventory item mapping is required'),
    body('items.*.expectedInventoryVersion').optional().isInt({ min: 1 }).toInt(),
  ],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const idempotencyKey = req.header('Idempotency-Key');
      if (!idempotencyKey) {
        return res.status(400).json({ error: { code: 'PROCUREMENT_IDEMPOTENCY_REQUIRED', message: 'Idempotency-Key header is required' } });
      }
      const command = await receivePurchaseOrder(
        db,
        { id: req.user!.id, companyId: req.user!.companyId, name: req.user!.name, role: req.user!.role },
        req.params.id,
        req.body,
        idempotencyKey,
      );

      res.json({
        success: true,
        data: serializePurchaseOrderReceiptForActor(procurementActor(req), command.result as Record<string, any>),
        replayed: command.replayed,
        commandId: command.commandId,
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders/:id/cancel - Cancel PO
router.post(
  '/:id/cancel',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID(), body('expectedVersion').isInt({ min: 1 })],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = requireIdempotencyKey(req, res);
      if (!key) return;
      const db = getTenantPrisma(req.user!.companyId);
      const command = await cancelPurchaseOrderDurable(
        db,
        procurementActor(req),
        req.params.id,
        req.body.expectedVersion,
        key,
      );

      const response = serializePurchaseOrderCommand(req, command);
      res.json({ success: true, data: response.result, replayed: response.replayed, commandId: response.commandId });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/purchase-orders/:id/pdf - Generate PDF
router.get(
  '/:id/pdf',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID()],
  checkValidation,
  requirePurchaseOrderAccess,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const pdf = await purchaseOrderService.generatePdf(
        db,
        req.user!.companyId,
        req.params.id
      );

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="purchase-order-${req.params.id}.pdf"`);
      res.send(pdf);
    } catch (error) {
      next(error);
    }
  }
);

export default router;
