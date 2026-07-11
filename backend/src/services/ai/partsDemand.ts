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
  facilityId: string,
  inventoryItemId: string
): Promise<PartsDemandResult | InsufficientDataResult> {
  try {
    const db = getTenantPrisma(companyId);
    const inventoryItem = await db.inventoryItem.findFirst({
      where: { id: inventoryItemId, companyId, deletedAt: null },
      select: { currentStock: true },
    });

    if (!inventoryItem) {
      return {
        prediction: null,
        isSufficient: false,
        message: 'Inventory item not found.',
        currentCount: 0,
        requiredCount: REQUIRED_MONTHS,
      };
    }

    // Fetch monthly outbound stock movements for the last 12 months
    const monthlyMovements = await prisma.$queryRaw<
      Array<{ month: Date; quantity: number }>
    >`
      SELECT
        DATE_TRUNC('month', sm."createdAt") AS month,
        SUM(ABS(sm.quantity))::float AS quantity
      FROM stock_movements sm
      LEFT JOIN work_orders wo
        ON wo.id = sm."workOrderId"
        AND wo."companyId" = sm."companyId"
        AND wo."deletedAt" IS NULL
      LEFT JOIN maintenance_records mr
        ON mr.id = sm."maintenanceRecordId"
        AND mr."companyId" = sm."companyId"
      LEFT JOIN parts p
        ON p.id = mr."partId"
        AND p."companyId" = sm."companyId"
        AND p."deletedAt" IS NULL
      LEFT JOIN systems s
        ON s.id = p."systemId"
        AND s."companyId" = sm."companyId"
        AND s."deletedAt" IS NULL
      WHERE sm."companyId" = ${companyId}
        AND sm."inventoryItemId" = ${inventoryItemId}
        AND COALESCE(wo."facilityId", s."facilityId") = ${facilityId}
        AND sm.type = 'OUT'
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

    // Inventory is company-global; demand history above is facility-scoped via
    // the movement's work order or maintenance record ownership chain.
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
