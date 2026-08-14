import { getTenantPrisma } from '../config/tenantPrisma';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import type { Prisma } from '@prisma/client';
import logger from '../config/logger';
import { DOCUMENT_FACILITY_INCLUDE } from './facilityScopeService';
import { isDocumentMalwareResultTrusted } from './documentMalwareTrust';

export type CheckStatus = 'not_assessed' | 'compliant' | 'non_compliant' | 'partially_compliant' | 'not_applicable';

export interface FrameworkWithStats {
  id: string;
  code: string;
  version: string;
  description: string;
  isActive: boolean;
  totalSections: number;
  totalChecks: number;
  compliantChecks: number;
  compliancePercentage: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SectionNode {
  id: string;
  sectionNo: string;
  title: string;
  description: string | null;
  sortOrder: number;
  parentId: string | null;
  children: SectionNode[];
  checks: ComplianceCheckSummary[];
  _count: {
    checks: number;
    children: number;
  };
}

export interface ComplianceCheckSummary {
  id: string;
  requirement: string;
  evidence: string | null;
  status: CheckStatus;
  assessedDate: Date | null;
  assessedBy: string | null;
  nextReviewDate: Date | null;
  documentUrl: string | null;
  evidenceDocumentId: string | null;
  notes: string | null;
  priority: string;
  facilityId: string;
  sectionId: string;
}

export interface UpdateCheckInput {
  status: CheckStatus;
  notes?: string;
  evidence?: string;
  documentUrl?: string;
  evidenceDocumentId?: string;
  nextReviewDate?: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasCleanEvidence(value: unknown): boolean {
  return isRecord(value)
    && typeof value.evidenceDocumentId === 'string'
    && isRecord(value.evidenceDocument)
    && isDocumentMalwareResultTrusted(value.evidenceDocument);
}

function toComplianceCheckSummary(value: unknown): ComplianceCheckSummary[] {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.requirement !== 'string'
    || typeof value.status !== 'string'
    || !isCheckStatus(value.status)
    || typeof value.priority !== 'string'
    || typeof value.facilityId !== 'string'
    || typeof value.sectionId !== 'string') return [];

  return [{
    id: value.id,
    requirement: value.requirement,
    evidence: typeof value.evidence === 'string' ? value.evidence : null,
    status: value.status,
    assessedDate: value.assessedDate instanceof Date ? value.assessedDate : null,
    assessedBy: typeof value.assessedBy === 'string' ? value.assessedBy : null,
    nextReviewDate: value.nextReviewDate instanceof Date ? value.nextReviewDate : null,
    documentUrl: typeof value.documentUrl === 'string' ? value.documentUrl : null,
    evidenceDocumentId: typeof value.evidenceDocumentId === 'string' ? value.evidenceDocumentId : null,
    notes: typeof value.notes === 'string' ? value.notes : null,
    priority: value.priority,
    facilityId: value.facilityId,
    sectionId: value.sectionId,
  }];
}

function isCheckStatus(value: string): value is CheckStatus {
  return ['not_assessed', 'compliant', 'non_compliant', 'partially_compliant', 'not_applicable'].includes(value);
}

export class ComplianceEvidenceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 409,
  ) {
    super(message);
    this.name = 'ComplianceEvidenceError';
  }
}

// ─── Service Functions ─────────────────────────────────────────────────

/**
 * Lists all compliance frameworks for a company with calculated statistics.
 */
export async function listFrameworks(
  companyId: string,
  facilityId?: string
): Promise<FrameworkWithStats[]> {
  try {
    const db = getTenantPrisma(companyId);

    const frameworks = await db.complianceFramework.findMany({
      where: { isActive: true },
      include: {
        sections: {
          include: {
            _count: {
              select: { checks: true, children: true }
            },
            checks: facilityId ? {
              where: { facilityId },
              select: {
                id: true,
                status: true,
                evidenceDocumentId: true,
                evidenceDocument: { include: DOCUMENT_FACILITY_INCLUDE }
              }
            } : false
          }
        }
      },
      orderBy: { code: 'asc' }
    });

    return frameworks.map(fw => {
      let totalChecks = 0;
      let compliantChecks = 0;

      // Count checks from all sections
      fw.sections.forEach(section => {
        if (facilityId && 'checks' in section && Array.isArray(section.checks)) {
          totalChecks += section.checks.length;
          compliantChecks += section.checks.filter((c) =>
            c.status === 'not_applicable'
            || c.status === 'compliant' && hasCleanEvidence(c)
          ).length;
        } else {
          totalChecks += section._count.checks;
          // Without facility filter, we can't know compliance status
          // Assume all are non-compliant for conservative estimate
        }
      });

      const compliancePercentage = totalChecks > 0
        ? Math.round((compliantChecks / totalChecks) * 100)
        : 0;

      return {
        id: fw.id,
        code: fw.code,
        version: fw.version,
        description: fw.description,
        isActive: fw.isActive,
        totalSections: fw.sections.length,
        totalChecks,
        compliantChecks,
        compliancePercentage,
        createdAt: fw.createdAt,
        updatedAt: fw.updatedAt
      };
    });
  } catch (error) {
    logger.error('Failed to list compliance frameworks', { error, companyId, facilityId });
    throw error;
  }
}

/**
 * Gets all sections for a framework in a hierarchical structure.
 */
export async function getFrameworkSections(
  frameworkId: string,
  companyId: string,
  facilityId?: string
): Promise<SectionNode[]> {
  try {
    const db = getTenantPrisma(companyId);

    // Get all sections for this framework
    const allSections = await db.complianceSection.findMany({
      where: { frameworkId, framework: { companyId } },
      include: {
        _count: {
          select: { checks: true, children: true }
        },
        checks: facilityId ? {
          where: { facilityId },
          select: {
            id: true,
            requirement: true,
            evidence: true,
            status: true,
            assessedDate: true,
            assessedBy: true,
            nextReviewDate: true,
            documentUrl: true,
            evidenceDocumentId: true,
            notes: true,
            priority: true,
            facilityId: true,
            sectionId: true
          }
        } : false
      },
      orderBy: [{ sortOrder: 'asc' }, { sectionNo: 'asc' }]
    });

    // Build hierarchical tree
    const sectionMap = new Map<string, SectionNode>();
    const rootSections: SectionNode[] = [];

    // First pass: create all nodes
    allSections.forEach(section => {
      const checks = facilityId && 'checks' in section && Array.isArray(section.checks)
        ? section.checks.flatMap(toComplianceCheckSummary)
        : [];

      sectionMap.set(section.id, {
        id: section.id,
        sectionNo: section.sectionNo,
        title: section.title,
        description: section.description,
        sortOrder: section.sortOrder,
        parentId: section.parentId,
        children: [],
        checks,
        _count: {
          checks: section._count.checks,
          children: section._count.children
        }
      });
    });

    // Second pass: build parent-child relationships
    sectionMap.forEach(node => {
      if (node.parentId) {
        const parent = sectionMap.get(node.parentId);
        if (parent) {
          parent.children.push(node);
        }
      } else {
        rootSections.push(node);
      }
    });

    return rootSections;
  } catch (error) {
    logger.error('Failed to get framework sections', { error, frameworkId, companyId, facilityId });
    throw error;
  }
}

/**
 * Gets all checks for a specific section.
 */
export async function getSectionChecks(
  sectionId: string,
  facilityId: string,
  companyId: string
): Promise<ComplianceCheckSummary[]> {
  try {
    const db = getTenantPrisma(companyId);

    const checks = await db.complianceCheck.findMany({
      where: {
        sectionId,
        facilityId
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }]
    });

    return checks.map(check => ({
      id: check.id,
      requirement: check.requirement,
      evidence: check.evidence,
      status: check.status as CheckStatus,
      assessedDate: check.assessedDate,
      assessedBy: check.assessedBy,
      nextReviewDate: check.nextReviewDate,
      documentUrl: check.documentUrl,
      evidenceDocumentId: check.evidenceDocumentId,
      notes: check.notes,
      priority: check.priority,
      facilityId: check.facilityId,
      sectionId: check.sectionId
    }));
  } catch (error) {
    logger.error('Failed to get section checks', { error, sectionId, facilityId, companyId });
    throw error;
  }
}

/**
 * Updates the status of a compliance check.
 */
export async function updateCheckStatus(
  checkId: string,
  data: UpdateCheckInput,
  userId: string,
  companyId: string,
  database?: TenantPrismaClient,
): Promise<ComplianceCheckSummary> {
  try {
    const db = database ?? getTenantPrisma(companyId);

    // First verify the check belongs to this tenant
    const existingCheck = await db.complianceCheck.findUnique({
      where: { id: checkId }
    });

    if (!existingCheck) {
      throw new Error('Compliance check not found');
    }

    if (data.status === 'not_applicable' && !data.notes?.trim()) {
      throw new ComplianceEvidenceError(
        'NOT_APPLICABLE_JUSTIFICATION_REQUIRED',
        'A justification is required when a check is not applicable',
        400,
      );
    }

    let verifiedEvidenceDocumentId: string | undefined;
    if (data.evidenceDocumentId !== undefined || data.status === 'compliant') {
      if (!data.evidenceDocumentId || !data.evidence?.trim()) {
        throw new ComplianceEvidenceError(
          'COMPLIANCE_EVIDENCE_REQUIRED',
          'A clean evidence document and evidence description are required for compliant status',
          400,
        );
      }
      const evidenceDocument = await db.document.findFirst({
        where: {
          id: data.evidenceDocumentId,
          companyId,
          facilityId: existingCheck.facilityId,
        },
        include: DOCUMENT_FACILITY_INCLUDE,
      });
      if (!evidenceDocument || !isDocumentMalwareResultTrusted(evidenceDocument)) {
        throw new ComplianceEvidenceError(
          'COMPLIANCE_EVIDENCE_UNVERIFIED',
          'Evidence must be clean and belong to the compliance check facility',
          400,
        );
      }
      verifiedEvidenceDocumentId = evidenceDocument.id;
    }

    const updateData: Prisma.ComplianceCheckUncheckedUpdateInput = {
      status: data.status,
      updatedAt: new Date()
    };

    // Set assessed date and user when status changes from not_assessed
    if (data.status !== 'not_assessed') {
      updateData.assessedDate = new Date();
      updateData.assessedBy = userId;
    }

    if (data.notes !== undefined) {
      updateData.notes = data.notes;
    }

    if (data.evidence !== undefined) {
      updateData.evidence = data.evidence;
    }

    if (data.documentUrl !== undefined) {
      updateData.documentUrl = data.documentUrl;
    }

    if (verifiedEvidenceDocumentId !== undefined) {
      updateData.evidenceDocumentId = verifiedEvidenceDocumentId;
    }

    if (data.nextReviewDate !== undefined) {
      updateData.nextReviewDate = data.nextReviewDate;
    }

    const updated = await db.complianceCheck.update({
      where: { id: checkId },
      data: updateData
    });

    logger.info('Compliance check updated', {
      checkId,
      status: data.status,
      userId,
      companyId
    });

    return {
      id: updated.id,
      requirement: updated.requirement,
      evidence: updated.evidence,
      status: updated.status as CheckStatus,
      assessedDate: updated.assessedDate,
      assessedBy: updated.assessedBy,
      nextReviewDate: updated.nextReviewDate,
      documentUrl: updated.documentUrl,
      evidenceDocumentId: updated.evidenceDocumentId,
      notes: updated.notes,
      priority: updated.priority,
      facilityId: updated.facilityId,
      sectionId: updated.sectionId
    };
  } catch (error) {
    logger.error('Failed to update check status', { error, checkId, companyId, userId });
    throw error;
  }
}

/**
 * Calculates compliance percentage for a framework at a facility.
 */
export async function calculateCompliancePercentage(
  frameworkId: string,
  facilityId: string,
  companyId: string,
  database?: TenantPrismaClient,
): Promise<{
  frameworkId: string;
  facilityId: string;
  totalChecks: number;
  compliantChecks: number;
  nonCompliantChecks: number;
  partiallyCompliantChecks: number;
  notAssessedChecks: number;
  notApplicableChecks: number;
  unknownEvidenceChecks: number;
  compliancePercentage: number;
}> {
  try {
    const db = database ?? getTenantPrisma(companyId);

    // Get all sections for this framework
    const sections = await db.complianceSection.findMany({
      where: { frameworkId, framework: { companyId } },
      select: { id: true }
    });

    const sectionIds = sections.map(s => s.id);

    // Get all checks for these sections at this facility
    const checks = await db.complianceCheck.findMany({
      where: {
        sectionId: { in: sectionIds },
        facilityId
      },
      select: {
        status: true,
        evidenceDocumentId: true,
        evidenceDocument: { include: DOCUMENT_FACILITY_INCLUDE },
      }
    });

    const totalChecks = checks.length;
    const compliantChecks = checks.filter(c =>
      c.status === 'compliant'
      && c.evidenceDocumentId !== null
      && hasCleanEvidence(c)
    ).length;
    const nonCompliantChecks = checks.filter(c => c.status === 'non_compliant').length;
    const partiallyCompliantChecks = checks.filter(c => c.status === 'partially_compliant').length;
    const notAssessedChecks = checks.filter(c => c.status === 'not_assessed').length;
    const notApplicableChecks = checks.filter(c => c.status === 'not_applicable').length;
    const unknownEvidenceChecks = checks.filter(c =>
      c.status === 'not_assessed'
      || (
        c.status === 'compliant'
        && (
          c.evidenceDocumentId === null
          || !hasCleanEvidence(c)
        )
      )
    ).length;

    // Explicitly justified not-applicable checks are excluded. Unknown or
    // missing evidence remains in the denominator and can never pass.
    const denominator = totalChecks - notApplicableChecks;
    const compliancePercentage = denominator > 0
      ? Math.round((compliantChecks / denominator) * 100)
      : 0;

    return {
      frameworkId,
      facilityId,
      totalChecks,
      compliantChecks,
      nonCompliantChecks,
      partiallyCompliantChecks,
      notAssessedChecks,
      notApplicableChecks,
      unknownEvidenceChecks,
      compliancePercentage
    };
  } catch (error) {
    logger.error('Failed to calculate compliance percentage', { error, frameworkId, facilityId, companyId });
    throw error;
  }
}

/**
 * Bulk create compliance checks for a facility when a framework is assigned.
 * This creates checks for all sections in the framework.
 */
export async function initializeFrameworkChecks(
  frameworkId: string,
  facilityId: string,
  companyId: string
): Promise<{ created: number; skipped: number }> {
  try {
    const db = getTenantPrisma(companyId);

    // Get all sections for this framework
    const sections = await db.complianceSection.findMany({
      where: { frameworkId, framework: { companyId } },
      include: {
        checks: {
          where: { facilityId },
          select: { id: true }
        }
      }
    });

    let created = 0;
    let skipped = 0;

    // For each section, create a check if one doesn't exist
    for (const section of sections) {
      if (section.checks.length > 0) {
        skipped += section.checks.length;
        continue;
      }

      // Create default check for this section at this facility
      await db.complianceCheck.create({
        data: {
          requirement: section.title,
          evidence: null,
          status: 'not_assessed',
          priority: 'medium',
          sectionId: section.id,
          facilityId,
          companyId
        }
      });
      created++;
    }

    logger.info('Framework checks initialized', {
      frameworkId,
      facilityId,
      companyId,
      created,
      skipped
    });

    return { created, skipped };
  } catch (error) {
    logger.error('Failed to initialize framework checks', { error, frameworkId, facilityId, companyId });
    throw error;
  }
}
