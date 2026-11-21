import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { UserRole } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { reconcileProcurement } from '../services/procurementReconciliationService';
import { errorResponse } from '../utils/errors';
import logger from '../config/logger';
import { isAdminRole } from '../config/rbac';
import { assertFacilityAccess, getAssignedFacilityIds } from '../middleware/facilityAccess';

const router = Router();

router.get('/', authenticate, requireRole(UserRole.MANAGER), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const purchaseOrderId = typeof req.query.purchaseOrderId === 'string' ? req.query.purchaseOrderId.trim() : undefined;
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId.trim() : undefined;
    // Managers reconcile only facilities they are assigned to; admins stay company-wide.
    let facilityIds: string[] | undefined;
    if (!isAdminRole(user.role)) {
      if (facilityId && !(await assertFacilityAccess(user, facilityId))) {
        errorResponse(res, 403, 'Access denied to this facility', 'FACILITY_ACCESS_DENIED');
        return;
      }
      if (!facilityId) facilityIds = await getAssignedFacilityIds(user);
    }
    const report = await reconcileProcurement(getTenantPrisma(user.companyId), { companyId: user.companyId, purchaseOrderId, facilityId, facilityIds });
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
