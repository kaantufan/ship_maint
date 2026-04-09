import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { predictFailure } from '../services/ai/failurePrediction';
import { forecastCosts } from '../services/ai/costForecast';
import { predictPartsDemand } from '../services/ai/partsDemand';
import { optimizePMInterval } from '../services/ai/optimalPM';
import { matchTechnicians } from '../services/ai/technicianMatching';
import { cache } from '../config/cache';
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
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate failure prediction' },
    });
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
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate cost forecast' },
    });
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
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate parts demand prediction' },
    });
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
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate PM optimization' },
    });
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
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate technician matches' },
    });
  }
});

// GET /dashboard-summary — Aggregated predictions for the dashboard
router.get('/dashboard-summary', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const companyId = req.user!.companyId;
    const cacheKey = `prediction:dashboard:${companyId}`;

    const cached = cache.get<any>(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached });
    }

    // Fetch all prediction types in parallel, gracefully handle failures
    const [failureResults, costResult, pmResults] = await Promise.allSettled([
      predictFailure(companyId, '__top5__'),
      forecastCosts(companyId, 3),
      optimizePMInterval(companyId, '__top3__'),
    ]);

    const summary = {
      highRiskParts: failureResults.status === 'fulfilled' ? failureResults.value : null,
      costForecast: costResult.status === 'fulfilled' ? costResult.value : null,
      pmRecommendations: pmResults.status === 'fulfilled' ? pmResults.value : null,
    };

    cache.set(cacheKey, summary, TTL_1H);

    res.json({ success: true, data: summary });
  } catch (error) {
    logger.error('Dashboard summary prediction error', { error });
    res.status(500).json({
      error: { code: 'PREDICTION_ERROR', message: 'Could not generate dashboard summary' },
    });
  }
});

export default router;
