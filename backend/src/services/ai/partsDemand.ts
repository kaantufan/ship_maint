import { prisma } from '../../config/database';
import { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';

interface PartsDemandResult {
  demandPerMonth: number;
  safetyStock: number;
  recommendedOrder: number;
  confidence: number;
  monthlyHistory: Array<{ month: string; quantity: number }>;
}

interface InsufficientDataResult {
  prediction: null;
  isSufficient: false;
  message: string;
  currentCount: number;
  requiredCount: number;
}

const REQUIRED_MONTHS = 6;

/**
 * Predict parts demand and recommend safety stock and order quantities.
 *
 * Analyzes monthly stock-out movements for an inventory item over the last 12 months,
 * then uses statistical analysis to recommend optimal inventory levels.
 */
export async function predictPartsDemand(
  companyId: string,
  inventoryItemId: string
): Promise<PartsDemandResult | InsufficientDataResult> {
  try {
    // Fetch monthly outbound stock movements for the last 12 months
    const monthlyMovements = await prisma.$queryRawUnsafe<
      Array<{ month: Date; quantity: number }>
    >(
      `SELECT DATE_TRUNC('month', created_at) as month, SUM(ABS(quantity)) as quantity
       FROM stock_movements
       WHERE company_id = $1
         AND inventory_item_id = $2
         AND type = 'OUT'
         AND created_at >= NOW() - INTERVAL '12 months'
       GROUP BY month
       ORDER BY month`,
      companyId,
      inventoryItemId
    );

    if (monthlyMovements.length < REQUIRED_MONTHS) {
      return {
        prediction: null,
        isSufficient: false,
        message: `Need at least ${REQUIRED_MONTHS} months of stock movement data. Currently have ${monthlyMovements.length}.`,
        currentCount: monthlyMovements.length,
        requiredCount: REQUIRED_MONTHS,
      };
    }

    const quantities = monthlyMovements.map((r) => Number(r.quantity));
    const n = quantities.length;

    // Mean monthly consumption
    const mean = quantities.reduce((sum, v) => sum + v, 0) / n;

    // Standard deviation
    const variance =
      quantities.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n;
    const stdDev = Math.sqrt(variance);

    // Safety stock at 95% service level (z = 1.645)
    const safetyStock = Math.ceil(1.645 * stdDev);

    // Get current stock level
    const db = getTenantPrisma(companyId);
    const inventoryItem = await db.inventoryItem.findFirst({
      where: { id: inventoryItemId, companyId },
      select: { currentStock: true },
    });
    const currentStock = inventoryItem?.currentStock ?? 0;

    // Recommended order = expected demand + safety stock - current stock (min 0)
    const recommendedOrder = Math.max(
      0,
      Math.ceil(mean + safetyStock - currentStock)
    );

    // Build monthly history
    const monthlyHistory = monthlyMovements.map((r) => ({
      month: new Date(r.month).toISOString().slice(0, 7), // YYYY-MM
      quantity: Number(r.quantity),
    }));

    const confidence = Math.min(0.85, n / 12);

    return {
      demandPerMonth: Math.round(mean * 100) / 100,
      safetyStock,
      recommendedOrder,
      confidence: Math.round(confidence * 1000) / 1000,
      monthlyHistory,
    };
  } catch (error) {
    logger.error('Parts demand prediction error', { error, companyId, inventoryItemId });
    return {
      prediction: null,
      isSufficient: false,
      message: 'An unexpected error occurred during parts demand prediction.',
      currentCount: 0,
      requiredCount: REQUIRED_MONTHS,
    };
  }
}
