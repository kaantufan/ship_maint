import { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';
import {
  FacilityScopeError,
  resolveInventoryReaderScope,
  type FacilityScopeUser,
} from '../facilityScopeService';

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
  actor: FacilityScopeUser,
  facilityId: string,
  inventoryItemId: string
): Promise<PartsDemandResult | InsufficientDataResult> {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    await resolveInventoryReaderScope(db, actor, facilityId);
    const inventoryItem = await db.inventoryItem.findFirst({
      where: {
        id: inventoryItemId,
        companyId,
        facilityId,
        deletedAt: null,
        facility: { deletedAt: null, isActive: true },
      },
      select: { currentStock: true, facilityId: true },
    });

    if (!inventoryItem) {
      throw new FacilityScopeError(
        404,
        'INVENTORY_ITEM_NOT_FOUND',
        'Inventory item not found',
      );
    }

    // Fetch monthly outbound stock movements for the last 12 months
    const monthlyMovements = await db.$queryRaw<
      Array<{ month: Date; quantity: number }>
    >`
      SELECT
        DATE_TRUNC('month', sm."createdAt") AS month,
        SUM(ABS(sm.quantity))::float AS quantity
      FROM stock_movements sm
      JOIN inventory_items ii
        ON ii.id = sm."inventoryItemId"
        AND ii."companyId" = sm."companyId"
        AND ii."facilityId" = sm."facilityId"
      JOIN facilities f
        ON f.id = sm."facilityId"
        AND f."companyId" = sm."companyId"
      WHERE sm."companyId" = ${companyId}
        AND sm."inventoryItemId" = ${inventoryItemId}
        AND sm."facilityId" = ${facilityId}
        AND sm.type = 'OUT'
        AND ii."deletedAt" IS NULL
        AND f."deletedAt" IS NULL
        AND f."isActive" = true
        AND sm."createdAt" >= NOW() - INTERVAL '12 months'
      GROUP BY DATE_TRUNC('month', sm."createdAt")
      ORDER BY month
    `;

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

    const currentStock = inventoryItem.currentStock;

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
    logger.error('Parts demand prediction error', { error, companyId, facilityId, inventoryItemId });
    throw error;
  }
}
