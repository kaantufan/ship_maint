import { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';

interface OptimalPMResult {
  optimalInterval: number;  // days
  currentInterval: number;  // days
  costSavings: number;      // estimated $ savings
  failureRiskReduction: number; // percent
  confidence: number;
}

interface InsufficientDataResult {
  prediction: null;
  isSufficient: false;
  message: string;
  currentCount: number;
  requiredCount: number;
}

const REQUIRED_RECORDS = 30;

/**
 * Optimize preventive maintenance intervals by minimizing total cost.
 *
 * Analyzes historical PM and corrective maintenance costs to find the interval
 * that minimizes the sum of scheduled PM cost and expected failure cost.
 */
export async function optimizePMInterval(
  companyId: string,
  partId: string
): Promise<OptimalPMResult | InsufficientDataResult> {
  try {
    const db = getTenantPrisma(companyId);

    // Fetch all work orders for the part
    const workOrders = await db.workOrder.findMany({
      where: {
        companyId,
        partId,
        status: 'COMPLETED',
        completedDate: { not: null },
      },
      select: {
        type: true,
        totalCost: true,
        completedDate: true,
      },
      orderBy: { completedDate: 'asc' },
    });

    if (workOrders.length < REQUIRED_RECORDS) {
      return {
        prediction: null,
        isSufficient: false,
        message: `Need at least ${REQUIRED_RECORDS} completed work orders. Currently have ${workOrders.length}.`,
        currentCount: workOrders.length,
        requiredCount: REQUIRED_RECORDS,
      };
    }

    // Get current PM interval from the part
    const part = await db.part.findFirst({
      where: { id: partId, companyId },
      select: { maintenanceIntervalDays: true },
    });
    const currentInterval = part?.maintenanceIntervalDays ?? 90;

    // Separate planned vs corrective/emergency work orders
    const plannedWOs = workOrders.filter((wo) => wo.type === 'PLANNED');
    const correctiveWOs = workOrders.filter(
      (wo) => wo.type === 'CORRECTIVE' || wo.type === 'EMERGENCY'
    );

    // Calculate average costs
    const avgPMCost =
      plannedWOs.length > 0
        ? plannedWOs.reduce((sum, wo) => sum + (Number(wo.totalCost) || 0), 0) / plannedWOs.length
        : 0;

    const avgFailureCost =
      correctiveWOs.length > 0
        ? correctiveWOs.reduce((sum, wo) => sum + (Number(wo.totalCost) || 0), 0) / correctiveWOs.length
        : avgPMCost * 4; // default assumption: failure costs ~4x PM cost

    // Calculate actual failure intervals for failure rate estimation
    const failureIntervals: number[] = [];
    for (let i = 1; i < correctiveWOs.length; i++) {
      const prev = new Date(correctiveWOs[i - 1].completedDate!).getTime();
      const curr = new Date(correctiveWOs[i].completedDate!).getTime();
      const diffDays = (curr - prev) / (1000 * 60 * 60 * 24);
      if (diffDays > 0) {
        failureIntervals.push(diffDays);
      }
    }

    // Mean time between failures (from corrective WOs)
    const mtbf =
      failureIntervals.length > 0
        ? failureIntervals.reduce((a, b) => a + b, 0) / failureIntervals.length
        : currentInterval * 2; // fallback estimate

    // Failure rate function: exponential model P(fail in interval) = 1 - exp(-interval / mtbf)
    const failureRate = (interval: number): number => {
      return 1 - Math.exp(-interval / mtbf);
    };

    // Total annual cost function: (365/interval)*pmCost + failureRate(interval)*failureCost*(365/interval)
    const totalAnnualCost = (interval: number): number => {
      const pmCount = 365 / interval;
      const pFail = failureRate(interval);
      return pmCount * avgPMCost + pFail * avgFailureCost * pmCount;
    };

    // Search for optimal interval: try 30 to 365 in steps of 15
    let bestInterval = currentInterval;
    let bestCost = totalAnnualCost(currentInterval);

    for (let interval = 30; interval <= 365; interval += 15) {
      const cost = totalAnnualCost(interval);
      if (cost < bestCost) {
        bestCost = cost;
        bestInterval = interval;
      }
    }

    // Refine search around best interval (steps of 1 day, +/- 15 days)
    const searchStart = Math.max(7, bestInterval - 15);
    const searchEnd = Math.min(365, bestInterval + 15);
    for (let interval = searchStart; interval <= searchEnd; interval++) {
      const cost = totalAnnualCost(interval);
      if (cost < bestCost) {
        bestCost = cost;
        bestInterval = interval;
      }
    }

    const currentTotalCost = totalAnnualCost(currentInterval);
    const costSavings = Math.max(0, currentTotalCost - bestCost);

    // Failure risk reduction: compare failure rates at current vs optimal interval
    const currentFailureRate = failureRate(currentInterval);
    const optimalFailureRate = failureRate(bestInterval);
    const failureRiskReduction =
      currentFailureRate > 0
        ? Math.max(0, ((currentFailureRate - optimalFailureRate) / currentFailureRate) * 100)
        : 0;

    const confidence = Math.min(0.8, workOrders.length / 60);

    return {
      optimalInterval: bestInterval,
      currentInterval,
      costSavings: Math.round(costSavings * 100) / 100,
      failureRiskReduction: Math.round(failureRiskReduction * 100) / 100,
      confidence: Math.round(confidence * 1000) / 1000,
    };
  } catch (error) {
    logger.error('Optimal PM interval error', { error, companyId, partId });
    return {
      prediction: null,
      isSufficient: false,
      message: 'An unexpected error occurred during PM interval optimization.',
      currentCount: 0,
      requiredCount: REQUIRED_RECORDS,
    };
  }
}
