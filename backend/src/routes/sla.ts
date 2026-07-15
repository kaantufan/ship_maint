import { NextFunction, Request, Response, Router } from 'express';
import { Prisma, UserRole } from '@prisma/client';
import { authenticate, checkFacilityModule, requireRole } from '../middleware';
import { getTenantPrisma } from '../config/tenantPrisma';
import { isAdminRole } from '../config/rbac';
import { CAPABILITY_KEYS, getFacilityCapabilities } from '../services/capabilityService';
import * as slaService from '../services/slaService';

const router = Router();

function respondError(res: Response, error: unknown, fallback: string) {
  if (error instanceof slaService.SLAServiceError) {
    return res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      return res.status(409).json({ error: { code: 'SLA_CONFIG_CONFLICT', message: 'An active SLA config already exists for this facility' } });
    }
    if (error.code === 'P2025') {
      return res.status(404).json({ error: { code: 'SLA_RESOURCE_NOT_FOUND', message: 'SLA resource not found' } });
    }
  }
  const prismaCode = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
  if (prismaCode === 'P2002') {
    return res.status(409).json({ error: { code: 'SLA_CONFIG_CONFLICT', message: 'An active SLA config already exists for this facility' } });
  }
  if (prismaCode === 'P2025') {
    return res.status(404).json({ error: { code: 'SLA_RESOURCE_NOT_FOUND', message: 'SLA resource not found' } });
  }
  return res.status(500).json({ error: { code: 'SLA_OPERATION_FAILED', message: fallback } });
}

/**
 * Resolve an SLA facility with the same visibility boundary as the resource
 * itself.  The generic facilityResolver intentionally distinguishes
 * "facility exists but is not assigned" (403) from "facility is missing"
 * (404), which is useful for ordinary facility navigation but leaks the
 * existence of a facility when an attacker probes an SLA URL.  SLA endpoints
 * use this metadata-safe variant: an unassigned, inactive, deleted, or
 * cross-tenant facility is indistinguishable from a missing one.
 */
async function findVisibleSlaFacility(user: NonNullable<Request['user']>, facilityId: string) {
  const db = getTenantPrisma(user.companyId);
  return db.facility.findFirst({
    where: {
      id: facilityId,
      companyId: user.companyId,
      deletedAt: null,
      isActive: true,
      ...(isAdminRole(user.role)
        ? {}
        : { assignments: { some: { userId: user.id, companyId: user.companyId } } }),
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
}

function requestedFacilityId(req: Request): string | undefined {
  const value = req.params.facilityId
    || (typeof req.query.facilityId === 'string' ? req.query.facilityId : undefined)
    || (typeof req.headers['x-facility-id'] === 'string' ? req.headers['x-facility-id'] : undefined)
    || (typeof req.body?.facilityId === 'string' ? req.body.facilityId : undefined);
  return value?.trim() || undefined;
}

const resolveSLAFacilityContext = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
      return;
    }
    const facilityId = requestedFacilityId(req);
    // Let the module guard produce the canonical missing-context response.
    if (!facilityId) {
      next();
      return;
    }
    const facility = await findVisibleSlaFacility(req.user, facilityId);
    if (!facility) {
      res.status(404).json({ error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' } });
      return;
    }
    req.facility = facility;
    next();
  } catch {
    res.status(500).json({ error: { code: 'FACILITY_RESOLVE_FAILED', message: 'Failed to resolve facility context' } });
  }
};

const resolveSLAContext = [
  resolveSLAFacilityContext,
  checkFacilityModule('SLA'),
] as Array<(req: Request, res: Response, next: NextFunction) => unknown>;

type SlaCapability = 'read' | 'configure';

/**
 * Capability checks live beside the role checks.  `status` is intentionally
 * separate: REQUESTER may read only the parent-authorized status projection,
 * never config thresholds or breach details.
 */
function requireSlaCapability(capability: SlaCapability) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
      return;
    }
    if (!req.facility) {
      res.status(400).json({ error: { code: 'NO_FACILITY_CONTEXT', message: 'Facility context is required' } });
      return;
    }
    const capabilities = getFacilityCapabilities(
      { role: req.user.role, rank: req.user.rank },
      { sector: req.facility.sector, slaEnabled: req.facility.slaEnabled },
    );
    const key = capability === 'configure' ? CAPABILITY_KEYS.SLA_CONFIGURE : CAPABILITY_KEYS.SLA_READ;
    if (!capabilities[key]) {
      res.status(403).json({ error: { code: 'INSUFFICIENT_CAPABILITY', message: 'SLA capability is not available for this user' } });
      return;
    }
    next();
  };
}

/**
 * Configuration resource URLs must reject the platform SUPER_ADMIN before
 * looking up a config or its facility.  Otherwise an existing-vs-missing
 * resource probe can be distinguished by the later capability/context
 * response.  The service repeats this exact check for non-HTTP callers.
 */
function requireExactSlaConfigureRole(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
    return;
  }
  if (req.user.role !== UserRole.ADMIN) {
    const code = req.user.role === UserRole.SUPER_ADMIN ? 'INSUFFICIENT_CAPABILITY' : 'INSUFFICIENT_ROLE';
    res.status(403).json({
      error: {
        code,
        message: 'SLA configuration is available only to the tenant ADMIN role',
      },
    });
    return;
  }
  next();
}

function requireSlaStatusCapability(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
    return;
  }
  if (!req.facility) {
    res.status(400).json({ error: { code: 'NO_FACILITY_CONTEXT', message: 'Facility context is required' } });
    return;
  }
  const capabilities = getFacilityCapabilities(
    { role: req.user.role, rank: req.user.rank },
    { sector: req.facility.sector, slaEnabled: req.facility.slaEnabled },
  );
  // REQUESTER is deliberately allowed here; the service returns only the
  // status projection and the parent/facility checks are still mandatory.
  if (!capabilities[CAPABILITY_KEYS.SLA_READ] && req.user.role !== UserRole.REQUESTER) {
    res.status(403).json({ error: { code: 'INSUFFICIENT_CAPABILITY', message: 'SLA status capability is not available for this user' } });
    return;
  }
  next();
}

/** Resolve a facility through the protected parent for resource URLs. */
function resolveResourceSLAContext(resource: 'config' | 'workOrder' | 'attach') {
  const resolveParent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        res.status(401).json({ error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' } });
        return;
      }

      const db = getTenantPrisma(req.user.companyId);
      const parent = resource === 'config'
        ? await db.sLAConfig.findFirst({
            where: { id: req.params.id, companyId: req.user.companyId, facilityId: { not: null } },
            select: { facilityId: true },
          })
        : await db.workOrder.findFirst({
            where: {
              id: resource === 'attach' ? req.body?.workOrderId : req.params.woId,
              companyId: req.user.companyId,
              // Work orders are soft-deleted.  Keep deleted parents
              // indistinguishable from missing/cross-scope parents at the
              // route boundary; otherwise an attacker could still discover
              // an archived work-order ID through SLA status/attach probes.
              deletedAt: null,
            },
            select: { facilityId: true },
          });

      if (!parent?.facilityId) {
        res.status(404).json({ error: { code: 'SLA_RESOURCE_NOT_FOUND', message: 'SLA resource not found' } });
        return;
      }

      // Resolve the parent facility through the actor-scoped predicate above,
      // rather than passing it to the generic resolver.  This turns a valid
      // resource in another assigned facility into the same 404 as a missing
      // resource and also fails closed for inactive/deleted facilities.
      const facility = await findVisibleSlaFacility(req.user, parent.facilityId);
      if (!facility) {
        res.status(404).json({ error: { code: 'SLA_RESOURCE_NOT_FOUND', message: 'SLA resource not found' } });
        return;
      }
      req.facility = facility;

      if (resource === 'attach') {
        req.body = { ...(req.body ?? {}), facilityId: parent.facilityId };
      } else {
        req.query = { ...req.query, facilityId: parent.facilityId } as typeof req.query;
      }
      next();
    } catch {
      res.status(500).json({ error: { code: 'SLA_CONTEXT_FAILED', message: 'Failed to resolve SLA resource context' } });
    }
  };

  return [resolveParent, checkFacilityModule('SLA')] as Array<(req: Request, res: Response, next: NextFunction) => unknown>;
}

function validateAttachBody(req: Request, res: Response, next: NextFunction): void {
  const { workOrderId, slaConfigId } = req.body ?? {};
  if (typeof workOrderId !== 'string' || workOrderId.trim().length === 0 || typeof slaConfigId !== 'string' || slaConfigId.trim().length === 0) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'workOrderId and slaConfigId are required non-empty strings' } });
    return;
  }
  next();
}

// Config details are administrative data. Managers can read scoped breach
// statuses, but cannot list/read or mutate thresholds.
router.get('/', authenticate, requireRole('ADMIN'), requireExactSlaConfigureRole, ...resolveSLAContext, requireSlaCapability('configure'), async (req, res) => {
  try {
    const configs = await slaService.listSLAConfigs(req.user!, req.facility!.id);
    res.json({ success: true, data: configs });
  } catch (error) {
    respondError(res, error, 'Failed to fetch SLA configs');
  }
});

router.get('/breaches', authenticate, requireRole('MANAGER'), ...resolveSLAContext, requireSlaCapability('read'), async (req, res) => {
  try {
    const breaches = await slaService.checkSLABreaches(req.user!, req.facility!.id);
    res.json({ success: true, data: breaches });
  } catch (error) {
    respondError(res, error, 'Failed to check SLA breaches');
  }
});

router.get('/work-orders/:woId', authenticate, ...resolveResourceSLAContext('workOrder'), requireSlaStatusCapability, async (req, res) => {
  try {
    const tracking = await slaService.getWorkOrderSLA(req.user!, req.params.woId);
    if (!tracking) {
      res.status(404).json({ error: { code: 'SLA_TRACKING_NOT_FOUND', message: 'SLA tracking not found' } });
      return;
    }
    res.json({ success: true, data: tracking });
  } catch (error) {
    respondError(res, error, 'Failed to fetch SLA tracking');
  }
});

router.get('/:id', authenticate, requireRole('ADMIN'), requireExactSlaConfigureRole, ...resolveResourceSLAContext('config'), requireSlaCapability('configure'), async (req, res) => {
  try {
    const config = await slaService.getSLAConfigById(req.user!, req.params.id);
    res.json({ success: true, data: config });
  } catch (error) {
    respondError(res, error, 'Failed to fetch SLA config');
  }
});

router.post('/', authenticate, requireRole('ADMIN'), requireExactSlaConfigureRole, ...resolveSLAContext, requireSlaCapability('configure'), async (req, res) => {
  try {
    const config = await slaService.createSLAConfig(req.user!, {
      ...req.body,
      facilityId: req.facility!.id,
    });
    res.status(201).json({ success: true, data: config });
  } catch (error) {
    respondError(res, error, 'Failed to create SLA config');
  }
});

router.put('/:id', authenticate, requireRole('ADMIN'), requireExactSlaConfigureRole, ...resolveResourceSLAContext('config'), requireSlaCapability('configure'), async (req, res) => {
  try {
    const config = await slaService.updateSLAConfig(req.user!, req.params.id, req.body);
    res.json({ success: true, data: config });
  } catch (error) {
    respondError(res, error, 'Failed to update SLA config');
  }
});

router.post('/attach', authenticate, requireRole('MANAGER'), validateAttachBody, ...resolveResourceSLAContext('attach'), requireSlaCapability('read'), async (req, res) => {
  try {
    const tracking = await slaService.attachSLAToWorkOrder(req.user!, req.body.workOrderId, req.body.slaConfigId);
    res.status(201).json({ success: true, data: tracking });
  } catch (error) {
    respondError(res, error, 'Failed to attach SLA to work order');
  }
});

export default router;
