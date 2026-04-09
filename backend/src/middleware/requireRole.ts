import { Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';
import { isRoleAtLeast } from '../config/rbac';

/**
 * Middleware that enforces minimum role level.
 * Uses the V6 6-role hierarchy: SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER
 *
 * Usage:
 *   router.post('/work-orders', requireRole('TECHNICIAN'), createWorkOrder);
 *   router.delete('/facilities/:id', requireRole('ADMIN'), deleteFacility);
 */
export function requireRole(minimumRole: UserRole | keyof typeof UserRole) {
  const role = (typeof minimumRole === 'string' ? UserRole[minimumRole as keyof typeof UserRole] : minimumRole) as UserRole;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
      return;
    }

    if (!isRoleAtLeast(req.user.role, role)) {
      res.status(403).json({
        error: {
          code: 'INSUFFICIENT_ROLE',
          message: `This action requires at least ${role} role`,
        },
      });
      return;
    }

    next();
  };
}
