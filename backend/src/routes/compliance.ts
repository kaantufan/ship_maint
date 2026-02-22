import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize } from '../middleware';
import { UserRole } from '@prisma/client';
import { seedISMFramework } from '../services/complianceSeedService';
import logger from '../config/logger';

const router = Router();

// ==============================
// Frameworks
// ==============================

// GET /frameworks — List all frameworks for the company
router.get('/frameworks', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;

        const frameworks = await db.complianceFramework.findMany({
            include: {
                _count: { select: { sections: true } },
            },
            orderBy: { createdAt: 'desc' },
        });

        res.json(frameworks);
    } catch (error) {
        logger.error('Failed to list compliance frameworks', { error });
        res.status(500).json({ error: 'Failed to load frameworks' });
    }
});

// POST /frameworks/seed-ism — Seed ISM framework for a facility
router.post('/frameworks/seed-ism', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { facilityId } = req.body;

        if (!facilityId) {
            return res.status(400).json({ error: 'facilityId is required' });
        }

        // Verify facility belongs to company
        const db = getTenantPrisma(user.companyId) as any;
        const facility = await db.facility.findUnique({ where: { id: facilityId } });
        if (!facility) {
            return res.status(404).json({ error: 'Facility not found' });
        }

        const result = await seedISMFramework(user.companyId, facilityId);
        res.json({
            message: 'ISM Code framework created successfully',
            ...result,
        });
    } catch (error) {
        logger.error('Failed to seed ISM framework', { error });
        res.status(500).json({ error: 'Failed to create ISM framework' });
    }
});

// GET /frameworks/:id — Get framework with sections and checks
router.get('/frameworks/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId } = req.query;

        const framework = await db.complianceFramework.findUnique({
            where: { id: req.params.id },
            include: {
                sections: {
                    orderBy: { sortOrder: 'asc' },
                    include: {
                        children: { orderBy: { sortOrder: 'asc' } },
                        checks: facilityId ? {
                            where: { facilityId: facilityId as string },
                            orderBy: { createdAt: 'asc' },
                        } : {
                            orderBy: { createdAt: 'asc' },
                        },
                    },
                },
            },
        });

        if (!framework) {
            return res.status(404).json({ error: 'Framework not found' });
        }

        res.json(framework);
    } catch (error) {
        logger.error('Failed to get compliance framework', { error });
        res.status(500).json({ error: 'Failed to load framework' });
    }
});

// ==============================
// Checks
// ==============================

// GET /checks — List checks (filter by facility, section, status)
router.get('/checks', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId, sectionId, status, priority, frameworkId, page = 1, limit = 50 } = req.query;

        const where: any = {};
        if (facilityId) where.facilityId = facilityId as string;
        if (sectionId) where.sectionId = sectionId as string;
        if (status) where.status = status as string;
        if (priority) where.priority = priority as string;
        if (frameworkId) {
            where.section = { frameworkId: frameworkId as string };
        }

        const skip = (Number(page) - 1) * Number(limit);

        const [checks, total] = await Promise.all([
            db.complianceCheck.findMany({
                where,
                include: {
                    section: {
                        select: { id: true, sectionNo: true, title: true, frameworkId: true },
                    },
                    facility: {
                        select: { id: true, name: true, identifier: true },
                    },
                },
                orderBy: [{ section: { sortOrder: 'asc' } }, { createdAt: 'asc' }],
                skip,
                take: Number(limit),
            }),
            db.complianceCheck.count({ where }),
        ]);

        res.json({
            data: checks,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                totalPages: Math.ceil(total / Number(limit)),
            },
        });
    } catch (error) {
        logger.error('Failed to list compliance checks', { error });
        res.status(500).json({ error: 'Failed to load checks' });
    }
});

// PUT /checks/:id — Update a single check
router.put('/checks/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { status, evidence, notes, documentUrl, nextReviewDate } = req.body;

        const existing = await db.complianceCheck.findUnique({ where: { id: req.params.id } });
        if (!existing) {
            return res.status(404).json({ error: 'Check not found' });
        }

        const updateData: any = {};
        if (status !== undefined) {
            const validStatuses = ['compliant', 'non_compliant', 'partially_compliant', 'not_assessed', 'not_applicable'];
            if (!validStatuses.includes(status)) {
                return res.status(400).json({ error: `Invalid status. Valid statuses: ${validStatuses.join(', ')}` });
            }
            updateData.status = status;
            updateData.assessedDate = new Date();
            updateData.assessedBy = user.id;
        }
        if (evidence !== undefined) updateData.evidence = evidence;
        if (notes !== undefined) updateData.notes = notes;
        if (documentUrl !== undefined) updateData.documentUrl = documentUrl;
        if (nextReviewDate !== undefined) updateData.nextReviewDate = new Date(nextReviewDate);

        const updated = await db.complianceCheck.update({
            where: { id: req.params.id },
            data: updateData,
            include: {
                section: { select: { id: true, sectionNo: true, title: true } },
            },
        });

        res.json(updated);
    } catch (error) {
        logger.error('Failed to update compliance check', { error });
        res.status(500).json({ error: 'Failed to update check' });
    }
});

// POST /checks/bulk-assess — Bulk update check statuses
router.post('/checks/bulk-assess', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { checkIds, status, notes } = req.body;

        if (!checkIds || !Array.isArray(checkIds) || checkIds.length === 0) {
            return res.status(400).json({ error: 'checkIds is required and must contain at least one item' });
        }

        const validStatuses = ['compliant', 'non_compliant', 'partially_compliant', 'not_assessed', 'not_applicable'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: `Invalid status. Valid statuses: ${validStatuses.join(', ')}` });
        }

        const updated = await db.complianceCheck.updateMany({
            where: { id: { in: checkIds } },
            data: {
                status,
                assessedDate: new Date(),
                assessedBy: user.id,
                ...(notes ? { notes } : {}),
            },
        });

        res.json({ message: `${updated.count} checks updated`, count: updated.count });
    } catch (error) {
        logger.error('Failed to bulk assess compliance checks', { error });
        res.status(500).json({ error: 'Failed during bulk assessment' });
    }
});

// ==============================
// Score & Gap Analysis
// ==============================

// GET /score/:facilityId — Compliance score for a facility
router.get('/score/:facilityId', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId } = req.params;
        const { frameworkId } = req.query;

        const where: any = { facilityId };
        if (frameworkId) {
            where.section = { frameworkId: frameworkId as string };
        }

        const checks = await db.complianceCheck.findMany({
            where,
            select: { status: true, priority: true },
        });

        const total = checks.length;
        const notApplicable = checks.filter((c: any) => c.status === 'not_applicable').length;
        const compliant = checks.filter((c: any) => c.status === 'compliant').length;
        const nonCompliant = checks.filter((c: any) => c.status === 'non_compliant').length;
        const partiallyCompliant = checks.filter((c: any) => c.status === 'partially_compliant').length;
        const notAssessed = checks.filter((c: any) => c.status === 'not_assessed').length;

        const applicable = total - notApplicable;
        const score = applicable > 0 ? Math.round((compliant / applicable) * 100) : 0;

        // Weighted score: partially_compliant counts as 0.5
        const weightedScore = applicable > 0
            ? Math.round(((compliant + partiallyCompliant * 0.5) / applicable) * 100)
            : 0;

        // Critical items
        const criticalNonCompliant = checks.filter(
            (c: any) => c.status === 'non_compliant' && c.priority === 'critical'
        ).length;

        res.json({
            score,
            weightedScore,
            total,
            compliant,
            nonCompliant,
            partiallyCompliant,
            notAssessed,
            notApplicable,
            applicable,
            criticalNonCompliant,
        });
    } catch (error) {
        logger.error('Failed to compute compliance score', { error });
        res.status(500).json({ error: 'Failed to calculate compliance score' });
    }
});

// GET /gaps/:facilityId — Non-compliant and not-assessed items (gap analysis)
router.get('/gaps/:facilityId', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId } = req.params;
        const { frameworkId } = req.query;

        const where: any = {
            facilityId,
            status: { in: ['non_compliant', 'partially_compliant', 'not_assessed'] },
        };
        if (frameworkId) {
            where.section = { frameworkId: frameworkId as string };
        }

        const gaps = await db.complianceCheck.findMany({
            where,
            include: {
                section: {
                    select: { id: true, sectionNo: true, title: true },
                },
            },
            orderBy: [
                { priority: 'asc' }, // critical first (alphabetical: c < h < m)
                { section: { sortOrder: 'asc' } },
            ],
        });

        // Priority sort: critical → high → medium → low
        const priorityOrder: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
        gaps.sort((a: any, b: any) => (priorityOrder[a.priority] ?? 9) - (priorityOrder[b.priority] ?? 9));

        res.json(gaps);
    } catch (error) {
        logger.error('Failed to get compliance gaps', { error });
        res.status(500).json({ error: 'Failed to load non-compliant items' });
    }
});

// ==============================
// PSC Readiness
// ==============================

// GET /psc-readiness/:facilityId — Weighted PSC readiness score
router.get('/psc-readiness/:facilityId', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId } = req.params;

        // 1. Certificate score (30%)
        let certScore = 100;
        try {
            const certs = await db.certificate.findMany({
                where: { facilityId },
                select: { expiryDate: true, status: true },
            });
            if (certs.length > 0) {
                const now = new Date();
                const validCerts = certs.filter((c: any) => {
                    if (c.status === 'SUSPENDED') return false;
                    return c.expiryDate > now;
                });
                certScore = Math.round((validCerts.length / certs.length) * 100);
            }
        } catch {
            // Certificate model might not be seeded yet
            certScore = 0;
        }

        // 2. Survey score (25%)
        let surveyScore = 100;
        try {
            const surveys = await db.survey.findMany({
                where: { facilityId },
                select: { dueDate: true, status: true },
            });
            if (surveys.length > 0) {
                const now = new Date();
                const upToDate = surveys.filter((s: any) => {
                    if (s.status === 'COMPLETED') return true;
                    return s.dueDate > now;
                });
                surveyScore = Math.round((upToDate.length / surveys.length) * 100);
            }
        } catch {
            surveyScore = 0;
        }

        // 3. Compliance score (25%)
        let complianceScore = 0;
        try {
            const checks = await db.complianceCheck.findMany({
                where: { facilityId },
                select: { status: true },
            });
            if (checks.length > 0) {
                const applicable = checks.filter((c: any) => c.status !== 'not_applicable').length;
                const compliant = checks.filter((c: any) => c.status === 'compliant').length;
                complianceScore = applicable > 0 ? Math.round((compliant / applicable) * 100) : 0;
            }
        } catch {
            complianceScore = 0;
        }

        // 4. Maintenance score (20%)
        let maintenanceScore = 100;
        try {
            const maintenance = await db.maintenanceRecord.findMany({
                where: { part: { system: { facilityId } } },
                select: { status: true },
            });
            if (maintenance.length > 0) {
                const approved = maintenance.filter((m: any) => m.status === 'APPROVED').length;
                maintenanceScore = Math.round((approved / maintenance.length) * 100);
            }
        } catch {
            maintenanceScore = 0;
        }

        // Weighted total
        const totalScore = Math.round(
            certScore * 0.30 +
            surveyScore * 0.25 +
            complianceScore * 0.25 +
            maintenanceScore * 0.20
        );

        const getRiskLevel = (score: number) => {
            if (score >= 80) return 'low';
            if (score >= 60) return 'medium';
            if (score >= 40) return 'high';
            return 'critical';
        };

        res.json({
            totalScore,
            riskLevel: getRiskLevel(totalScore),
            breakdown: {
                certificates: { score: certScore, weight: 0.30 },
                surveys: { score: surveyScore, weight: 0.25 },
                compliance: { score: complianceScore, weight: 0.25 },
                maintenance: { score: maintenanceScore, weight: 0.20 },
            },
        });
    } catch (error) {
        logger.error('Failed to compute PSC readiness', { error });
        res.status(500).json({ error: 'Failed to calculate PSC readiness score' });
    }
});

export default router;
