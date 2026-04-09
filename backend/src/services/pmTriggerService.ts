import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';

// ─── Types ─────────────────────────────────────────────────────────────

export interface CreatePMThresholdInput {
  partId: string;
  facilityId?: string;
  name: string;
  triggerValue: number;
  unit?: string;
}

export interface UpdatePMThresholdInput {
  name?: string;
  triggerValue?: number;
  unit?: string;
  facilityId?: string;
}

// ─── Service Functions ─────────────────────────────────────────────────

/**
 * Creates a new PM threshold for a part.
 */
export async function createPMThreshold(companyId: string, data: CreatePMThresholdInput) {
  try {
    const db = getTenantPrisma(companyId);

    const threshold = await db.pMThreshold.create({
      data: {
        partId: data.partId,
        facilityId: data.facilityId || undefined,
        name: data.name,
        triggerValue: data.triggerValue,
        unit: data.unit || undefined,
        enabled: true,
        companyId,
      },
    });

    logger.info('PM threshold created', { thresholdId: threshold.id, partId: data.partId, companyId });
    return threshold;
  } catch (error) {
    logger.error('Failed to create PM threshold', { error, companyId });
    throw error;
  }
}

/**
 * Updates an existing PM threshold.
 */
export async function updatePMThreshold(companyId: string, thresholdId: string, data: UpdatePMThresholdInput) {
  try {
    const db = getTenantPrisma(companyId);

    const threshold = await db.pMThreshold.update({
      where: { id: thresholdId },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.triggerValue !== undefined && { triggerValue: data.triggerValue }),
        ...(data.unit !== undefined && { unit: data.unit }),
        ...(data.facilityId !== undefined && { facilityId: data.facilityId }),
      },
    });

    logger.info('PM threshold updated', { thresholdId, companyId });
    return threshold;
  } catch (error) {
    logger.error('Failed to update PM threshold', { error, thresholdId, companyId });
    throw error;
  }
}

/**
 * Lists PM thresholds, optionally filtered by part.
 */
export async function listPMThresholds(companyId: string, partId?: string) {
  try {
    const db = getTenantPrisma(companyId);

    const where: any = { enabled: true };
    if (partId) {
      where.partId = partId;
    }

    const thresholds = await db.pMThreshold.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return thresholds;
  } catch (error) {
    logger.error('Failed to list PM thresholds', { error, companyId, partId });
    throw error;
  }
}

/**
 * Soft-disables a PM threshold by setting active to false.
 */
export async function deletePMThreshold(companyId: string, thresholdId: string) {
  try {
    const db = getTenantPrisma(companyId);

    const threshold = await db.pMThreshold.update({
      where: { id: thresholdId },
      data: { enabled: false },
    });

    logger.info('PM threshold disabled', { thresholdId, companyId });
    return threshold;
  } catch (error) {
    logger.error('Failed to disable PM threshold', { error, thresholdId, companyId });
    throw error;
  }
}

/**
 * Checks if any active thresholds for a part are breached by the current reading.
 * Returns an array of breached thresholds.
 */
export async function checkThresholds(companyId: string, partId: string, currentReading: number) {
  try {
    const db = getTenantPrisma(companyId);

    const thresholds = await db.pMThreshold.findMany({
      where: {
        partId,
        enabled: true,
        triggerValue: { lte: currentReading },
      },
    });

    logger.info(
      'PM threshold check completed',
      { companyId, partId, currentReading, breachedCount: thresholds.length },
    );
    return thresholds;
  } catch (error) {
    logger.error('Failed to check PM thresholds', { error, companyId, partId });
    throw error;
  }
}

/**
 * Creates a Work Order for a breached PM threshold and updates trigger tracking fields.
 */
export async function triggerPM(
  companyId: string,
  threshold: { id: string; name: string; partId: string; facilityId?: string | null; unit?: string | null },
  currentReading: number,
  createdById: string,
) {
  try {
    const db = getTenantPrisma(companyId);

    // Generate WO number
    const count = await db.workOrder.count();
    const woNumber = `WO-${String(count + 1).padStart(5, '0')}`;

    const unitLabel = threshold.unit || '';
    const workOrder = await db.workOrder.create({
      data: {
        workOrderNumber: woNumber,
        title: `${threshold.name} - PM Trigger (${currentReading} ${unitLabel})`.trim(),
        type: 'PLANNED',
        priority: 'MEDIUM',
        status: 'OPEN',
        partId: threshold.partId,
        facilityId: threshold.facilityId ?? undefined,
        createdById,
        companyId,
      },
    });

    // Update threshold tracking
    await db.pMThreshold.update({
      where: { id: threshold.id },
      data: {
        lastTriggeredAt: new Date(),
        lastTriggeredVal: currentReading,
      },
    });

    logger.info(
      'PM trigger work order created',
      { workOrderId: workOrder.id, woNumber, thresholdId: threshold.id, currentReading, companyId },
    );
    return workOrder;
  } catch (error) {
    logger.error('Failed to trigger PM work order', { error, thresholdId: threshold.id, companyId });
    throw error;
  }
}
