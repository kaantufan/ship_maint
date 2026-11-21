import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { UserRole } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { listProcurementInbox, countProcurementApprovals, type ProcurementInboxView } from '../services/procurementInboxService';
import { errorResponse } from '../utils/errors';
import logger from '../config/logger';
import { isRoleAtLeast } from '../config/rbac';

const router = Router();

function actor(req: Request) {
  const user = req.user!;
  return { id: user.id, companyId: user.companyId, name: user.name, role: user.role };
}

function sendError(res: Response, error: unknown): void {
  if (error && typeof error === 'object' && 'statusCode' in error && 'code' in error && 'message' in error) {
    const typed = error as { statusCode: number; code: string; message: string };
    if (typed.statusCode >= 400 && typed.statusCode < 600) {
      errorResponse(res, typed.statusCode, typed.message, typed.code);
      return;
    }
  }
  if (error && typeof error === 'object' && 'status' in error && 'code' in error && 'message' in error) {
    const typed = error as { status: number; code: string; message: string };
    if (typed.status >= 400 && typed.status < 600) {
      errorResponse(res, typed.status, typed.message, typed.code);
      return;
    }
  }
  logger.error('Procurement inbox operation failed', { error });
  errorResponse(res, 500, 'Procurement inbox operation failed', 'PROCUREMENT_INBOX_FAILED');
}

function parseView(value: unknown): ProcurementInboxView {
  if (value === undefined) return 'pending-approvals';
  if (value === 'pending-approvals' || value === 'pending' || value === 'approvals') return 'pending-approvals';
  if (value === 'my-requests' || value === 'requests') return 'my-requests';
  if (value === 'purchase-orders' || value === 'orders') return 'purchase-orders';
  throw Object.assign(new Error('Invalid procurement inbox view'), { statusCode: 400, code: 'INVALID_INBOX_VIEW' });
}

router.get('/count', authenticate, async (req: Request, res: Response) => {
  try {
    const current = actor(req);
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId.trim() : undefined;
    const count = await countProcurementApprovals(getTenantPrisma(current.companyId), current, facilityId);
    res.json({ success: true, data: { count } });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/', authenticate, async (req: Request, res: Response) => {
  try {
    const current = actor(req);
    const view = parseView(req.query.view);
    // Same VIEWER floor as GET /purchase-orders; REQUESTER keeps its own-request view.
    if (view === 'purchase-orders' && !isRoleAtLeast(current.role, UserRole.VIEWER)) {
      errorResponse(res, 403, 'Purchase orders are not available for this role', 'INSUFFICIENT_ROLE');
      return;
    }
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId.trim() : undefined;
    const data = await listProcurementInbox(getTenantPrisma(current.companyId), current, { view, facilityId });
    res.json({ success: true, data: { view, items: data } });
  } catch (error) {
    sendError(res, error);
  }
});

// An emergency administrator action is intentionally not exposed here. The
// inbox is a discoverability surface and counts only ordinary approver rules.
// Keep this route manager/admin readable; VIEWER/REQUESTER can still use their
// own-request view through the same endpoint.
router.get('/approvals', authenticate, async (req: Request, res: Response) => {
  if (!([UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as string[]).includes(req.user!.role)) {
    errorResponse(res, 403, 'Approval inbox is not available for this role', 'PROCUREMENT_APPROVAL_INBOX_FORBIDDEN');
    return;
  }
  try {
    const current = actor(req);
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId.trim() : undefined;
    const items = await listProcurementInbox(getTenantPrisma(current.companyId), current, { view: 'pending-approvals', facilityId });
    res.json({ success: true, data: { view: 'pending-approvals', items } });
  } catch (error) {
    sendError(res, error);
  }
});

export default router;
