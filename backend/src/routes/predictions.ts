import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { predictFailure } from '../services/ai/failurePrediction';
import { forecastCosts } from '../services/ai/costForecast';
import { predictPartsDemand } from '../services/ai/partsDemand';
import { optimizePMInterval } from '../services/ai/optimalPM';
import { matchTechnicians } from '../services/ai/technicianMatching';
import { cache } from '../config/cache';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';

const router = Router();

const TTL_24H = 86400;
const TTL_1H = 3600;

// GET /failure/:partId — Predict failure probability for a part
router.get('/failure/:partId', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const { partId } = req.params;
    const companyId = req.user!.companyId;
    const cacheKey = `prediction:failure:${companyId}:${partId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const result = await predictFailure(companyId, partId);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Failure prediction error', { error, partId: req.params.partId });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate failure prediction' }});
  }
});

// GET /cost-forecast?horizonMonths=3 — Forecast maintenance costs
router.get('/cost-forecast', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const companyId = req.user!.companyId;
    const horizonMonths = parseInt(req.query.horizonMonths as string) || 3;
    const cacheKey = `prediction:cost:${companyId}:${horizonMonths}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const result = await forecastCosts(companyId, horizonMonths);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Cost forecast error', { error });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate cost forecast' }});
  }
});

// GET /parts-demand/:inventoryItemId — Predict parts demand
router.get('/parts-demand/:inventoryItemId', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const { inventoryItemId } = req.params;
    const companyId = req.user!.companyId;
    const cacheKey = `prediction:parts:${companyId}:${inventoryItemId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const result = await predictPartsDemand(companyId, inventoryItemId);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Parts demand prediction error', { error, inventoryItemId: req.params.inventoryItemId });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate parts demand prediction' }});
  }
});

// GET /optimal-pm/:partId — Optimize PM interval for a part
router.get('/optimal-pm/:partId', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const { partId } = req.params;
    const companyId = req.user!.companyId;
    const cacheKey = `prediction:pm:${companyId}:${partId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const result = await optimizePMInterval(companyId, partId);
    cache.set(cacheKey, result, TTL_24H);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Optimal PM prediction error', { error, partId: req.params.partId });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate PM optimization' }});
  }
});

// GET /technician-match/:workOrderId — Match technicians to work order (no cache — real-time)
router.get('/technician-match/:workOrderId', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const { workOrderId } = req.params;
    const companyId = req.user!.companyId;

    const result = await matchTechnicians(companyId, workOrderId);

    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Technician matching error', { error, workOrderId: req.params.workOrderId });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate technician matches' }});
  }
});

// GET /dashboard-summary — Aggregated predictions for the dashboard
router.get('/dashboard-summary', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const companyId = req.user!.companyId;
    const cacheKey = `prediction:dashboard:v2:${companyId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    const db = getTenantPrisma(companyId);

    // Candidate parts: top-10 parts by completed work order volume
    const candidateGroups = await db.workOrder.groupBy({
      by: ['partId'],
      where: { status: 'COMPLETED', partId: { not: null } },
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
          where: { id: { in: candidatePartIds } },
          select: { id: true, name: true },
        })
      : [];
    const partNameById = new Map(parts.map((p) => [p.id, p.name]));

    // Fetch technician workload assignees' names
    const workloadGroupsPromise = db.workOrder.groupBy({
      by: ['assignedToId'],
      where: { status: { in: ['OPEN', 'IN_PROGRESS'] }, assignedToId: { not: null } },
      _count: true,
    }) as Promise<Array<{ assignedToId: string | null; _count: number }>>;

    const [failureSettled, costSettled, pmSettled, workloadGroups] = await Promise.all([
      Promise.allSettled(candidatePartIds.map((partId) => predictFailure(companyId, partId))),
      Promise.allSettled([forecastCosts(companyId, 3)]),
      Promise.allSettled(candidatePartIds.map((partId) => optimizePMInterval(companyId, partId))),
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
        };
      })
      .filter((v): v is { partId: string; partName: string; riskPercent: number } => v !== null)
      .sort((a, b) => b.riskPercent - a.riskPercent)
      .slice(0, 5);

    // (iii) costForecast
    const costSettledResult = costSettled[0];
    let costForecast: { forecastedCost: number; trend: string; confidence: number } | null = null;
    if (costSettledResult.status === 'fulfilled') {
      const value = costSettledResult.value;
      if (value && 'forecastedCost' in value) {
        costForecast = {
          forecastedCost: value.forecastedCost,
          trend: value.trend,
          confidence: Math.round(value.confidence * 100),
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
        };
      })
      .filter((v): v is { partId: string; partName: string; currentIntervalDays: number; optimalIntervalDays: number; potentialSavings: number } => v !== null)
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
