import { Prisma, UserRole, WorkOrderStatus } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { assertFacilityAccess, type FacilityUser } from '../middleware/facilityAccess';
import { getRoleLevel } from '../config/rbac';

export class SLAServiceError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'SLAServiceError';
  }
}

export interface CreateSLAConfigInput {
  name?: string;
  facilityId: string;
  responseTimeMin: number;
  resolutionTimeMin: number;
  escalation1Pct?: number;
  escalation2Pct?: number;
  escalation3Pct?: number;
  isActive?: boolean;
}

export interface UpdateSLAConfigInput {
  name?: string;
  facilityId?: string;
  responseTimeMin?: number;
  resolutionTimeMin?: number;
  escalation1Pct?: number;
  escalation2Pct?: number;
  escalation3Pct?: number;
  isActive?: boolean;
}

/** The deliberately small payload exposed to non-admin SLA readers. */
export interface SLAStatusProjection {
  id: string;
  workOrderId: string;
  facilityId: string;
  responseDeadline: Date;
  resolutionDeadline: Date;
  respondedAt: Date | null;
  resolvedAt: Date | null;
  escalationLevel: number;
  lastEscalatedAt: Date | null;
  createdAt: Date;
}

const terminalStatuses: WorkOrderStatus[] = [WorkOrderStatus.COMPLETED, WorkOrderStatus.CANCELLED];
const MAX_SLA_MINUTES = 5_256_000; // ten years; prevents overflow and unusable rules
const MAX_ESCALATION_PERCENT = 500;
const CREATE_FIELDS = new Set([
  'name', 'facilityId', 'responseTimeMin', 'resolutionTimeMin',
  'escalation1Pct', 'escalation2Pct', 'escalation3Pct', 'isActive',
]);
const UPDATE_FIELDS = new Set([
  'name', 'facilityId', 'responseTimeMin', 'resolutionTimeMin',
  'escalation1Pct', 'escalation2Pct', 'escalation3Pct', 'isActive',
]);

function userFrom(value: FacilityUser | string): FacilityUser {
  if (typeof value !== 'string') return value;
  // String company IDs are retained for trusted internal callers and tests.
  // HTTP callers always supply the authenticated user object.
  return { id: '__service_admin__', companyId: value, role: UserRole.ADMIN };
}

function hasMinimumRole(user: FacilityUser, minimum: UserRole): boolean {
  return getRoleLevel(user.role) >= getRoleLevel(minimum);
}

function requireMinimumRole(user: FacilityUser, minimum: UserRole): void {
  if (!hasMinimumRole(user, minimum)) {
    throw new SLAServiceError(
      'INSUFFICIENT_ROLE',
      403,
      `This action requires at least ${minimum} role`,
    );
  }
}

/**
 * SLA configuration is a tenant-admin capability, not a global role-floor.
 * SUPER_ADMIN intentionally does not inherit this capability: it operates
 * the platform boundary and must not read or mutate tenant SLA thresholds.
 * Keep the lower-role error compatible with the ordinary role middleware,
 * while giving SUPER_ADMIN the capability-denial contract used by routes.
 */
function requireExactSlaConfigureRole(user: FacilityUser): void {
  if (user.role === UserRole.ADMIN) return;
  if (user.role === UserRole.SUPER_ADMIN) {
    throw new SLAServiceError(
      'INSUFFICIENT_CAPABILITY',
      403,
      'SLA configuration is available only to the tenant ADMIN role',
    );
  }
  throw new SLAServiceError(
    'INSUFFICIENT_ROLE',
    403,
    `This action requires exactly ${UserRole.ADMIN} role`,
  );
}

function requireNonEmptyId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SLAServiceError('VALIDATION_ERROR', 400, `${field} must be a non-empty string`);
  }
  return value.trim();
}

function assertKnownFields(value: unknown, fields: Set<string>): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SLAServiceError('VALIDATION_ERROR', 400, 'SLA input must be an object');
  }
  const unknown = Object.keys(value).filter((key) => !fields.has(key));
  if (unknown.length > 0) {
    throw new SLAServiceError('VALIDATION_ERROR', 400, `Unknown SLA field: ${unknown[0]}`);
  }
}

function assertFiniteBoundedNumber(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || !Number.isInteger(value)) {
    throw new SLAServiceError('VALIDATION_ERROR', 400, `${field} must be a finite integer between ${min} and ${max}`);
  }
  return value;
}

function validateCreateInput(data: CreateSLAConfigInput): void {
  assertKnownFields(data, CREATE_FIELDS);
  requireNonEmptyId(data.facilityId, 'facilityId');
  assertFiniteBoundedNumber(data.responseTimeMin, 'responseTimeMin', 1, MAX_SLA_MINUTES);
  assertFiniteBoundedNumber(data.resolutionTimeMin, 'resolutionTimeMin', 1, MAX_SLA_MINUTES);
  for (const [field, value] of [
    ['escalation1Pct', data.escalation1Pct],
    ['escalation2Pct', data.escalation2Pct],
    ['escalation3Pct', data.escalation3Pct],
  ] as const) {
    if (value !== undefined) assertFiniteBoundedNumber(value, field, 0, MAX_ESCALATION_PERCENT);
  }
  if (data.name !== undefined && (typeof data.name !== 'string' || data.name.trim().length === 0 || data.name.length > 200)) {
    throw new SLAServiceError('VALIDATION_ERROR', 400, 'name must be a non-empty string of at most 200 characters');
  }
  if (data.isActive !== undefined && typeof data.isActive !== 'boolean') {
    throw new SLAServiceError('VALIDATION_ERROR', 400, 'isActive must be a boolean');
  }
}

function validateUpdateInput(data: UpdateSLAConfigInput): void {
  assertKnownFields(data, UPDATE_FIELDS);
  if (Object.keys(data).length === 0) {
    throw new SLAServiceError('VALIDATION_ERROR', 400, 'At least one SLA field is required');
  }
  if (data.facilityId !== undefined) requireNonEmptyId(data.facilityId, 'facilityId');
  if (data.responseTimeMin !== undefined) assertFiniteBoundedNumber(data.responseTimeMin, 'responseTimeMin', 1, MAX_SLA_MINUTES);
  if (data.resolutionTimeMin !== undefined) assertFiniteBoundedNumber(data.resolutionTimeMin, 'resolutionTimeMin', 1, MAX_SLA_MINUTES);
  for (const [field, value] of [
    ['escalation1Pct', data.escalation1Pct],
    ['escalation2Pct', data.escalation2Pct],
    ['escalation3Pct', data.escalation3Pct],
  ] as const) {
    if (value !== undefined) assertFiniteBoundedNumber(value, field, 0, MAX_ESCALATION_PERCENT);
  }
  if (data.name !== undefined && (typeof data.name !== 'string' || data.name.trim().length === 0 || data.name.length > 200)) {
    throw new SLAServiceError('VALIDATION_ERROR', 400, 'name must be a non-empty string of at most 200 characters');
  }
  if (data.isActive !== undefined && typeof data.isActive !== 'boolean') {
    throw new SLAServiceError('VALIDATION_ERROR', 400, 'isActive must be a boolean');
  }
}

function mapPersistenceError(error: unknown, fallbackCode = 'SLA_OPERATION_FAILED'): SLAServiceError {
  if (error instanceof SLAServiceError) return error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      return new SLAServiceError('SLA_CONFIG_CONFLICT', 409, 'An active SLA config already exists for this facility');
    }
    if (error.code === 'P2025') {
      return new SLAServiceError('SLA_RESOURCE_NOT_FOUND', 404, 'SLA resource not found');
    }
    if (error.code === 'P2003' || error.code === 'P2014') {
      return new SLAServiceError('SLA_SCOPE_CONFLICT', 409, 'SLA resource scope is no longer valid');
    }
  }
  // Test doubles and some Prisma wrappers expose only the error code.
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
  if (code === 'P2002') return new SLAServiceError('SLA_CONFIG_CONFLICT', 409, 'An active SLA config already exists for this facility');
  if (code === 'P2025') return new SLAServiceError('SLA_RESOURCE_NOT_FOUND', 404, 'SLA resource not found');
  if (code === 'P2003' || code === 'P2014') return new SLAServiceError('SLA_SCOPE_CONFLICT', 409, 'SLA resource scope is no longer valid');
  return new SLAServiceError(fallbackCode, 500, 'SLA operation failed');
}

async function requireEnabledFacility(userValue: FacilityUser | string, facilityId: string) {
  const user = userFrom(userValue);
  const db = getTenantPrisma(user.companyId);
  const facility = await db.facility.findFirst({
    where: { id: facilityId, companyId: user.companyId, deletedAt: null, isActive: true },
    select: { id: true, companyId: true, slaEnabled: true },
  });
  if (!facility || !(await assertFacilityAccess(user, facility.id))) {
    throw new SLAServiceError('FACILITY_NOT_FOUND', 404, 'Facility not found');
  }
  if (!facility.slaEnabled) {
    throw new SLAServiceError('FEATURE_DISABLED', 403, 'SLA is not enabled for this facility');
  }
  return { user, db, facility };
}

async function findAuthorizedConfig(userValue: FacilityUser | string, configId: string) {
  const user = userFrom(userValue);
  requireExactSlaConfigureRole(user);
  const db = getTenantPrisma(user.companyId);
  const config = await db.sLAConfig.findFirst({
    where: { id: configId, companyId: user.companyId, facilityId: { not: null } },
  });
  if (!config?.facilityId || !(await assertFacilityAccess(user, config.facilityId))) {
    throw new SLAServiceError('SLA_CONFIG_NOT_FOUND', 404, 'SLA config not found');
  }
  await requireEnabledFacility(user, config.facilityId);
  return { user, db, config };
}

function projectTracking(value: any, user: FacilityUser): SLAStatusProjection | (SLAStatusProjection & { slaConfig: unknown }) | null {
  if (!value) return null;
  const projection: SLAStatusProjection = {
    id: value.id,
    workOrderId: value.workOrderId,
    facilityId: value.facilityId,
    responseDeadline: value.responseDeadline,
    resolutionDeadline: value.resolutionDeadline,
    respondedAt: value.respondedAt ?? null,
    resolvedAt: value.resolvedAt ?? null,
    escalationLevel: value.escalationLevel,
    lastEscalatedAt: value.lastEscalatedAt ?? null,
    createdAt: value.createdAt,
  };
  // `sla.configure` is intentionally an exact tenant-ADMIN capability.  Do
  // not use the role hierarchy here: SUPER_ADMIN is a platform role and must
  // receive the same status-only projection as MANAGER (and every other
  // non-ADMIN actor), even though it is above ADMIN in the global hierarchy.
  if (user.role === UserRole.ADMIN && value.slaConfig) {
    return { ...projection, slaConfig: value.slaConfig };
  }
  return projection;
}

export async function createSLAConfig(userValue: FacilityUser | string, data: CreateSLAConfigInput) {
  const user = userFrom(userValue);
  requireExactSlaConfigureRole(user);
  validateCreateInput(data);
  const { db } = await requireEnabledFacility(user, data.facilityId);
  try {
    const config = await db.sLAConfig.create({
      data: {
        name: data.name?.trim() || undefined,
        facilityId: data.facilityId,
        responseTimeMin: data.responseTimeMin,
        resolutionTimeMin: data.resolutionTimeMin,
        escalation1Pct: data.escalation1Pct ?? undefined,
        escalation2Pct: data.escalation2Pct ?? undefined,
        escalation3Pct: data.escalation3Pct ?? undefined,
        isActive: data.isActive ?? true,
        companyId: user.companyId,
      },
    });
    logger.info('SLA config created', { configId: config.id, companyId: user.companyId, facilityId: data.facilityId });
    return config;
  } catch (error) {
    throw mapPersistenceError(error);
  }
}

export async function updateSLAConfig(userValue: FacilityUser | string, configId: string, data: UpdateSLAConfigInput) {
  const user = userFrom(userValue);
  requireExactSlaConfigureRole(user);
  requireNonEmptyId(configId, 'configId');
  validateUpdateInput(data);
  const { db, config } = await findAuthorizedConfig(user, configId);
  if (data.facilityId !== undefined && data.facilityId !== config.facilityId) {
    throw new SLAServiceError('SLA_FACILITY_IMMUTABLE', 400, 'SLA facility cannot be changed');
  }
  const updateData = {
    ...(data.name !== undefined && { name: data.name.trim() }),
    ...(data.responseTimeMin !== undefined && { responseTimeMin: data.responseTimeMin }),
    ...(data.resolutionTimeMin !== undefined && { resolutionTimeMin: data.resolutionTimeMin }),
    ...(data.escalation1Pct !== undefined && { escalation1Pct: data.escalation1Pct }),
    ...(data.escalation2Pct !== undefined && { escalation2Pct: data.escalation2Pct }),
    ...(data.escalation3Pct !== undefined && { escalation3Pct: data.escalation3Pct }),
    ...(data.isActive !== undefined && { isActive: data.isActive }),
  };
  try {
    const result = await db.sLAConfig.updateMany({
      where: { id: configId, companyId: config.companyId, facilityId: config.facilityId },
      data: updateData,
    });
    if (result.count !== 1) throw new SLAServiceError('SLA_CONFIG_NOT_FOUND', 404, 'SLA config not found');
    return db.sLAConfig.findFirst({ where: { id: configId, companyId: config.companyId, facilityId: config.facilityId } });
  } catch (error) {
    throw mapPersistenceError(error);
  }
}

export async function getSLAConfigById(userValue: FacilityUser | string, configId: string) {
  const user = userFrom(userValue);
  requireExactSlaConfigureRole(user);
  requireNonEmptyId(configId, 'configId');
  const { config } = await findAuthorizedConfig(user, configId);
  return config;
}

export async function getActiveSLAConfigForFacility(userValue: FacilityUser | string, facilityId: string) {
  const user = userFrom(userValue);
  requireExactSlaConfigureRole(user);
  const normalizedFacilityId = requireNonEmptyId(facilityId, 'facilityId');
  const { db } = await requireEnabledFacility(user, normalizedFacilityId);
  return db.sLAConfig.findFirst({
    where: { facilityId: normalizedFacilityId, companyId: user.companyId, isActive: true },
    orderBy: { createdAt: 'desc' },
  });
}

export async function listSLAConfigs(userValue: FacilityUser | string, facilityId: string) {
  const user = userFrom(userValue);
  requireExactSlaConfigureRole(user);
  const normalizedFacilityId = requireNonEmptyId(facilityId, 'facilityId');
  const { db } = await requireEnabledFacility(user, normalizedFacilityId);
  return db.sLAConfig.findMany({ where: { facilityId: normalizedFacilityId, companyId: user.companyId }, orderBy: { createdAt: 'desc' } });
}

export async function attachSLAToWorkOrder(userValue: FacilityUser | string, workOrderId: string, slaConfigId: string) {
  const user = userFrom(userValue);
  requireMinimumRole(user, UserRole.MANAGER);
  const normalizedWorkOrderId = requireNonEmptyId(workOrderId, 'workOrderId');
  const normalizedConfigId = requireNonEmptyId(slaConfigId, 'slaConfigId');
  const db = getTenantPrisma(user.companyId);
  const workOrder = await db.workOrder.findFirst({
    where: {
      id: normalizedWorkOrderId,
      companyId: user.companyId,
      // SLA status and attach operations must not resurrect or disclose a
      // soft-deleted work order.  Treat deleted parents exactly like missing
      // parents before facility/capability resolution.
      deletedAt: null,
    },
  });
  if (!workOrder?.facilityId || !(await assertFacilityAccess(user, workOrder.facilityId))) {
    throw new SLAServiceError('WORK_ORDER_NOT_FOUND', 404, 'Work order not found');
  }
  await requireEnabledFacility(user, workOrder.facilityId);
  const slaConfig = await db.sLAConfig.findFirst({
    where: { id: normalizedConfigId, companyId: user.companyId, facilityId: workOrder.facilityId, isActive: true },
  });
  if (!slaConfig || slaConfig.companyId !== user.companyId || slaConfig.facilityId !== workOrder.facilityId || !slaConfig.isActive) {
    throw new SLAServiceError('SLA_CONFIG_NOT_FOUND', 404, 'SLA config not found');
  }
  if (terminalStatuses.includes(workOrder.status)) {
    throw new SLAServiceError('WORK_ORDER_TERMINAL', 409, 'SLA cannot be attached to a terminal work order');
  }
  const baseTime = workOrder.createdAt.getTime();
  try {
    return await db.workOrderSLA.create({
      data: {
        workOrderId: normalizedWorkOrderId,
        slaConfigId: normalizedConfigId,
        facilityId: workOrder.facilityId,
        responseDeadline: new Date(baseTime + slaConfig.responseTimeMin * 60_000),
        resolutionDeadline: new Date(baseTime + slaConfig.resolutionTimeMin * 60_000),
        escalationLevel: 0,
        companyId: user.companyId,
      },
    });
  } catch (error) {
    throw mapPersistenceError(error, 'SLA_ATTACH_FAILED');
  }
}

export async function getWorkOrderSLA(userValue: FacilityUser | string, workOrderId: string) {
  const user = userFrom(userValue);
  const normalizedWorkOrderId = requireNonEmptyId(workOrderId, 'workOrderId');
  const db = getTenantPrisma(user.companyId);
  const workOrder = await db.workOrder.findFirst({
    where: {
      id: normalizedWorkOrderId,
      companyId: user.companyId,
      // Keep the status projection metadata-safe for soft-deleted parents.
      deletedAt: null,
    },
    select: { facilityId: true },
  });
  if (!workOrder?.facilityId || !(await assertFacilityAccess(user, workOrder.facilityId))) {
    throw new SLAServiceError('WORK_ORDER_NOT_FOUND', 404, 'Work order not found');
  }
  await requireEnabledFacility(user, workOrder.facilityId);
  const tracking = await db.workOrderSLA.findFirst({
    where: { workOrderId: normalizedWorkOrderId, facilityId: workOrder.facilityId, companyId: user.companyId },
    include: { slaConfig: true },
  });
  return projectTracking(tracking, user);
}

export async function checkSLABreaches(userValue: FacilityUser | string, facilityId: string) {
  const user = userFrom(userValue);
  requireMinimumRole(user, UserRole.MANAGER);
  const normalizedFacilityId = requireNonEmptyId(facilityId, 'facilityId');
  const { db } = await requireEnabledFacility(user, normalizedFacilityId);
  const now = new Date();
  const breached = await db.workOrderSLA.findMany({
    where: {
      facilityId: normalizedFacilityId,
      companyId: user.companyId,
      workOrder: { is: { status: { notIn: terminalStatuses }, deletedAt: null } },
      OR: [{ responseDeadline: { lt: now } }, { resolutionDeadline: { lt: now } }],
    },
    include: { slaConfig: true },
    orderBy: { responseDeadline: 'asc' },
  });
  logger.info('SLA breach check completed', { companyId: user.companyId, facilityId: normalizedFacilityId, breachedCount: breached.length });
  return breached.map((entry) => projectTracking(entry, user));
}

export async function escalateWorkOrder(companyId: string, workOrderSLAId: string, newLevel: number) {
  const db = getTenantPrisma(companyId);
  const result = await db.workOrderSLA.updateMany({
    where: { id: requireNonEmptyId(workOrderSLAId, 'workOrderSLAId'), companyId },
    data: { escalationLevel: newLevel },
  });
  if (result.count !== 1) throw new SLAServiceError('SLA_TRACKING_NOT_FOUND', 404, 'SLA tracking not found');
  return db.workOrderSLA.findFirst({ where: { id: workOrderSLAId, companyId } });
}
