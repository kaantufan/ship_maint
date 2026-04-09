import { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';

interface FailurePredictionResult {
  failureRisk: number;      // 0-100 percent
  timeToFailure: number;    // days
  confidence: number;       // 0-1
  mtbf: number;            // mean time between failures (days)
  dataPoints: number;
}

interface InsufficientDataResult {
  prediction: null;
  isSufficient: false;
  message: string;
  currentCount: number;
  requiredCount: number;
}

const REQUIRED_WO_COUNT = 20;

/**
 * Predict failure probability for a specific part using Weibull-approximated analysis.
 *
 * Uses completed work order intervals to estimate MTBF, then applies a simplified
 * Weibull distribution to calculate failure risk and remaining useful life.
 */
export async function predictFailure(
  companyId: string,
  partId: string
): Promise<FailurePredictionResult | InsufficientDataResult> {
  try {
    const db = getTenantPrisma(companyId);

    // Fetch completed work orders for the part, ordered by completion date
    const workOrders = await db.workOrder.findMany({
      where: {
        companyId,
        partId,
        status: 'COMPLETED',
        completedDate: { not: null },
      },
      orderBy: { completedDate: 'asc' },
      select: { completedDate: true },
    });

    if (workOrders.length < REQUIRED_WO_COUNT) {
      return {
        prediction: null,
        isSufficient: false,
        message: `Need at least ${REQUIRED_WO_COUNT} completed work orders for reliable prediction. Currently have ${workOrders.length}.`,
        currentCount: workOrders.length,
        requiredCount: REQUIRED_WO_COUNT,
      };
    }

    // Calculate intervals between consecutive completions (in days)
    const intervals: number[] = [];
    for (let i = 1; i < workOrders.length; i++) {
      const prev = new Date(workOrders[i - 1].completedDate!).getTime();
      const curr = new Date(workOrders[i].completedDate!).getTime();
      const diffDays = (curr - prev) / (1000 * 60 * 60 * 24);
      if (diffDays > 0) {
        intervals.push(diffDays);
      }
    }

    if (intervals.length < 2) {
      return {
        prediction: null,
        isSufficient: false,
        message: 'Insufficient distinct intervals between work orders.',
        currentCount: intervals.length,
        requiredCount: 2,
      };
    }

    // MTBF = mean of intervals
    const mean = intervals.reduce((sum, v) => sum + v, 0) / intervals.length;

    // Standard deviation
    const variance =
      intervals.reduce((sum, v) => sum + (v - mean) ** 2, 0) / intervals.length;
    const stdDev = Math.sqrt(variance);

    // Days since last work order
    const lastDate = new Date(workOrders[workOrders.length - 1].completedDate!).getTime();
    const daysSinceLast = (Date.now() - lastDate) / (1000 * 60 * 60 * 24);

    // Weibull approximation (simplified)
    // shape (k) ~ (mean / stdDev) ^ 1.086
    const coeffOfVar = stdDev > 0 ? mean / stdDev : 10; // high value if no variation
    const shape = Math.pow(Math.max(coeffOfVar, 0.1), 1.086);

    // scale (lambda) ~ mean / Gamma(1 + 1/k)  ≈  mean (simplified)
    const scale = mean;

    // Failure probability at current time: P(t) = 1 - exp(-(t / lambda)^k)
    const failureProbability = 1 - Math.exp(-Math.pow(daysSinceLast / scale, shape));
    const failureRisk = Math.min(100, Math.max(0, failureProbability * 100));

    // Median remaining life: scale * (-ln(0.5))^(1/shape) - daysSinceLast
    const medianLife = scale * Math.pow(-Math.log(0.5), 1 / shape);
    const timeToFailure = Math.max(0, medianLife - daysSinceLast);

    // Confidence scales with data volume
    const confidence = Math.min(0.95, workOrders.length / 100);

    return {
      failureRisk: Math.round(failureRisk * 100) / 100,
      timeToFailure: Math.round(timeToFailure * 10) / 10,
      confidence: Math.round(confidence * 1000) / 1000,
      mtbf: Math.round(mean * 10) / 10,
      dataPoints: workOrders.length,
    };
  } catch (error) {
    logger.error('Failure prediction error', { error, companyId, partId });
    return {
      prediction: null,
      isSufficient: false,
      message: 'An unexpected error occurred during failure prediction.',
      currentCount: 0,
      requiredCount: REQUIRED_WO_COUNT,
    };
  }
}
