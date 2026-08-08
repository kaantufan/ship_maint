import type { TenantPrismaClient } from '../config/tenantPrisma';
import { Prisma } from '@prisma/client';
import logger from '../config/logger';
import {
  FacilityScopeError,
  type FacilityScopeUser,
  assertEntityFacilityAccess,
  getAccessibleFacilityIds,
  resolveWorkOrderParent,
} from './facilityScopeService';

// ─── Types ─────────────────────────────────────────────────────────────

export type ChecklistFieldType = 'TEXT' | 'NUMBER' | 'PHOTO' | 'SIGNATURE' | 'YES_NO' | 'DROPDOWN';

export interface ChecklistFieldDef {
  id: string;
  type: ChecklistFieldType;
  label: string;
  required: boolean;
  helpText?: string;
  metadata?: Record<string, any>; // e.g. { min: 0, max: 100 } for NUMBER, { options: [...] } for DROPDOWN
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
  facilityId?: string | null;
  fields?: ChecklistFieldDef[];
}

export interface SubmitResponseInput {
  templateId: string;
  workOrderId: string;
  values: Record<string, any>;
  submittedById: string;
}

// ─── Service Functions ─────────────────────────────────────────────────

async function getListFacilityIds(
  db: TenantPrismaClient,
  user: FacilityScopeUser
): Promise<string[]> {
  const accessibleIds = await getAccessibleFacilityIds(db, user);
  if (accessibleIds !== null) return accessibleIds;

  const facilities = await db.facility.findMany({
    where: { deletedAt: null, isActive: true },
    select: { id: true },
  });
  return facilities.map(({ id }) => id);
}

const isSerializableConflict = (error: unknown): boolean => (
  typeof error === 'object'
  && error !== null
  && 'code' in error
  && (error as { code?: string }).code === 'P2034'
);

async function runChecklistTransaction<T>(
  db: TenantPrismaClient,
  operation: (tx: TenantPrismaClient) => Promise<T>
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await db.$transaction(
        (tx) => operation(tx as unknown as TenantPrismaClient),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );
    } catch (error) {
      if (!isSerializableConflict(error)) throw error;
      if (attempt === 2) {
        throw new FacilityScopeError(
          409,
          'CHECKLIST_TRANSACTION_CONFLICT',
          'Checklist data changed concurrently; retry the request'
        );
      }
    }
  }
  throw new FacilityScopeError(409, 'CHECKLIST_TRANSACTION_CONFLICT', 'Checklist data changed concurrently; retry the request');
}

/**
 * Creates a new checklist template with field definitions stored as JSON.
 */
export async function createTemplate(
  db: TenantPrismaClient,
  user: FacilityScopeUser,
  data: CreateTemplateInput
) {
  try {
    const template = await runChecklistTransaction(db, async (scopedTx) => {
      if (data.facilityId) {
        await assertEntityFacilityAccess(scopedTx, user, data.facilityId);
      }

      return scopedTx.checklistTemplate.create({
        data: {
          name: data.name,
          description: data.description || null,
          facilityId: data.facilityId || null,
          fields: data.fields as unknown as Prisma.InputJsonValue,
          companyId: user.companyId,
        },
      });
    });

    logger.info('Checklist template created', { templateId: template.id, companyId: user.companyId });
    return template;
  } catch (error) {
    logger.error('Failed to create checklist template', { error });
    throw error;
  }
}

/**
 * Updates an existing checklist template.
 */
export async function updateTemplate(
  db: TenantPrismaClient,
  user: FacilityScopeUser,
  templateId: string,
  data: UpdateTemplateInput
) {
  try {
    const template = await runChecklistTransaction(db, async (scopedTx) => {
      const existing = await getTemplate(scopedTx, user, templateId);
      if (!existing) return null;

      if (data.facilityId) {
        await assertEntityFacilityAccess(scopedTx, user, data.facilityId);
      }

      return scopedTx.checklistTemplate.update({
        where: { id: templateId, companyId: user.companyId },
        data: {
          ...(data.name !== undefined && { name: data.name }),
          ...(data.description !== undefined && { description: data.description }),
          ...(data.facilityId !== undefined && { facilityId: data.facilityId }),
          ...(data.fields !== undefined && { fields: data.fields as unknown as Prisma.InputJsonValue }),
        },
      });
    });

    logger.info('Checklist template updated', { templateId, companyId: user.companyId });
    return template;
  } catch (error) {
    logger.error('Failed to update checklist template', { error, templateId, companyId: user.companyId });
    throw error;
  }
}

/**
 * Gets a single checklist template by ID.
 */
export async function getTemplate(
  db: TenantPrismaClient,
  user: FacilityScopeUser,
  templateId: string
) {
  try {
    const template = await db.checklistTemplate.findFirst({
      where: { id: templateId, companyId: user.companyId },
    });

    if (template?.facilityId) {
      await assertEntityFacilityAccess(db, user, template.facilityId);
    }

    return template;
  } catch (error) {
    logger.error('Failed to get checklist template', { error, templateId, companyId: user.companyId });
    throw error;
  }
}

/**
 * Lists checklist templates, optionally filtered by facility.
 * Returns templates scoped to the given facility plus global templates (no facility).
 */
export async function listTemplates(
  db: TenantPrismaClient,
  user: FacilityScopeUser,
  facilityId?: string
) {
  try {
    const where: any = {};
    if (facilityId) {
      await assertEntityFacilityAccess(db, user, facilityId);
      where.OR = [
        { facilityId },
        { facilityId: null },
      ];
    } else {
      const facilityIds = await getListFacilityIds(db, user);
      where.OR = [
        { facilityId: null },
        { facilityId: { in: facilityIds } },
      ];
    }

    const templates = await db.checklistTemplate.findMany({
      where: { ...where, companyId: user.companyId },
      orderBy: { createdAt: 'desc' },
    });

    return templates;
  } catch (error) {
    logger.error('Failed to list checklist templates', { error, companyId: user.companyId, facilityId });
    throw error;
  }
}

/**
 * Duplicates an existing template with a new name.
 */
export async function cloneTemplate(
  db: TenantPrismaClient,
  user: FacilityScopeUser,
  templateId: string,
  newName: string
) {
  try {
    const clone = await runChecklistTransaction(db, async (scopedTx) => {
      const source = await getTemplate(scopedTx, user, templateId);

      if (!source) return null;

      return scopedTx.checklistTemplate.create({
        data: {
          name: newName,
          description: source.description,
          facilityId: source.facilityId,
          fields: source.fields as Prisma.InputJsonValue,
          companyId: user.companyId,
        },
      });
    });

    if (!clone) return null;
    logger.info('Checklist template cloned', { sourceId: templateId, cloneId: clone.id, companyId: user.companyId });
    return clone;
  } catch (error) {
    logger.error('Failed to clone checklist template', { error, templateId, companyId: user.companyId });
    throw error;
  }
}

/**
 * Submits a completed checklist response linked to a work order.
 */
export async function submitResponse(
  db: TenantPrismaClient,
  user: FacilityScopeUser,
  data: SubmitResponseInput
) {
  try {
    const response = await runChecklistTransaction(db, async (scopedTx) => {
      if (data.submittedById !== user.id) {
        throw new FacilityScopeError(
          403,
          'CHECKLIST_SUBMITTER_MISMATCH',
          'Checklist responses may only be submitted as the authenticated user'
        );
      }

      const [template, workOrder] = await Promise.all([
        getTemplate(scopedTx, user, data.templateId),
        resolveWorkOrderParent(scopedTx, user, data.workOrderId),
      ]);
      if (!template) {
        throw new FacilityScopeError(404, 'CHECKLIST_TEMPLATE_NOT_FOUND', 'Checklist template not found');
      }
      if (template.facilityId && template.facilityId !== workOrder.facilityId) {
        throw new FacilityScopeError(
          403,
          'CHECKLIST_FACILITY_MISMATCH',
          'Checklist template and work order must belong to the same facility'
        );
      }

      return scopedTx.checklistResponse.create({
        data: {
          templateId: data.templateId,
          workOrderId: data.workOrderId,
          values: data.values as unknown as Prisma.InputJsonValue,
          submittedById: data.submittedById,
          companyId: user.companyId,
        },
      });
    });

    logger.info(
      'Checklist response submitted',
      { responseId: response.id, templateId: data.templateId, workOrderId: data.workOrderId, companyId: user.companyId },
    );
    return response;
  } catch (error) {
    logger.error('Failed to submit checklist response', { error, companyId: user.companyId });
    throw error;
  }
}

/**
 * Gets all checklist responses for a given work order.
 */
export async function getResponses(
  db: TenantPrismaClient,
  user: FacilityScopeUser,
  workOrderId: string
) {
  try {
    await resolveWorkOrderParent(db, user, workOrderId);

    const responses = await db.checklistResponse.findMany({
      where: {
        companyId: user.companyId,
        workOrderId,
        workOrder: { companyId: user.companyId },
        template: { companyId: user.companyId },
      },
      include: {
        template: true,
      },
      orderBy: { submittedAt: 'desc' },
    });

    return responses;
  } catch (error) {
    logger.error('Failed to get checklist responses', { error, workOrderId, companyId: user.companyId });
    throw error;
  }
}
