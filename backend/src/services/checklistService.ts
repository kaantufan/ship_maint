import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';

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
  facilityId?: string;
  fields?: ChecklistFieldDef[];
}

export interface SubmitResponseInput {
  templateId: string;
  workOrderId: string;
  values: Record<string, any>;
  submittedById: string;
}

// ─── Service Functions ─────────────────────────────────────────────────

/**
 * Creates a new checklist template with field definitions stored as JSON.
 */
export async function createTemplate(companyId: string, data: CreateTemplateInput) {
  try {
    const db = getTenantPrisma(companyId);

    const template = await db.checklistTemplate.create({
      data: {
        name: data.name,
        description: data.description || null,
        facilityId: data.facilityId || null,
        fields: data.fields as any,
        companyId,
      },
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
export async function updateTemplate(companyId: string, templateId: string, data: UpdateTemplateInput) {
  try {
    const db = getTenantPrisma(companyId);

    const template = await db.checklistTemplate.update({
      where: { id: templateId },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.facilityId !== undefined && { facilityId: data.facilityId }),
        ...(data.fields !== undefined && { fields: data.fields as any }),
      },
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
export async function getTemplate(companyId: string, templateId: string) {
  try {
    const db = getTenantPrisma(companyId);

    const template = await db.checklistTemplate.findUnique({
      where: { id: templateId },
    });

    return template;
  } catch (error) {
    logger.error('Failed to get checklist template', { error, templateId, companyId });
    throw error;
  }
}

/**
 * Lists checklist templates, optionally filtered by facility.
 * Returns templates scoped to the given facility plus global templates (no facility).
 */
export async function listTemplates(companyId: string, facilityId?: string) {
  try {
    const db = getTenantPrisma(companyId);

    const where: any = {};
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
export async function cloneTemplate(companyId: string, templateId: string, newName: string) {
  try {
    const db = getTenantPrisma(companyId);

    const source = await db.checklistTemplate.findUnique({
      where: { id: templateId },
    });

    if (!source) {
      throw new Error(`Checklist template ${templateId} not found`);
    }

    const clone = await db.checklistTemplate.create({
      data: {
        name: newName,
        description: source.description,
        facilityId: source.facilityId,
        fields: source.fields as any,
        companyId,
      },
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
export async function submitResponse(companyId: string, data: SubmitResponseInput) {
  try {
    const db = getTenantPrisma(companyId);

    const response = await db.checklistResponse.create({
      data: {
        templateId: data.templateId,
        workOrderId: data.workOrderId,
        values: data.values as any,
        submittedById: data.submittedById,
        companyId,
      },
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
export async function getResponses(companyId: string, workOrderId: string) {
  try {
    const db = getTenantPrisma(companyId);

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
