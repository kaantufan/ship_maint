import { Router, Request, Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { authenticate, requireRole } from '../middleware';
import { UserRole } from '@prisma/client';
import { isAdminRole } from '../config/rbac';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { validateDocumentUrl } from '../middleware/validators';
import { assertFacilityAccess, assertFacilityReadAccess } from '../middleware/facilityAccess';
import {
  listFrameworks,
  getFrameworkSections,
  getSectionChecks,
  updateCheckStatus,
  calculateCompliancePercentage,
  CheckStatus,
  ComplianceEvidenceError,
} from '../services/complianceService';

const router = Router();
const VALID_CHECK_STATUSES: CheckStatus[] = [
  'not_assessed',
  'compliant',
  'non_compliant',
  'partially_compliant',
  'not_applicable'
];

// Validation helpers
const handleValidationErrors = (req: Request, res: Response): boolean => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    return false;
  }
  return true;
};

// ─── GET /frameworks ───────────────────────────────────────────────────
// List all compliance frameworks with statistics
router.get('/frameworks',
  authenticate,
  query('facilityId').optional().isUUID().withMessage('Invalid facility ID'),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      // Without a selector, non-admins count the facility in context, never the whole tenant.
      const facilityId = (req.query.facilityId as string | undefined)
        ?? (isAdminRole(user.role) ? undefined : req.facility?.id);

      if (facilityId && !(await assertFacilityReadAccess(user, facilityId))) {
        res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
        return;
      }

      const frameworks = await listFrameworks(user.companyId, facilityId);

      res.json({ success: true, data: frameworks });
    } catch (error) {
      logger.error('Error fetching compliance frameworks', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch compliance frameworks' });
    }
  }
);

// ─── GET /frameworks/:id ─────────────────────────────────────────────────
// Get single framework details
router.get('/frameworks/:id',
  authenticate,
  param('id').isUUID().withMessage('Invalid framework ID'),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      const db = getTenantPrisma(user.companyId);

      const framework = await db.complianceFramework.findUnique({
        where: { id: req.params.id },
        include: {
          _count: {
            select: { sections: true }
          }
        }
      });

      if (!framework) {
        res.status(404).json({ success: false, error: 'Framework not found' });
        return;
      }

      res.json({ success: true, data: framework });
    } catch (error) {
      logger.error('Error fetching compliance framework', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch compliance framework' });
    }
  }
);

// ─── GET /frameworks/:id/sections ────────────────────────────────────────
// Get hierarchical sections for a framework
router.get('/frameworks/:id/sections',
  authenticate,
  param('id').isUUID().withMessage('Invalid framework ID'),
  query('facilityId').optional().isUUID().withMessage('Invalid facility ID'),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      const frameworkId = req.params.id;
      // Without a selector, non-admins count the facility in context, never the whole tenant.
      const facilityId = (req.query.facilityId as string | undefined)
        ?? (isAdminRole(user.role) ? undefined : req.facility?.id);

      if (facilityId && !(await assertFacilityReadAccess(user, facilityId))) {
        res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
        return;
      }

      // Verify framework exists and belongs to tenant
      const db = getTenantPrisma(user.companyId);
      const framework = await db.complianceFramework.findUnique({
        where: { id: frameworkId },
        select: { id: true }
      });

      if (!framework) {
        res.status(404).json({ success: false, error: 'Framework not found' });
        return;
      }

      const sections = await getFrameworkSections(frameworkId, user.companyId, facilityId);

      res.json({ success: true, data: sections });
    } catch (error) {
      logger.error('Error fetching framework sections', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch framework sections' });
    }
  }
);

// ─── GET /frameworks/:id/stats ───────────────────────────────────────────
// Get compliance statistics for a framework at a facility
router.get('/frameworks/:id/stats',
  authenticate,
  param('id').isUUID().withMessage('Invalid framework ID'),
  query('facilityId').isUUID().withMessage('Facility ID is required'),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      const frameworkId = req.params.id;
      const facilityId = req.query.facilityId as string;

      if (!(await assertFacilityReadAccess(user, facilityId))) {
        res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
        return;
      }

      const stats = await calculateCompliancePercentage(frameworkId, facilityId, user.companyId);

      res.json({ success: true, data: stats });
    } catch (error) {
      logger.error('Error fetching framework stats', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch framework statistics' });
    }
  }
);

// ─── GET /sections/:id/checks ──────────────────────────────────────────
// Get all checks for a specific section
router.get('/sections/:id/checks',
  authenticate,
  param('id').isUUID().withMessage('Invalid section ID'),
  query('facilityId').isUUID().withMessage('Facility ID is required'),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      const sectionId = req.params.id;
      const facilityId = req.query.facilityId as string;

      if (!(await assertFacilityReadAccess(user, facilityId))) {
        res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
        return;
      }

      // Verify section exists
      const db = getTenantPrisma(user.companyId);
      const section = await db.complianceSection.findUnique({
        where: { id: sectionId },
        select: {
          id: true,
          framework: { select: { companyId: true } }
        }
      });

      if (!section) {
        res.status(404).json({ success: false, error: 'Section not found' });
        return;
      }

      if (section.framework.companyId !== user.companyId) {
        res.status(403).json({ success: false, error: 'Access denied' });
        return;
      }

      const checks = await getSectionChecks(sectionId, facilityId, user.companyId);

      res.json({ success: true, data: checks });
    } catch (error) {
      logger.error('Error fetching section checks', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch section checks' });
    }
  }
);

// ─── PUT /checks/:id ─────────────────────────────────────────────────────
// Update check status (admin/manager only)
router.put('/checks/:id',
  authenticate,
  requireRole(UserRole.MANAGER),
  param('id').isUUID().withMessage('Invalid check ID'),
  body('status').isIn(VALID_CHECK_STATUSES).withMessage('Invalid status value'),
  body('notes').optional().isString().trim().isLength({ max: 2000 }),
  body('evidence').optional().isString().trim().isLength({ max: 1000 }),
  validateDocumentUrl(500),
  body('evidenceDocumentId').optional().isUUID(),
  body('nextReviewDate').optional().isISO8601().toDate(),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      const checkId = req.params.id;
      const { status, notes, evidence, documentUrl, evidenceDocumentId, nextReviewDate } = req.body;

      const db = getTenantPrisma(user.companyId);
      const existing = await db.complianceCheck.findFirst({
        where: { id: checkId },
        select: { facilityId: true },
      });
      if (!existing) {
        res.status(404).json({ error: { code: 'COMPLIANCE_CHECK_NOT_FOUND', message: 'Compliance check not found' } });
        return;
      }
      if (!(await assertFacilityAccess(user, existing.facilityId))) {
        res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this compliance check' } });
        return;
      }

      const updated = await updateCheckStatus(
        checkId,
        {
          status,
          notes,
          evidence,
          documentUrl,
          evidenceDocumentId,
          nextReviewDate
        },
        user.id,
        user.companyId
      );

      res.json({ success: true, data: updated });
    } catch (error: any) {
      logger.error('Error updating compliance check', { error });
      if (error instanceof ComplianceEvidenceError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
      } else if (error.message === 'Compliance check not found') {
        res.status(404).json({ success: false, error: 'Compliance check not found' });
      } else {
        res.status(500).json({ success: false, error: 'Failed to update compliance check' });
      }
    }
  }
);

// ─── GET /checks/:id ───────────────────────────────────────────────────
// Get single check details
router.get('/checks/:id',
  authenticate,
  param('id').isUUID().withMessage('Invalid check ID'),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      const db = getTenantPrisma(user.companyId);

      const check = await db.complianceCheck.findUnique({
        where: { id: req.params.id },
        include: {
          section: {
            select: {
              sectionNo: true,
              title: true,
              framework: {
                select: {
                  code: true,
                  description: true
                }
              }
            }
          }
        }
      });

      if (!check) {
        res.status(404).json({ success: false, error: 'Compliance check not found' });
        return;
      }

      if (!(await assertFacilityReadAccess(user, check.facilityId))) {
        res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this compliance check' } });
        return;
      }

      res.json({ success: true, data: check });
    } catch (error) {
      logger.error('Error fetching compliance check', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch compliance check' });
    }
  }
);

// ─── GET /facility/:facilityId/overview ──────────────────────────────────
// Get compliance overview for a facility across all frameworks
router.get('/facility/:facilityId/overview',
  authenticate,
  param('facilityId').isUUID().withMessage('Invalid facility ID'),
  async (req: Request, res: Response) => {
    if (!handleValidationErrors(req, res)) return;

    try {
      const user = req.user!;
      const facilityId = req.params.facilityId;

      if (!(await assertFacilityReadAccess(user, facilityId))) {
        res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
        return;
      }

      // Verify facility access
      const db = getTenantPrisma(user.companyId);
      const facility = await db.facility.findUnique({
        where: { id: facilityId },
        select: { id: true, name: true, sector: true }
      });

      if (!facility) {
        res.status(404).json({ success: false, error: 'Facility not found' });
        return;
      }

      // Get all frameworks with stats for this facility
      const frameworks = await listFrameworks(user.companyId, facilityId);

      // Calculate overall compliance
      const totalChecks = frameworks.reduce((sum, fw) => sum + fw.totalChecks, 0);
      const compliantChecks = frameworks.reduce((sum, fw) => sum + fw.compliantChecks, 0);
      const overallPercentage = totalChecks > 0
        ? Math.round((compliantChecks / totalChecks) * 100)
        : 0;

      // Get critical issues (non_compliant with high priority)
      const criticalIssues = await db.complianceCheck.count({
        where: {
          facilityId,
          status: 'non_compliant',
          priority: 'critical'
        }
      });

      res.json({
        success: true,
        data: {
          facility,
          overallCompliance: {
            totalChecks,
            compliantChecks,
            percentage: overallPercentage
          },
          frameworks,
          criticalIssues,
          lastUpdated: new Date().toISOString()
        }
      });
    } catch (error) {
      logger.error('Error fetching facility compliance overview', { error });
      res.status(500).json({ success: false, error: 'Failed to fetch compliance overview' });
    }
  }
);

export default router;
