import { Prisma } from '@prisma/client';
import { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';
import type { InventoryReaderScope } from '../facilityScopeService';

export type ReportType = 'WO_SUMMARY' | 'MAINTENANCE_COST' | 'INVENTORY_STATUS' | 'SLA_PERFORMANCE' | 'EQUIPMENT_HEALTH';

export interface ReportFilters {
  companyId: string;
  facilityId?: string;
  dateFrom?: Date;
  dateTo?: Date;
  equipmentType?: string;
  technicianId?: string;
}

export interface ReportResult {
  reportType: ReportType;
  title: string;
  generatedAt: Date;
  filters: ReportFilters;
  data: any;
  summary: Record<string, any>;
}

export interface ReportGenerationContext {
  inventoryScope?: InventoryReaderScope;
}

const REPORT_TITLES: Record<ReportType, string> = {
  WO_SUMMARY: 'Work Order Summary Report',
  MAINTENANCE_COST: 'Maintenance Cost Report',
  INVENTORY_STATUS: 'Inventory Status Report',
  SLA_PERFORMANCE: 'SLA Performance Report',
  EQUIPMENT_HEALTH: 'Equipment Health Report',
};

// ─── Dispatcher ─────────────────────────────────────────────────────────

export async function generateReport(
  type: ReportType,
  filters: ReportFilters,
  context: ReportGenerationContext = {},
): Promise<ReportResult> {
  logger.info('Generating report', { type, companyId: filters.companyId, facilityId: filters.facilityId });

  switch (type) {
    case 'WO_SUMMARY':
      return generateWOSummary(filters);
    case 'MAINTENANCE_COST':
      return generateMaintenanceCost(filters);
    case 'INVENTORY_STATUS':
      if (!context.inventoryScope || context.inventoryScope.companyId !== filters.companyId) {
        throw new Error('Inventory reader scope is required');
      }
      return generateInventoryStatus(filters, context.inventoryScope);
    case 'SLA_PERFORMANCE':
      return generateSLAPerformance(filters);
    case 'EQUIPMENT_HEALTH':
      return generateEquipmentHealth(filters);
    default:
      throw new Error(`Unknown report type: ${type}`);
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────

function makeResult(type: ReportType, filters: ReportFilters, data: any, summary: Record<string, any>): ReportResult {
  return {
    reportType: type,
    title: REPORT_TITLES[type],
    generatedAt: new Date(),
    filters,
    data,
    summary,
  };
}

// ─── WO Summary ─────────────────────────────────────────────────────────

async function generateWOSummary(filters: ReportFilters): Promise<ReportResult> {
  const { companyId } = filters;
  const db = getTenantPrisma(companyId);

  // Total & completed counts
  const totals: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        COUNT(*)::int AS "totalWOs",
        COUNT(*) FILTER (WHERE wo.status = 'COMPLETED')::int AS "completedCount"
      FROM work_orders wo
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
        ${filters.technicianId ? Prisma.sql`AND wo."assignedToId" = ${filters.technicianId}` : Prisma.empty}
    `
  );
  const totalWOs = totals[0]?.totalWOs ?? 0;
  const completedCount = totals[0]?.completedCount ?? 0;
  const completedPercent = totalWOs > 0 ? Math.round((completedCount / totalWOs) * 10000) / 100 : 0;

  // Average resolution hours
  const avgRes: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        COALESCE(AVG(EXTRACT(EPOCH FROM (wo."completedDate" - wo."createdAt")) / 3600), 0)::float AS "avgResolutionHours"
      FROM work_orders wo
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND wo.status = 'COMPLETED' AND wo."completedDate" >= wo."createdAt"
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
        ${filters.technicianId ? Prisma.sql`AND wo."assignedToId" = ${filters.technicianId}` : Prisma.empty}
    `
  );
  const avgResolutionHours = Math.round((avgRes[0]?.avgResolutionHours ?? 0) * 100) / 100;

  // By status
  const byStatusRows: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT wo.status, COUNT(*)::int AS count
      FROM work_orders wo
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
        ${filters.technicianId ? Prisma.sql`AND wo."assignedToId" = ${filters.technicianId}` : Prisma.empty}
      GROUP BY wo.status ORDER BY count DESC
    `
  );
  const byStatus: Record<string, number> = {};
  for (const row of byStatusRows) byStatus[row.status] = row.count;

  // By priority
  const byPriorityRows: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT wo.priority, COUNT(*)::int AS count
      FROM work_orders wo
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
        ${filters.technicianId ? Prisma.sql`AND wo."assignedToId" = ${filters.technicianId}` : Prisma.empty}
      GROUP BY wo.priority ORDER BY count DESC
    `
  );
  const byPriority: Record<string, number> = {};
  for (const row of byPriorityRows) byPriority[row.priority] = row.count;

  // By technician
  const byTechnician: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        u.name,
        COUNT(*)::int AS assigned,
        COUNT(*) FILTER (WHERE wo.status = 'COMPLETED')::int AS completed,
        COALESCE(AVG(EXTRACT(EPOCH FROM (wo."completedDate" - wo."createdAt")) / 3600) FILTER (WHERE wo.status = 'COMPLETED' AND wo."completedDate" >= wo."createdAt"), 0)::float AS "avgHours"
      FROM work_orders wo
      JOIN users u ON u.id = wo."assignedToId"
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND u."companyId" = ${companyId} AND u."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
        ${filters.technicianId ? Prisma.sql`AND wo."assignedToId" = ${filters.technicianId}` : Prisma.empty}
      GROUP BY u.id, u.name ORDER BY assigned DESC
    `
  );

  const data = { byStatus, byPriority, byTechnician };
  const summary = { totalWOs, completedCount, completedPercent, avgResolutionHours };

  return makeResult('WO_SUMMARY', filters, data, summary);
}

// ─── Maintenance Cost ───────────────────────────────────────────────────

async function generateMaintenanceCost(filters: ReportFilters): Promise<ReportResult> {
  const { companyId } = filters;
  const db = getTenantPrisma(companyId);

  // Total costs
  const costs: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        COALESCE(SUM(wo."totalCost"), 0)::float AS "totalCost",
        COALESCE(SUM(wo."laborCost"), 0)::float AS "laborCost",
        COALESCE(SUM(wo."partsSubtotal"), 0)::float AS "partsCost",
        COALESCE(SUM(wo."otherCost"), 0)::float AS "otherCost"
      FROM work_orders wo
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
    `
  );
  const { totalCost, laborCost, partsCost, otherCost } = costs[0] ?? { totalCost: 0, laborCost: 0, partsCost: 0, otherCost: 0 };

  // By equipment (part)
  const byEquipment: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        p.name,
        COALESCE(SUM(wo."totalCost"), 0)::float AS "totalCost",
        COUNT(*)::int AS "woCount"
      FROM work_orders wo
      JOIN parts p ON p.id = wo."partId"
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND p."companyId" = ${companyId} AND p."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
      GROUP BY p.id, p.name ORDER BY "totalCost" DESC LIMIT 20
    `
  );

  // By month
  const byMonth: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        TO_CHAR(wo."createdAt", 'YYYY-MM') AS month,
        COALESCE(SUM(wo."totalCost"), 0)::float AS cost
      FROM work_orders wo
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
      GROUP BY TO_CHAR(wo."createdAt", 'YYYY-MM') ORDER BY month
    `
  );

  const data = { byEquipment, byMonth };
  const summary = { totalCost, laborCost, partsCost, otherCost, budgetVsActual: { budget: null, actual: totalCost } };

  return makeResult('MAINTENANCE_COST', filters, data, summary);
}

// ─── Inventory Status ───────────────────────────────────────────────────

async function generateInventoryStatus(
  filters: ReportFilters,
  scope: InventoryReaderScope,
): Promise<ReportResult> {
  const { companyId } = filters;
  const db = getTenantPrisma(companyId);

  if (scope.facilityIds?.length === 0) {
    return makeResult(
      'INVENTORY_STATUS',
      filters,
      { topConsumed: [], byCategory: [] },
      { totalItems: 0, lowStockCount: 0, outOfStockCount: 0 },
    );
  }

  const facilitySql = scope.facilityIds === null
    ? Prisma.empty
    : Prisma.sql`AND ii."facilityId" IN (${Prisma.join(scope.facilityIds)})`;

  const items = await db.inventoryItem.findMany({
    where: {
      deletedAt: null,
      ...(scope.facilityIds === null ? {} : { facilityId: { in: scope.facilityIds } }),
      facility: { deletedAt: null, isActive: true },
    },
    select: { id: true, name: true, currentStock: true, minimumStock: true, unit: true },
  });

  const totalItems = items.length;
  const lowStockCount = items.filter(i => i.currentStock.greaterThan(0) && i.currentStock.lessThanOrEqualTo(i.minimumStock)).length;
  const outOfStockCount = items.filter(i => i.currentStock.lessThanOrEqualTo(0)).length;

  // Top consumed (by stock movements of type OUT)
  const topConsumed: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        ii.name,
        COALESCE(SUM(sm.quantity), 0)::numeric AS consumed,
        ii."currentStock"::numeric AS remaining
      FROM stock_movements sm
      JOIN inventory_items ii ON ii.id = sm."inventoryItemId"
        AND ii."companyId" = sm."companyId"
        AND ii."facilityId" = sm."facilityId"
      JOIN facilities f ON f.id = sm."facilityId"
        AND f."companyId" = sm."companyId"
      WHERE sm."companyId" = ${companyId} AND sm.type = 'OUT'
        AND ii."companyId" = ${companyId} AND ii."deletedAt" IS NULL
        AND f."deletedAt" IS NULL AND f."isActive" = true
        ${facilitySql}
        ${filters.dateFrom ? Prisma.sql`AND sm."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND sm."createdAt" <= ${filters.dateTo}` : Prisma.empty}
      GROUP BY ii.id, ii.name, ii."currentStock"
      ORDER BY consumed DESC LIMIT 10
    `
  );

  // By category (using unit as a simple grouping since no category field exists)
  const byCategory: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        ii.unit AS category,
        COUNT(*)::int AS count,
        COALESCE(SUM(ii."currentStock"), 0)::numeric AS "totalValue"
      FROM inventory_items ii
      JOIN facilities f ON f.id = ii."facilityId"
        AND f."companyId" = ii."companyId"
      WHERE ii."companyId" = ${companyId} AND ii."deletedAt" IS NULL
        AND f."deletedAt" IS NULL AND f."isActive" = true
        ${facilitySql}
      GROUP BY ii.unit ORDER BY count DESC
    `
  );

  const data = { topConsumed, byCategory };
  const summary = { totalItems, lowStockCount, outOfStockCount };

  return makeResult('INVENTORY_STATUS', filters, data, summary);
}

// ─── SLA Performance ────────────────────────────────────────────────────

async function generateSLAPerformance(filters: ReportFilters): Promise<ReportResult> {
  const { companyId } = filters;
  const db = getTenantPrisma(companyId);

  // Overall SLA stats
  const stats: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        COUNT(*)::int AS "totalTracked",
        COUNT(*) FILTER (WHERE ws."resolvedAt" IS NOT NULL AND ws."resolvedAt" <= ws."resolutionDeadline")::int AS "metSLA",
        COUNT(*) FILTER (WHERE ws."resolvedAt" IS NULL AND ws."resolutionDeadline" < NOW()
          OR ws."resolvedAt" IS NOT NULL AND ws."resolvedAt" > ws."resolutionDeadline")::int AS "breachedSLA"
      FROM work_order_sla ws
      JOIN work_orders wo ON wo.id = ws."workOrderId"
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE ws."companyId" = ${companyId}
        AND wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND ws."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND ws."createdAt" <= ${filters.dateTo}` : Prisma.empty}
    `
  );
  const totalTracked = stats[0]?.totalTracked ?? 0;
  const metSLA = stats[0]?.metSLA ?? 0;
  const breachedSLA = stats[0]?.breachedSLA ?? 0;
  const compliancePercent = totalTracked > 0 ? Math.round((metSLA / totalTracked) * 10000) / 100 : 0;

  // Average response and resolution times
  const avgTimes: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        COALESCE(AVG(EXTRACT(EPOCH FROM (ws."respondedAt" - ws."createdAt")) / 3600) FILTER (WHERE ws."respondedAt" IS NOT NULL), 0)::float AS "avgResponseTime",
        COALESCE(AVG(EXTRACT(EPOCH FROM (ws."resolvedAt" - ws."createdAt")) / 3600) FILTER (WHERE ws."resolvedAt" IS NOT NULL), 0)::float AS "avgResolutionTime"
      FROM work_order_sla ws
      JOIN work_orders wo ON wo.id = ws."workOrderId"
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE ws."companyId" = ${companyId}
        AND wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND ws."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND ws."createdAt" <= ${filters.dateTo}` : Prisma.empty}
    `
  );
  const avgResponseTime = Math.round((avgTimes[0]?.avgResponseTime ?? 0) * 100) / 100;
  const avgResolutionTime = Math.round((avgTimes[0]?.avgResolutionTime ?? 0) * 100) / 100;

  // By facility
  const byFacility: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        f.name,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE ws."resolvedAt" IS NOT NULL AND ws."resolvedAt" <= ws."resolutionDeadline")::int AS met,
        CASE WHEN COUNT(*) > 0
          THEN ROUND(COUNT(*) FILTER (WHERE ws."resolvedAt" IS NOT NULL AND ws."resolvedAt" <= ws."resolutionDeadline")::numeric / COUNT(*)::numeric * 100, 2)::float
          ELSE 0 END AS compliance
      FROM work_order_sla ws
      JOIN work_orders wo ON wo.id = ws."workOrderId"
      JOIN facilities f ON f.id = wo."facilityId"
      WHERE ws."companyId" = ${companyId}
        AND wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND ws."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND ws."createdAt" <= ${filters.dateTo}` : Prisma.empty}
      GROUP BY f.id, f.name ORDER BY compliance ASC
    `
  );

  const data = { byFacility };
  const summary = { totalTracked, metSLA, breachedSLA, compliancePercent, avgResponseTime, avgResolutionTime };

  return makeResult('SLA_PERFORMANCE', filters, data, summary);
}

// ─── Equipment Health ───────────────────────────────────────────────────

async function generateEquipmentHealth(filters: ReportFilters): Promise<ReportResult> {
  const { companyId } = filters;
  const db = getTenantPrisma(companyId);

  const allParts = await db.part.findMany({
    where: {
      deletedAt: null,
      system: {
        is: {
          deletedAt: null,
          ...(filters.facilityId ? { facilityId: filters.facilityId } : {}),
          facility: { is: { deletedAt: null, isActive: true } },
        },
      },
    },
    select: { id: true, name: true, criticality: true },
  });
  const totalEquipment = allParts.length;

  // Parts with active (non-completed, non-cancelled) work orders
  const activeWOs: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT DISTINCT wo."partId"
      FROM work_orders wo
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        AND wo.status NOT IN ('COMPLETED', 'CANCELLED')
        AND wo."partId" IS NOT NULL
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
    `
  );
  const withActiveWOs = activeWOs.length;

  const criticalCount = allParts.filter(p => p.criticality === 'CRITICAL').length;

  // Top failures (parts with most WOs)
  const topFailures: any[] = await db.$queryRaw(
    Prisma.sql`
      SELECT
        p.name,
        COUNT(wo.id)::int AS "woCount",
        MAX(wo."createdAt") AS "lastFailure"
      FROM work_orders wo
      JOIN parts p ON p.id = wo."partId"
      JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
      WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
        AND p."companyId" = ${companyId} AND p."deletedAt" IS NULL
        AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
        AND wo.type = 'CORRECTIVE' AND wo."partId" IS NOT NULL
        ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
        ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
        ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
      GROUP BY p.id, p.name ORDER BY "woCount" DESC LIMIT 10
    `
  );

  // Average MTBF approximation: avg days between corrective WOs per equipment
  const mtbfRows: any[] = await db.$queryRaw(
    Prisma.sql`
      WITH ordered_wo AS (
        SELECT
          wo."partId",
          wo."createdAt",
          LAG(wo."createdAt") OVER (PARTITION BY wo."partId" ORDER BY wo."createdAt") AS prev
        FROM work_orders wo
        JOIN facilities f ON f.id = wo."facilityId" AND f."companyId" = wo."companyId"
        WHERE wo."companyId" = ${companyId} AND wo."deletedAt" IS NULL
          AND f."companyId" = ${companyId} AND f."deletedAt" IS NULL AND f."isActive" = true
          AND wo.type = 'CORRECTIVE' AND wo."partId" IS NOT NULL
          ${filters.facilityId ? Prisma.sql`AND wo."facilityId" = ${filters.facilityId}` : Prisma.empty}
          ${filters.dateFrom ? Prisma.sql`AND wo."createdAt" >= ${filters.dateFrom}` : Prisma.empty}
          ${filters.dateTo ? Prisma.sql`AND wo."createdAt" <= ${filters.dateTo}` : Prisma.empty}
      )
      SELECT COALESCE(AVG(EXTRACT(EPOCH FROM ("createdAt" - prev)) / 86400), 0)::float AS "avgMTBF"
      FROM ordered_wo WHERE prev IS NOT NULL
    `
  );
  const avgMTBF = Math.round((mtbfRows[0]?.avgMTBF ?? 0) * 100) / 100;

  const data = { topFailures };
  const summary = { totalEquipment, withActiveWOs, criticalCount, avgMTBF };

  return makeResult('EQUIPMENT_HEALTH', filters, data, summary);
}
