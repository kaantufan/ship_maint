import { Request, Response, NextFunction } from 'express';
import { Sector } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { isAdminRole } from '../config/rbac';

// Extend Express Request to include facility context
declare global {
  namespace Express {
    interface Request {
      facility?: {
        id: string;
        name: string;
        sector: Sector;
        companyId: string;
        isActive: boolean;
        slaEnabled: boolean;
      };
    }
  }
}

/**
 * Middleware that resolves facility context from the request.
 *
 * Extraction order:
 *   1. Route param `:facilityId`
 *   2. Query param `?facilityId=`
 *   3. Header `X-Facility-ID`
 *   4. Body field `facilityId`
 *
 * After resolution:
 *   - Verifies facility belongs to user's company
 *   - For non-admin users: verifies user has a FacilityAssignment
 *   - Sets `req.facility` for downstream handlers
 *
 * If no facilityId is found in the request, `req.facility` remains undefined.
 * Use `checkFacilityFeature()` after this middleware to enforce feature gating.
 */
export async function facilityResolver(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const facilityId =
      req.params.facilityId ||
      (req.query.facilityId as string) ||
      req.headers['x-facility-id'] as string ||
      req.body?.facilityId;

    // No facility context needed — skip
    if (!facilityId) {
      next();
      return;
    }

    if (!req.user) {
      res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
      return;
    }

    const db = getTenantPrisma(req.user.companyId);

    // Load facility with minimal fields
    const facility = await db.facility.findFirst({
      where: {
        id: facilityId,
        companyId: req.user.companyId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        sector: true,
        companyId: true,
        isActive: true,
        slaEnabled: true,
      },
    });

    if (!facility) {
      res.status(404).json({
        error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found or not in your company' },
      });
      return;
    }

    if (!facility.isActive) {
      res.status(403).json({
        error: { code: 'FACILITY_INACTIVE', message: 'This facility is inactive' },
      });
      return;
    }

    // Admin roles can access all facilities within their company
    if (!isAdminRole(req.user.role)) {
      const assignment = await db.facilityAssignment.findFirst({
        where: { userId: req.user.id, facilityId: facility.id },
      });

      if (!assignment) {
        res.status(403).json({
          error: { code: 'NO_FACILITY_ACCESS', message: 'You do not have access to this facility' },
        });
        return;
      }
    }

    req.facility = facility;
    next();
  } catch {
    res.status(500).json({ error: { code: 'FACILITY_RESOLVE_FAILED', message: 'Failed to resolve facility context' } });
  }
}
