import { Router, Request, Response, NextFunction } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { purchaseOrderService } from '../services/purchaseOrderService';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { getTenantPrisma } from '../config/tenantPrisma';
import { UserRole, PurchaseOrderStatus } from '@prisma/client';
import { isAdminRole } from '../config/rbac';
import { assertFacilityAccess, getAssignedFacilityIds } from '../middleware/facilityAccess';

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
    const po = await db.purchaseOrder.findFirst({
      where: { id: req.params.id },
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
      const filters = {
        status: req.query.status as PurchaseOrderStatus | undefined,
        ...facilityScope,
        vendorName: req.query.vendorName as string | undefined,
        search: req.query.search as string | undefined,
        startDate: req.query.startDate ? new Date(req.query.startDate as string) : undefined,
        endDate: req.query.endDate ? new Date(req.query.endDate as string) : undefined
      };

      const result = await purchaseOrderService.getAll(
        db,
        req.user!.companyId,
        filters,
        { page, limit }
      );

      res.json({ success: true, data: result });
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
      res.json({ success: true, data: stats });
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

      res.json({ success: true, data: po });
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
    body('items.*.quantity').isInt({ min: 1 }).withMessage('Quantity must be at least 1'),
    body('items.*.unitPrice').isFloat({ min: 0 }).withMessage('Unit price must be positive')
  ],
  checkValidation,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!(await assertFacilityAccess(req.user!, req.body.facilityId))) {
        return res.status(403).json({
          error: { code: 'FACILITY_ACCESS_DENIED', message: 'You do not have access to this facility' }
        });
      }
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.create(
        db,
        req.user!.companyId,
        req.user!.id,
        req.body
      );

      res.status(201).json({ success: true, data: po });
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
    body('vendorName').optional().isString().trim().notEmpty(),
    body('vendorEmail').optional({ nullable: true }).isEmail().normalizeEmail(),
    body('vendorPhone').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('notes').optional({ nullable: true }).isString().isLength({ max: 5000 }),
    body('expectedDate').optional({ nullable: true }).isISO8601().toDate(),
    body('items').optional().isArray({ min: 1 }),
    body('items.*.partId').optional({ nullable: true }).isUUID(),
    body('items.*.description').optional().isString().trim().notEmpty(),
    body('items.*.quantity').optional().isInt({ min: 1 }),
    body('items.*.unitPrice').optional().isFloat({ min: 0 }),
  ],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.DRAFT]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.update(
        db,
        req.user!.companyId,
        req.params.id,
        req.body
      );

      res.json({ success: true, data: po });
    } catch (error) {
      next(error);
    }
  }
);

// DELETE /api/purchase-orders/:id - Delete PO (only DRAFT)
router.delete(
  '/:id',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID()],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.DRAFT]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      await purchaseOrderService.delete(
        db,
        req.user!.companyId,
        req.params.id
      );

      res.json({ success: true, message: 'Purchase order deleted' });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders/:id/submit - Submit for approval
router.post(
  '/:id/submit',
  authenticate,
  requireRole(UserRole.TECHNICIAN),
  [param('id').isUUID()],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.DRAFT]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.submit(
        db,
        req.user!.companyId,
        req.params.id
      );

      res.json({ success: true, data: po });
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
  [param('id').isUUID()],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.PENDING_APPROVAL]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.approve(
        db,
        req.user!.companyId,
        req.params.id,
        req.user!.id
      );

      res.json({ success: true, data: po });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders/:id/order - Mark as ordered
router.post(
  '/:id/order',
  authenticate,
  requireRole(UserRole.MANAGER),
  [param('id').isUUID()],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.APPROVED]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.order(
        db,
        req.user!.companyId,
        req.params.id
      );

      res.json({ success: true, data: po });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/purchase-orders/:id/receive - Receive items
router.post(
  '/:id/receive',
  authenticate,
  requireRole(UserRole.TECHNICIAN),
  [
    param('id').isUUID(),
    body('items').isArray({ min: 1 }).withMessage('At least one item is required'),
    body('items.*.itemId').isUUID().withMessage('Valid item ID is required'),
    body('items.*.receivedQty').isInt({ min: 1 }).withMessage('Received quantity must be at least 1')
  ],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.SENT, PurchaseOrderStatus.PARTIALLY_RECEIVED]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.receive(
        db,
        req.user!.companyId,
        req.params.id,
        req.user!.id,
        req.body.items
      );

      res.json({ success: true, data: po });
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
  [param('id').isUUID()],
  checkValidation,
  requirePurchaseOrderAccess,
  validatePOStatusChange([PurchaseOrderStatus.DRAFT, PurchaseOrderStatus.PENDING_APPROVAL, PurchaseOrderStatus.APPROVED]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const db = getTenantPrisma(req.user!.companyId);
      const po = await purchaseOrderService.cancel(
        db,
        req.user!.companyId,
        req.params.id
      );

      res.json({ success: true, data: po });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/purchase-orders/:id/pdf - Generate PDF
router.get(
  '/:id/pdf',
  authenticate,
  requireRole(UserRole.VIEWER),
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
