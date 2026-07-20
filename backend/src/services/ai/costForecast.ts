import type { TenantPrismaClient } from '../../config/tenantPrisma';
import logger from '../../config/logger';
import {
  heuristicEstimate,
  type HeuristicEstimateMetadata,
  type InsufficientPredictionResult,
} from './predictionContract';

export type CostForecastDatabase = Pick<TenantPrismaClient, '$queryRaw'>;

interface CostForecastResult extends HeuristicEstimateMetadata {
  forecastedCost: number;
  residualRange: {
    lowerEstimate: number;
    upperEstimate: number;
    method: 'IN_SAMPLE_RESIDUAL_SPREAD_1_96X';
  };
  trend: 'up' | 'down' | 'stable';
  trendPercent: number;
  monthlyForecasts: Array<{ month: string; cost: number }>;
}

export const REQUIRED_COST_MONTHS = 12;

/**
 * Forecast maintenance costs using linear regression on monthly aggregates.
 *
 * Fetches up to 24 months of completed work order costs, fits a simple linear
 * model, and projects forward for the requested horizon.
 */
export async function forecastCosts(
  db: CostForecastDatabase,
  companyId: string,
  facilityId: string,
  horizonMonths: number = 3
): Promise<CostForecastResult | InsufficientPredictionResult> {
  try {
    // Aggregate monthly costs via raw SQL
    const monthlyCosts = await db.$queryRaw<
      Array<{ month: Date; total: number }>
    >`
      SELECT
        DATE_TRUNC('month', "completedDate") AS month,
        SUM(COALESCE("totalCost", 0))::float AS total
      FROM work_orders
      WHERE "companyId" = ${companyId}
        AND "facilityId" = ${facilityId}
        AND "deletedAt" IS NULL
        AND status = 'COMPLETED'
        AND "completedDate" IS NOT NULL
        AND "totalCost" IS NOT NULL
        AND "completedDate" >= NOW() - INTERVAL '24 months'
      GROUP BY DATE_TRUNC('month', "completedDate")
      ORDER BY month
    `;

    if (monthlyCosts.length < REQUIRED_COST_MONTHS) {
      return {
        prediction: null,
        isSufficient: false,
        message: `Need at least ${REQUIRED_COST_MONTHS} months of cost data. Currently have ${monthlyCosts.length}.`,
        currentCount: monthlyCosts.length,
        requiredCount: REQUIRED_COST_MONTHS,
      };
    }

    // Prepare data for linear regression: x = month index (0-based), y = cost
    const n = monthlyCosts.length;
    const xs = monthlyCosts.map((_, i) => i);
    const ys = monthlyCosts.map((r) => Number(r.total));

    // Simple linear regression: y = slope * x + intercept
    const sumX = xs.reduce((a, b) => a + b, 0);
    const sumY = ys.reduce((a, b) => a + b, 0);
    const sumXY = xs.reduce((a, x, i) => a + x * ys[i], 0);
    const sumX2 = xs.reduce((a, x) => a + x * x, 0);

    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;

    // Residuals and standard error
    const predictions = xs.map((x) => slope * x + intercept);
    const residuals = ys.map((y, i) => y - predictions[i]);
    const sse = residuals.reduce((a, r) => a + r * r, 0);
    const stdError = Math.sqrt(sse / (n - 2));

    // Determine trend
    const meanY = sumY / n;
    const trendPercent = meanY !== 0 ? (slope / meanY) * 100 : 0;
    let trend: 'up' | 'down' | 'stable';
    if (Math.abs(trendPercent) < 2) {
      trend = 'stable';
    } else {
      trend = trendPercent > 0 ? 'up' : 'down';
    }

    // Forecast future months
    const lastMonth = new Date(monthlyCosts[monthlyCosts.length - 1].month);
    const monthlyForecasts: Array<{ month: string; cost: number }> = [];
    let totalForecast = 0;

    for (let i = 1; i <= horizonMonths; i++) {
      const futureX = n - 1 + i;
      const forecastValue = Math.max(0, slope * futureX + intercept);
      totalForecast += forecastValue;

      const forecastDate = new Date(lastMonth);
      forecastDate.setMonth(forecastDate.getMonth() + i);
      monthlyForecasts.push({
        month: forecastDate.toISOString().slice(0, 7), // YYYY-MM
        cost: Math.round(forecastValue * 100) / 100,
      });
    }

    // Descriptive range derived from in-sample residual spread. This is not a
    // validated confidence or prediction interval.
    const residualSpread = 1.96 * stdError;
    const forecastedCost = Math.round((totalForecast / horizonMonths) * 100) / 100;
    const lowerEstimate = Math.max(0, Math.round((forecastedCost - residualSpread) * 100) / 100);
    const upperEstimate = Math.round((forecastedCost + residualSpread) * 100) / 100;

    return {
      ...heuristicEstimate('ORDINARY_LEAST_SQUARES_TREND', n),
      forecastedCost,
      residualRange: {
        lowerEstimate,
        upperEstimate,
        method: 'IN_SAMPLE_RESIDUAL_SPREAD_1_96X',
      },
      trend,
      trendPercent: Math.round(trendPercent * 100) / 100,
      monthlyForecasts,
    };
  } catch (error) {
    logger.error('Cost forecast error', { error, companyId, facilityId });
    throw error;
  }
}
