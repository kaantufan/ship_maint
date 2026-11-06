import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { Prisma, UserRole } from '@prisma/client';
import logger from '../config/logger';
import { isRoleAtLeast } from '../config/rbac';
import {
  assertEntityFacilityAccess,
  getAccessibleFacilityIds,
  resolveWorkOrderParent,
  type FacilityScopeUser,
} from './facilityScopeService';

// ─── Types ─────────────────────────────────────────────────────────────

export type ChecklistFieldType = 'TEXT' | 'NUMBER' | 'PHOTO' | 'SIGNATURE' | 'YES_NO' | 'DROPDOWN';

export interface ChecklistFieldDef {
  id: string;
  type: ChecklistFieldType;
  label: string;
  required: boolean;
  helpText?: string;
  metadata?: Record<string, Prisma.InputJsonValue>; // e.g. { min: 0, max: 100 } for NUMBER, { options: [...] } for DROPDOWN
}

export interface CreateTemplateInput {
  name: string;
  description?: string;
  facilityId?: string;
  fields: ChecklistFieldDef[];
}

export interface UpdateTemplateInput {
  name?: string;
  description?: string;
  facilityId?: string;
  fields?: ChecklistFieldDef[];
}

export interface SubmitResponseInput {
  templateId: string;
  workOrderId: string;
  values: Record<string, Prisma.InputJsonValue>;
  submittedById: string;
}

export class ChecklistContractError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ChecklistContractError';
  }
}

type ChecklistActor = FacilityScopeUser;
type ChecklistDb = Omit<
  TenantPrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hasRequiredValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return value !== null && value !== undefined && value !== false;
}

export function assertRequiredChecklistValues(
  fields: unknown,
  values: unknown,
): asserts values is Record<string, unknown> {
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new ChecklistContractError(400, 'CHECKLIST_VALUES_INVALID', 'Checklist values must be an object');
  }
  const fieldDefinitions = Array.isArray(fields) ? fields as ChecklistFieldDef[] : [];
  const responseValues = values as Record<string, unknown>;
  const missing = fieldDefinitions.find((field) => field.required && !hasRequiredValue(responseValues[field.id]));
  if (missing) {
    throw new ChecklistContractError(
      400,
      'CHECKLIST_REQUIRED_FIELD_MISSING',
      `Required checklist field is missing: ${missing.label}`,
    );
  }
}

async function resolveLiveActor(
  tx: ChecklistDb,
  actor: ChecklistActor,
  minimumRole: UserRole,
): Promise<ChecklistActor> {
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${actor.id} AND "companyId" = ${actor.companyId} FOR UPDATE`;
  }
  const live = await tx.user.findFirst({
    where: {
      id: actor.id,
      companyId: actor.companyId,
      status: 'APPROVED',
      isActive: true,
      deletedAt: null,
    },
    select: { id: true, companyId: true, role: true },
  });
  if (!live || !isRoleAtLeast(live.role, minimumRole)) {
    throw new ChecklistContractError(403, 'INSUFFICIENT_ROLE', `This action requires at least ${minimumRole} role`);
  }
  return live as ChecklistActor;
}

// Org-wide templates (facilityId null) apply to every facility, so only ADMIN+ may write them;
// MANAGER keeps facility-scoped templates.
function assertOrgWideTemplateWriter(liveActor: ChecklistActor): void {
  if (!isRoleAtLeast(liveActor.role, UserRole.ADMIN)) {
    throw new ChecklistContractError(403, 'CHECKLIST_ORG_TEMPLATE_ADMIN_ONLY', 'Only administrators can manage organization-wide checklist templates');
  }
}

async function accessibleActiveFacilityIds(db: ChecklistDb, actor: ChecklistActor): Promise<string[]> {
  const accessible = await getAccessibleFacilityIds(db as TenantPrismaClient, actor);
  if (accessible !== null) return accessible;
  const facilities = await db.facility.findMany({
    where: { isActive: true, deletedAt: null },
    select: { id: true },
  });
  return facilities.map(({ id }: { id: string }) => id);
}

async function resolveScopedTemplate(
  db: ChecklistDb,
  actor: ChecklistActor,
  templateId: string,
) {
  const facilityIds = await accessibleActiveFacilityIds(db, actor);
  return db.checklistTemplate.findFirst({
    where: {
      id: templateId,
      isActive: true,
      OR: [{ facilityId: null }, { facilityId: { in: facilityIds } }],
    },
  });
}

async function lockChecklistSubmissionContext(
  tx: ChecklistDb,
  actor: ChecklistActor,
  workOrderId: string,
) {
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${actor.companyId} || ':work-execution:' || ${workOrderId}, 0)
    )::text AS "lock"
  `;
  await tx.$queryRaw`
    SELECT "id"
    FROM "work_orders"
    WHERE "id" = ${workOrderId}
      AND "companyId" = ${actor.companyId}
    FOR UPDATE
  `;
  const workOrder = await tx.workOrder.findFirst({
    where: { id: workOrderId, companyId: actor.companyId, deletedAt: null },
    select: { id: true, facilityId: true, status: true },
  });
  if (!workOrder?.facilityId) {
    throw new ChecklistContractError(404, 'WORK_ORDER_NOT_FOUND', 'Work order not found');
  }

  await tx.$queryRaw`
    SELECT "id"
    FROM "facilities"
    WHERE "id" = ${workOrder.facilityId}
      AND "companyId" = ${actor.companyId}
    FOR UPDATE
  `;
  const facility = await tx.facility.findFirst({
    where: { id: workOrder.facilityId, isActive: true, deletedAt: null },
    select: { id: true },
  });
  if (!facility) {
    throw new ChecklistContractError(404, 'WORK_ORDER_NOT_FOUND', 'Work order not found');
  }

  const liveActor = await resolveLiveActor(tx, actor, UserRole.TECHNICIAN);
  if (liveActor.role !== UserRole.ADMIN && liveActor.role !== UserRole.SUPER_ADMIN) {
    await tx.$queryRaw`
      SELECT "id"
      FROM "facility_assignments"
      WHERE "companyId" = ${actor.companyId}
        AND "facilityId" = ${workOrder.facilityId}
        AND "userId" = ${actor.id}
      FOR UPDATE
    `;
    const assignment = await tx.facilityAssignment.findFirst({
      where: {
        companyId: actor.companyId,
        facilityId: workOrder.facilityId,
        userId: actor.id,
      },
      select: { id: true },
    });
    if (!assignment) {
      throw new ChecklistContractError(403, 'FACILITY_ACCESS_DENIED', 'Facility access denied');
    }
  }

  if (workOrder.status === 'COMPLETED' || workOrder.status === 'CANCELLED') {
    throw new ChecklistContractError(
      409,
      'WORK_ORDER_NOT_EXECUTABLE',
      'Checklist responses cannot be submitted after work execution is finished',
    );
  }
  return { liveActor, workOrder };
}

// ─── Service Functions ─────────────────────────────────────────────────

/**
 * Creates a new checklist template with field definitions stored as JSON.
 */
export async function createTemplate(actor: ChecklistActor, data: CreateTemplateInput) {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    const template = await db.$transaction(async (tx: ChecklistDb) => {
      const liveActor = await resolveLiveActor(tx, actor, UserRole.MANAGER);
      if (data.facilityId) {
        await assertEntityFacilityAccess(tx as TenantPrismaClient, liveActor, data.facilityId);
      } else {
        assertOrgWideTemplateWriter(liveActor);
      }
      return tx.checklistTemplate.create({
        data: {
          name: data.name,
          description: data.description || null,
          facilityId: data.facilityId || null,
          fields: data.fields as unknown as Prisma.InputJsonValue,
          companyId,
        },
      });
    });

    logger.info('Checklist template created', { templateId: template.id, companyId });
    return template;
  } catch (error) {
    logger.error('Failed to create checklist template', { error, companyId });
    throw error;
  }
}

/**
 * Updates an existing checklist template.
 */
export async function updateTemplate(actor: ChecklistActor, templateId: string, data: UpdateTemplateInput) {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    const template = await db.$transaction(async (tx: ChecklistDb) => {
      const liveActor = await resolveLiveActor(tx, actor, UserRole.MANAGER);
      const existing = await resolveScopedTemplate(tx, liveActor, templateId);
      if (!existing) throw new ChecklistContractError(404, 'CHECKLIST_TEMPLATE_NOT_FOUND', 'Template not found');
      // Editing an org-wide template, or turning a facility template into one, is org-wide authority.
      if (!existing.facilityId || (data.facilityId !== undefined && !data.facilityId)) {
        assertOrgWideTemplateWriter(liveActor);
      }
      if (data.facilityId) {
        await assertEntityFacilityAccess(tx as TenantPrismaClient, liveActor, data.facilityId);
      }
      return tx.checklistTemplate.update({
        where: { id: templateId },
        data: {
          ...(data.name !== undefined && { name: data.name }),
          ...(data.description !== undefined && { description: data.description }),
          ...(data.facilityId !== undefined && { facilityId: data.facilityId }),
          ...(data.fields !== undefined && {
            fields: data.fields as unknown as Prisma.InputJsonValue,
          }),
        },
      });
    });

    logger.info('Checklist template updated', { templateId, companyId });
    return template;
  } catch (error) {
    logger.error('Failed to update checklist template', { error, templateId, companyId });
    throw error;
  }
}

/**
 * Gets a single checklist template by ID.
 */
export async function getTemplate(actor: ChecklistActor, templateId: string) {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    return resolveScopedTemplate(db, actor, templateId);
  } catch (error) {
    logger.error('Failed to get checklist template', { error, templateId, companyId });
    throw error;
  }
}

/**
 * Lists checklist templates, optionally filtered by facility.
 * Returns templates scoped to the given facility plus global templates (no facility).
 */
export async function listTemplates(actor: ChecklistActor, facilityId?: string) {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    const facilityIds = await accessibleActiveFacilityIds(db, actor);
    if (facilityId && !facilityIds.includes(facilityId)) {
      throw new ChecklistContractError(404, 'CHECKLIST_TEMPLATE_NOT_FOUND', 'Template not found');
    }
    const where: Prisma.ChecklistTemplateWhereInput = {
      OR: [
        { facilityId: null },
        { facilityId: { in: facilityIds } },
      ],
    };
    if (facilityId) {
      where.OR = [
        { facilityId },
        { facilityId: null },
      ];
    }

    const templates = await db.checklistTemplate.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return templates;
  } catch (error) {
    logger.error('Failed to list checklist templates', { error, companyId, facilityId });
    throw error;
  }
}

/**
 * Duplicates an existing template with a new name.
 */
export async function cloneTemplate(actor: ChecklistActor, templateId: string, newName: string) {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    const clone = await db.$transaction(async (tx: ChecklistDb) => {
      const liveActor = await resolveLiveActor(tx, actor, UserRole.MANAGER);
      const source = await resolveScopedTemplate(tx, liveActor, templateId);
      if (!source) throw new ChecklistContractError(404, 'CHECKLIST_TEMPLATE_NOT_FOUND', 'Template not found');
      if (!source.facilityId) assertOrgWideTemplateWriter(liveActor);
      return tx.checklistTemplate.create({
        data: {
          name: newName,
          description: source.description,
          facilityId: source.facilityId,
          fields: source.fields as Prisma.InputJsonValue,
          companyId,
        },
      });
    });

    logger.info('Checklist template cloned', { sourceId: templateId, cloneId: clone.id, companyId });
    return clone;
  } catch (error) {
    logger.error('Failed to clone checklist template', { error, templateId, companyId });
    throw error;
  }
}

/**
 * Submits a completed checklist response linked to a work order.
 */
export async function submitResponse(actor: ChecklistActor, data: SubmitResponseInput) {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    if (data.submittedById !== actor.id) {
      throw new ChecklistContractError(403, 'CHECKLIST_ACTOR_MISMATCH', 'Checklist actor does not match the session');
    }
    const response = await db.$transaction(async (tx: ChecklistDb) => {
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${companyId} || ':checklist:' || ${data.templateId} || ':' || ${data.workOrderId}, 0)
        )::text AS "lock"
      `;
      const { workOrder } = await lockChecklistSubmissionContext(tx, actor, data.workOrderId);
      const template = await tx.checklistTemplate.findFirst({
        where: {
          id: data.templateId,
          isActive: true,
          OR: [{ facilityId: null }, { facilityId: workOrder.facilityId }],
        },
      });
      if (!template) throw new ChecklistContractError(404, 'CHECKLIST_TEMPLATE_NOT_FOUND', 'Template not found');
      assertRequiredChecklistValues(template.fields, data.values);

      const existing = await tx.checklistResponse.findFirst({
        where: { templateId: data.templateId, workOrderId: data.workOrderId },
        orderBy: { submittedAt: 'desc' },
      });
      if (existing) {
        if (existing.submittedById === actor.id && stableJson(existing.values) === stableJson(data.values)) {
          return existing;
        }
        throw new ChecklistContractError(
          409,
          'CHECKLIST_RESPONSE_CONFLICT',
          'A different checklist response already exists for this work order',
        );
      }

      return tx.checklistResponse.create({
        data: {
          templateId: data.templateId,
          workOrderId: data.workOrderId,
          values: data.values,
          submittedById: actor.id,
          companyId,
        },
      });
    });

    logger.info(
      'Checklist response submitted',
      { responseId: response.id, templateId: data.templateId, workOrderId: data.workOrderId, companyId },
    );
    return response;
  } catch (error) {
    logger.error('Failed to submit checklist response', { error, companyId });
    throw error;
  }
}

/**
 * Gets all checklist responses for a given work order.
 */
export async function getResponses(actor: ChecklistActor, workOrderId: string) {
  const companyId = actor.companyId;
  try {
    const db = getTenantPrisma(companyId);
    await resolveWorkOrderParent(db, actor, workOrderId);

    const responses = await db.checklistResponse.findMany({
      where: { workOrderId },
      include: {
        template: true,
      },
      orderBy: { submittedAt: 'desc' },
    });

    return responses;
  } catch (error) {
    logger.error('Failed to get checklist responses', { error, workOrderId, companyId });
    throw error;
  }
}
