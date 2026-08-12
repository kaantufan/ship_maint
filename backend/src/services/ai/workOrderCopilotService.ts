import { getTenantPrisma } from '../../config/tenantPrisma';
import { assertFacilityAccess, type FacilityUser } from '../../middleware/facilityAccess';

const WORK_ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export class WorkOrderCopilotError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'WorkOrderCopilotError';
  }
}

/**
 * Resolves the only facility scope an AI work-order copilot request may use.
 * The client intentionally does not supply a facility ID: trusting it would
 * make a deep link capable of retrieving a different facility's RAG context.
 */
export async function resolveWorkOrderCopilotFacility(
  user: FacilityUser,
  rawWorkOrderId: string,
): Promise<string> {
  const workOrderId = rawWorkOrderId.trim();
  if (!WORK_ORDER_ID_PATTERN.test(workOrderId)) {
    throw new WorkOrderCopilotError(
      400,
      'INVALID_WORK_ORDER_ID',
      'workOrderId must be a valid identifier',
    );
  }

  const tenantDb = getTenantPrisma(user.companyId);
  const workOrder = await tenantDb.workOrder.findFirst({
    where: { id: workOrderId, deletedAt: null },
    select: { id: true, facilityId: true },
  });

  if (!workOrder) {
    throw new WorkOrderCopilotError(404, 'WORK_ORDER_NOT_FOUND', 'Work order not found');
  }

  if (!workOrder.facilityId) {
    throw new WorkOrderCopilotError(
      409,
      'WORK_ORDER_FACILITY_REQUIRED',
      'Work order must belong to a facility before using the copilot',
    );
  }

  if (!(await assertFacilityAccess(user, workOrder.facilityId))) {
    throw new WorkOrderCopilotError(403, 'FACILITY_FORBIDDEN', 'No access to this facility');
  }

  return workOrder.facilityId;
}
