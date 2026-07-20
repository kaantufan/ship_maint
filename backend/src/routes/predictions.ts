import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, facilityResolver } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import {
  assertWorkOrderAccess,
  getAccessiblePartFacilityId,
} from '../middleware/facilityAccess';
import {
  predictFailure,
  REQUIRED_FAILURE_WORK_ORDERS,
} from '../services/ai/failurePrediction';
import { forecastCosts } from '../services/ai/costForecast';
import { predictPartsDemand } from '../services/ai/partsDemand';
import { optimizePMInterval, REQUIRED_PM_RECORDS } from '../services/ai/optimalPM';
import { matchTechnicians } from '../services/ai/technicianMatching';
import { cache } from '../config/cache';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import {
  FacilityScopeError,
  parseOptionalFacilitySelector,
  resolveInventoryReaderScope,
} from '../services/facilityScopeService';

const router = Router();

const TTL_24H = 86400;
const TTL_1H = 3600;

type DataSufficiency = {
  prediction: null;
  isSufficient: false;
  currentCount: number;
  requiredCount: number;
};

function insufficiencyFrom(value: unknown): DataSufficiency | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<DataSufficiency>;
  if (candidate.prediction !== null
    || candidate.isSufficient !== false
    || !Number.isInteger(candidate.currentCount)
    || !Number.isInteger(candidate.requiredCount)) {
    return null;
  }

  return {
    prediction: null,
    isSufficient: false,
    currentCount: candidate.currentCount!,
    requiredCount: candidate.requiredCount!,
  };
}

function bestInsufficiency(values: unknown[], requiredCount: number): DataSufficiency {
  const candidates = values
    .map(insufficiencyFrom)
    .filter((value): value is DataSufficiency => value !== null);
  return candidates.sort((a, b) => b.currentCount - a.currentCount)[0] ?? {
    prediction: null,
    isSufficient: false,
    currentCount: 0,
    requiredCount,
  };
}

export function requirePredictionFacility(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.facility) {
    res.status(400).json({
      error: {
        code: 'NO_FACILITY_CONTEXT',
        message: 'Facility context is required for prediction endpoints. Provide facilityId query param or X-Facility-ID header.',
      },
    });
    return;
  }

  next();
}

export function validatePredictionFacilitySelector(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  try {
    const facilityId = parseOptionalFacilitySelector(req.query.facilityId);
    if (facilityId !== undefined) req.query.facilityId = facilityId;
    next();
  } catch (error) {
    if (error instanceof FacilityScopeError) {
      res.status(error.status).json({
        error: { code: error.code, message: error.message },
      });
      return;
    }
    throw error;
  }
}

router.use(
  authenticate,
  validatePredictionFacilitySelector,
  facilityResolver,
  requirePredictionFacility,
);

function sendScopedNotFound(res: Response, resource: 'part' | 'work order') {
  const label = resource === 'part' ? 'Part' : 'Work order';
  return res.status(404).json({
    error: {
      code: resource === 'part' ? 'PART_NOT_FOUND' : 'WORK_ORDER_NOT_FOUND',
      message: `${label} not found in the selected facility`,
    },
  });
}

// GET /failure/:partId — Predict failure probability for a part
router.get('/failure/:partId', requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const { partId } = req.params;
    const companyId = req.user!.companyId;
    const facilityId = req.facility!.id;
    const partFacilityId = await getAccessiblePartFacilityId(req.user!, partId);
    if (partFacilityId !== facilityId) {
      return sendScopedNotFound(res, 'part');
    }

    const cacheKey = `prediction:failure:v2:${companyId}:${facilityId}:${partId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const result = await predictFailure(companyId, facilityId, partId);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Failure prediction error', { error, partId: req.params.partId });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate failure prediction' }});
  }
});

// GET /cost-forecast?horizonMonths=3 — Forecast maintenance costs
router.get('/cost-forecast', requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const companyId = req.user!.companyId;
    const facilityId = req.facility!.id;
    const rawHorizon = req.query.horizonMonths;
    const horizonMonths = rawHorizon === undefined ? 3 : Number(rawHorizon);
    if (!Number.isInteger(horizonMonths) || horizonMonths < 1 || horizonMonths > 12) {
      return res.status(400).json({
        error: {
          code: 'INVALID_HORIZON',
          message: 'horizonMonths must be an integer between 1 and 12',
        },
      });
    }

    const cacheKey = `prediction:cost:v2:${companyId}:${facilityId}:${horizonMonths}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const db = getTenantPrisma(companyId);
    const result = await forecastCosts(db, companyId, facilityId, horizonMonths);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Cost forecast error', { error });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate cost forecast' }});
  }
});

// GET /parts-demand/:inventoryItemId — Predict parts demand
router.get('/parts-demand/:inventoryItemId', requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const { inventoryItemId } = req.params;
    const companyId = req.user!.companyId;
    const facilityId = req.facility!.id;
    const db = getTenantPrisma(companyId);
    await resolveInventoryReaderScope(db, req.user!, facilityId);
    const inventoryItem = await db.inventoryItem.findFirst({
      where: {
        id: inventoryItemId,
        companyId,
        facilityId,
        deletedAt: null,
        facility: { deletedAt: null, isActive: true },
      },
      select: { id: true, facilityId: true },
    });
    if (!inventoryItem) {
      return res.status(404).json({
        error: { code: 'INVENTORY_ITEM_NOT_FOUND', message: 'Inventory item not found' },
      });
    }
    const cacheKey = `prediction:parts:v2:${companyId}:${facilityId}:${inventoryItemId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const result = await predictPartsDemand(req.user!, facilityId, inventoryItemId);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Parts demand prediction error', { error, inventoryItemId: req.params.inventoryItemId });
    if (error instanceof FacilityScopeError) {
      return res.status(404).json({
        error: { code: 'INVENTORY_ITEM_NOT_FOUND', message: 'Inventory item not found' },
      });
    }
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate parts demand prediction' }});
  }
});

// GET /optimal-pm/:partId — Optimize PM interval for a part
router.get('/optimal-pm/:partId', requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const { partId } = req.params;
    const companyId = req.user!.companyId;
    const facilityId = req.facility!.id;
    const partFacilityId = await getAccessiblePartFacilityId(req.user!, partId);
    if (partFacilityId !== facilityId) {
      return sendScopedNotFound(res, 'part');
    }

    const cacheKey = `prediction:pm:v2:${companyId}:${facilityId}:${partId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const result = await optimizePMInterval(companyId, facilityId, partId);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Optimal PM prediction error', { error, partId: req.params.partId });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate PM optimization' }});
  }
});

// GET /technician-match/:workOrderId — Match technicians to work order (no cache — real-time)
router.get('/technician-match/:workOrderId', requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const { workOrderId } = req.params;
    const companyId = req.user!.companyId;
    const facilityId = req.facility!.id;

    if (!(await assertWorkOrderAccess(req.user!, workOrderId, facilityId))) {
      return sendScopedNotFound(res, 'work order');
    }

    const result = await matchTechnicians(companyId, facilityId, workOrderId);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Technician matching error', { error, workOrderId: req.params.workOrderId });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate technician matches' }});
  }
});

// GET /dashboard-summary — Aggregated predictions for the dashboard
router.get('/dashboard-summary', requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const companyId = req.user!.companyId;
    const facilityId = req.facility!.id;
    const cacheKey = `prediction:dashboard:v5:${companyId}:${facilityId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const db = getTenantPrisma(companyId);

    // Candidate parts: top-10 parts by completed work order volume
    const candidateGroups = await db.workOrder.groupBy({
      by: ['partId'],
      where: { facilityId, status: 'COMPLETED', partId: { not: null } },
      _count: { partId: true },
      orderBy: { _count: { partId: 'desc' } },
      take: 10,
    }) as Array<{ partId: string | null; _count: { partId: number } }>;

    const candidatePartIds = candidateGroups
      .map((g) => g.partId)
      .filter((id): id is string => !!id);

    // Fetch part names once for all candidates
    const parts = candidatePartIds.length > 0
      ? await db.part.findMany({
          where: { id: { in: candidatePartIds }, system: { facilityId } },
          select: { id: true, name: true },
        })
      : [];
    const partNameById = new Map(parts.map((p) => [p.id, p.name]));

    // Fetch technician workload assignees' names
    const workloadGroupsPromise = db.workOrder.groupBy({
      by: ['assignedToId'],
      where: {
        facilityId,
        status: { in: ['OPEN', 'IN_PROGRESS'] },
        assignedToId: { not: null },
      },
      _count: true,
    }) as Promise<Array<{ assignedToId: string | null; _count: number }>>;

    const [failureSettled, costSettled, pmSettled, workloadGroups] = await Promise.all([
      Promise.allSettled(candidatePartIds.map((partId) => predictFailure(companyId, facilityId, partId))),
      Promise.allSettled([forecastCosts(db, companyId, facilityId, 3)]),
      Promise.allSettled(candidatePartIds.map((partId) => optimizePMInterval(companyId, facilityId, partId))),
      workloadGroupsPromise,
    ]);

    // (ii) highRiskParts
    const highRiskParts = failureSettled
      .map((r, i) => {
        if (r.status !== 'fulfilled') return null;
        const value = r.value;
        if (!value || !('failureRisk' in value)) return null;
        const partId = candidatePartIds[i];
        return {
          partId,
          partName: partNameById.get(partId) ?? 'Unknown',
          riskPercent: Math.round(value.failureRisk),
          isSufficient: value.isSufficient,
          estimateKind: value.estimateKind,
          method: value.method,
          dataPointCount: value.dataPointCount,
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null)
      .sort((a, b) => b.riskPercent - a.riskPercent)
      .slice(0, 5);

    // (iii) costForecast
    const costSettledResult = costSettled[0];
    let costForecast: {
      forecastedCost: number;
      trend: string;
      isSufficient: true;
      estimateKind: 'HEURISTIC';
      method: string;
      dataPointCount: number;
    } | null = null;
    if (costSettledResult.status === 'fulfilled') {
      const value = costSettledResult.value;
      if (value && 'forecastedCost' in value) {
        costForecast = {
          forecastedCost: value.forecastedCost,
          trend: value.trend,
          isSufficient: value.isSufficient,
          estimateKind: value.estimateKind,
          method: value.method,
          dataPointCount: value.dataPointCount,
        };
      }
    }

    // (iv) pmRecommendations
    const pmRecommendations = pmSettled
      .map((r, i) => {
        if (r.status !== 'fulfilled') return null;
        const value = r.value;
        if (!value || !('optimalInterval' in value)) return null;
        const partId = candidatePartIds[i];
        return {
          partId,
          partName: partNameById.get(partId) ?? 'Unknown',
          currentIntervalDays: value.currentInterval,
          optimalIntervalDays: value.optimalInterval,
          potentialSavings: Math.round(value.costSavings),
          isSufficient: value.isSufficient,
          estimateKind: value.estimateKind,
          method: value.method,
          dataPointCount: value.dataPointCount,
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null)
      .sort((a, b) => b.potentialSavings - a.potentialSavings)
      .slice(0, 3);

    // (v) technicianWorkload
    const technicianIds = workloadGroups
      .map((g) => g.assignedToId)
      .filter((id): id is string => !!id);
    const technicians = technicianIds.length > 0
      ? await db.user.findMany({
          where: { id: { in: technicianIds } },
          select: { id: true, name: true },
        })
      : [];
    const technicianNameById = new Map(technicians.map((u) => [u.id, u.name]));

    const technicianWorkload = workloadGroups
      .filter((g) => !!g.assignedToId)
      .map((g) => ({
        userId: g.assignedToId as string,
        name: technicianNameById.get(g.assignedToId as string) ?? 'Unknown',
        openWorkOrders: g._count,
      }))
      .sort((a, b) => b.openWorkOrders - a.openWorkOrders)
      .slice(0, 5);

    const summary = {
      highRiskParts,
      costForecast,
      pmRecommendations,
      technicianWorkload,
      dataSufficiency: {
        failure: highRiskParts.length > 0
          ? null
          : bestInsufficiency(
              failureSettled.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []),
              REQUIRED_FAILURE_WORK_ORDERS,
            ),
        cost: costForecast
          ? null
          : costSettledResult.status === 'fulfilled'
            ? insufficiencyFrom(costSettledResult.value)
            : null,
        pm: pmRecommendations.length > 0
          ? null
          : bestInsufficiency(
              pmSettled.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []),
              REQUIRED_PM_RECORDS,
            ),
      },
    };

    cache.set(cacheKey, summary, TTL_1H);

    res.json({ success: true, data: summary });
  } catch (error) {
    logger.error('Dashboard summary prediction error', { error });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate dashboard summary' }});
  }
});

export default router;
