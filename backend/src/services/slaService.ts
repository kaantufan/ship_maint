import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';

// ─── Types ─────────────────────────────────────────────────────────────

export interface CreateSLAConfigInput {
  name?: string;
  facilityId?: string;
  responseTimeMin: number;
  resolutionTimeMin: number;
  escalation1Pct?: number;
  escalation2Pct?: number;
  escalation3Pct?: number;
}

export interface UpdateSLAConfigInput {
  name?: string;
  facilityId?: string;
  responseTimeMin?: number;
  resolutionTimeMin?: number;
  escalation1Pct?: number;
  escalation2Pct?: number;
  escalation3Pct?: number;
}

// ─── Service Functions ─────────────────────────────────────────────────

/**
 * Creates a new SLA configuration.
 */
export async function createSLAConfig(companyId: string, data: CreateSLAConfigInput) {
  try {
    const db = getTenantPrisma(companyId);

    const config = await db.sLAConfig.create({
      data: {
        name: data.name || undefined,
        facilityId: data.facilityId || undefined,
        responseTimeMin: data.responseTimeMin,
        resolutionTimeMin: data.resolutionTimeMin,
        escalation1Pct: data.escalation1Pct ?? undefined,
        escalation2Pct: data.escalation2Pct ?? undefined,
        escalation3Pct: data.escalation3Pct ?? undefined,
        companyId,
      },
    });

    logger.info('SLA config created', { configId: config.id, companyId });
    return config;
  } catch (error) {
    logger.error('Failed to create SLA config', { error, companyId });
    throw error;
  }
}

/**
 * Updates an existing SLA configuration.
 */
export async function updateSLAConfig(companyId: string, configId: string, data: UpdateSLAConfigInput) {
  try {
    const db = getTenantPrisma(companyId);

    const config = await db.sLAConfig.update({
      where: { id: configId },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.facilityId !== undefined && { facilityId: data.facilityId }),
        ...(data.responseTimeMin !== undefined && { responseTimeMin: data.responseTimeMin }),
        ...(data.resolutionTimeMin !== undefined && { resolutionTimeMin: data.resolutionTimeMin }),
        ...(data.escalation1Pct !== undefined && { escalation1Pct: data.escalation1Pct }),
        ...(data.escalation2Pct !== undefined && { escalation2Pct: data.escalation2Pct }),
        ...(data.escalation3Pct !== undefined && { escalation3Pct: data.escalation3Pct }),
      },
    });

    logger.info('SLA config updated', { configId, companyId });
    return config;
  } catch (error) {
    logger.error('Failed to update SLA config', { error, configId, companyId });
    throw error;
  }
}

/**
 * Gets the active SLA config for a facility, falling back to the company default (no facility).
 */
export async function getSLAConfig(companyId: string, facilityId?: string) {
  try {
    const db = getTenantPrisma(companyId);

    // Try facility-specific config first
    if (facilityId) {
      const facilityConfig = await db.sLAConfig.findFirst({
        where: { facilityId },
        orderBy: { createdAt: 'desc' },
      });
      if (facilityConfig) return facilityConfig;
    }

    // Fall back to company default (no facility assigned)
    const defaultConfig = await db.sLAConfig.findFirst({
      where: { facilityId: null },
      orderBy: { createdAt: 'desc' },
    });

    return defaultConfig;
  } catch (error) {
    logger.error('Failed to get SLA config', { error, companyId, facilityId });
    throw error;
  }
}

/**
 * Lists all SLA configurations for the company.
 */
export async function listSLAConfigs(companyId: string) {
  try {
    const db = getTenantPrisma(companyId);

    const configs = await db.sLAConfig.findMany({
      orderBy: { createdAt: 'desc' },
    });

    return configs;
  } catch (error) {
    logger.error('Failed to list SLA configs', { error, companyId });
    throw error;
  }
}

/**
 * Attaches an SLA to a work order by creating a WorkOrderSLA record with calculated deadlines.
 * Deadlines are computed as: work order createdAt + configured time in minutes.
 */
export async function attachSLAToWorkOrder(companyId: string, workOrderId: string, slaConfigId: string) {
  try {
    const db = getTenantPrisma(companyId);

    const [workOrder, slaConfig] = await Promise.all([
      db.workOrder.findUnique({ where: { id: workOrderId } }),
      db.sLAConfig.findUnique({ where: { id: slaConfigId } }),
    ]);

    if (!workOrder) throw new Error(`Work order ${workOrderId} not found`);
    if (!slaConfig) throw new Error(`SLA config ${slaConfigId} not found`);

    const baseTime = workOrder.createdAt.getTime();
    const responseDeadline = new Date(baseTime + slaConfig.responseTimeMin * 60_000);
    const resolutionDeadline = new Date(baseTime + slaConfig.resolutionTimeMin * 60_000);

    const woSla = await db.workOrderSLA.create({
      data: {
        workOrderId,
        slaConfigId,
        responseDeadline,
        resolutionDeadline,
        escalationLevel: 0,
        companyId,
      },
    });

    logger.info(
      'SLA attached to work order',
      { woSlaId: woSla.id, workOrderId, slaConfigId, companyId },
    );
    return woSla;
  } catch (error) {
    logger.error('Failed to attach SLA to work order', { error, workOrderId, slaConfigId, companyId });
    throw error;
  }
}

/**
 * Gets the SLA tracking record for a work order.
 */
export async function getWorkOrderSLA(companyId: string, workOrderId: string) {
  try {
    const db = getTenantPrisma(companyId);

    const woSla = await db.workOrderSLA.findFirst({
      where: { workOrderId },
      include: { slaConfig: true },
    });

    return woSla;
  } catch (error) {
    logger.error('Failed to get work order SLA', { error, workOrderId, companyId });
    throw error;
  }
}

/**
 * Updates the escalation level on a WorkOrderSLA record.
 */
export async function escalateWorkOrder(companyId: string, workOrderSLAId: string, newLevel: number) {
  try {
    const db = getTenantPrisma(companyId);

    const woSla = await db.workOrderSLA.update({
      where: { id: workOrderSLAId },
      data: { escalationLevel: newLevel },
    });

    logger.info('Work order escalated', { workOrderSLAId, newLevel, companyId });
    return woSla;
  } catch (error) {
    logger.error('Failed to escalate work order', { error, workOrderSLAId, companyId });
    throw error;
  }
}

/**
 * Checks all open work order SLAs for breaches.
 * Returns SLAs where the current time has passed either the response or resolution deadline.
 */
export async function checkSLABreaches(companyId: string) {
  try {
    const db = getTenantPrisma(companyId);
    const now = new Date();

    const breached = await db.workOrderSLA.findMany({
      where: {
        OR: [
          { responseDeadline: { lt: now } },
          { resolutionDeadline: { lt: now } },
        ],
      },
      include: {
        slaConfig: true,
      },
      orderBy: { responseDeadline: 'asc' },
    });

    logger.info('SLA breach check completed', { companyId, breachedCount: breached.length });
    return breached;
  } catch (error) {
    logger.error('Failed to check SLA breaches', { error, companyId });
    throw error;
  }
}
