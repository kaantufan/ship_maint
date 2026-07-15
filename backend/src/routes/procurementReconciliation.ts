import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { UserRole } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { reconcileProcurement } from '../services/procurementReconciliationService';
import { errorResponse } from '../utils/errors';
import logger from '../config/logger';

const router = Router();

router.get('/', authenticate, requireRole(UserRole.MANAGER), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const purchaseOrderId = typeof req.query.purchaseOrderId === 'string' ? req.query.purchaseOrderId.trim() : undefined;
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId.trim() : undefined;
    const report = await reconcileProcurement(getTenantPrisma(user.companyId), { companyId: user.companyId, purchaseOrderId, facilityId });
    // Reconciliation is a read/report operation. Drift is returned as a
    // 200 report so operators can investigate; it is never silently repaired.
    res.status(200).json({ success: true, data: report });
  } catch (error) {
    logger.error('Procurement reconciliation failed', { error });
    if (error && typeof error === 'object' && 'statusCode' in error && 'code' in error && 'message' in error) {
      const typed = error as { statusCode: number; code: string; message: string };
      errorResponse(res, typed.statusCode, typed.message, typed.code);
      return;
    }
    errorResponse(res, 500, 'Procurement reconciliation failed', 'PROCUREMENT_RECONCILIATION_FAILED');
  }
});

export default router;
