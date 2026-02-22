import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize } from '../middleware';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

const VALID_SURVEY_TYPES = [
    'ANNUAL', 'INTERMEDIATE', 'SPECIAL', 'TAIL_SHAFT', 'BOILER',
    'SAFETY_EQUIPMENT', 'SAFETY_RADIO', 'SAFETY_CONSTRUCTION',
    'LOAD_LINE', 'IOPP', 'ISPP', 'IAPP', 'CAS', 'CONTINUOUS', 'BOTTOM', 'OTHER'
];
const VALID_CLASS_SOCIETIES = [
    'DNV', 'LLOYDS_REGISTER', 'BUREAU_VERITAS', 'ABS', 'NIPPON_KAIJI',
    'CCS', 'RINA', 'KOREAN_REGISTER', 'INDIAN_REGISTER', 'TURKISH_LLOYD', 'OTHER'
];

function computeSurveyStatus(survey: { dueDate: Date; status: string; completedDate?: Date | null }): string {
    if (survey.status === 'COMPLETED' || survey.status === 'POSTPONED' || survey.status === 'IN_PROGRESS') {
        return survey.status;
    }
    const now = new Date();
    const daysUntilDue = Math.ceil((survey.dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
    if (daysUntilDue < 0) return 'OVERDUE';
    if (daysUntilDue <= 60) return 'DUE_SOON';
    return 'SCHEDULED';
}

// GET / — List surveys
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId, surveyType, status, classSociety, page = 1, limit = 20 } = req.query;

        const where: any = {};
        if (facilityId) where.facilityId = facilityId as string;
        if (surveyType) where.surveyType = surveyType as string;
        if (status) where.status = status as string;
        if (classSociety) where.classSociety = classSociety as string;

        const skip = (Number(page) - 1) * Number(limit);

        const [surveys, total] = await Promise.all([
            db.survey.findMany({
                where,
                include: { facility: { select: { id: true, name: true, identifier: true } } },
                orderBy: { dueDate: 'asc' },
                skip,
                take: Number(limit),
            }),
            db.survey.count({ where }),
        ]);

        const enriched = surveys.map((s: any) => ({
            ...s,
            effectiveStatus: computeSurveyStatus(s),
        }));

        res.json({
            success: true,
            data: enriched,
            pagination: { page: Number(page), limit: Number(limit), total, pages: Math.ceil(total / Number(limit)) },
        });
    } catch (error) {
        logger.error('Error fetching surveys', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch surveys' });
    }
});

// GET /upcoming — Surveys due within N days
router.get('/upcoming', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const daysAhead = Number(req.query.days) || 90;
        const futureDate = new Date();
        futureDate.setDate(futureDate.getDate() + daysAhead);

        const surveys = await db.survey.findMany({
            where: { dueDate: { lte: futureDate }, status: { notIn: ['COMPLETED', 'POSTPONED'] } },
            include: { facility: { select: { id: true, name: true } } },
            orderBy: { dueDate: 'asc' },
        });

        res.json({ success: true, data: surveys });
    } catch (error) {
        logger.error('Error fetching upcoming surveys', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch upcoming surveys' });
    }
});

// GET /summary — Aggregate summary
router.get('/summary', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId } = req.query;

        const where: any = {};
        if (facilityId) where.facilityId = facilityId as string;

        const now = new Date();
        const soon = new Date();
        soon.setDate(soon.getDate() + 60);

        const [total, overdue, dueSoon, scheduled, completed] = await Promise.all([
            db.survey.count({ where }),
            db.survey.count({ where: { ...where, dueDate: { lt: now }, status: { notIn: ['COMPLETED', 'POSTPONED'] } } }),
            db.survey.count({ where: { ...where, dueDate: { gte: now, lte: soon }, status: { notIn: ['COMPLETED', 'POSTPONED'] } } }),
            db.survey.count({ where: { ...where, dueDate: { gt: soon }, status: { notIn: ['COMPLETED', 'POSTPONED'] } } }),
            db.survey.count({ where: { ...where, status: 'COMPLETED' } }),
        ]);

        res.json({ success: true, data: { total, scheduled, dueSoon, overdue, completed } });
    } catch (error) {
        logger.error('Error fetching survey summary', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch survey summary' });
    }
});

// GET /:id — Survey detail
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;

        const survey = await db.survey.findUnique({
            where: { id: req.params.id },
            include: { facility: { select: { id: true, name: true, identifier: true } } },
        });

        if (!survey) {
            res.status(404).json({ success: false, error: 'Survey not found' });
            return;
        }

        res.json({ success: true, data: { ...survey, effectiveStatus: computeSurveyStatus(survey) } });
    } catch (error) {
        logger.error('Error fetching survey', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch survey' });
    }
});

// POST / — Create survey
router.post('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { surveyType, description, classSociety, surveyorName, surveyorEmail, dueDate, windowStart, windowEnd, facilityId, estimatedCost, notes } = req.body;

        if (!surveyType || !classSociety || !dueDate || !facilityId) {
            res.status(400).json({ success: false, error: 'surveyType, classSociety, dueDate, facilityId are required' });
            return;
        }
        if (!VALID_SURVEY_TYPES.includes(surveyType)) {
            res.status(400).json({ success: false, error: 'Invalid surveyType' });
            return;
        }
        if (!VALID_CLASS_SOCIETIES.includes(classSociety)) {
            res.status(400).json({ success: false, error: 'Invalid classSociety' });
            return;
        }

        const facility = await db.facility.findUnique({ where: { id: facilityId } });
        if (!facility) {
            res.status(404).json({ success: false, error: 'Facility not found' });
            return;
        }

        const parsedDueDate = new Date(dueDate);
        const survey = await db.survey.create({
            data: {
                surveyType,
                description: description || null,
                classSociety,
                surveyorName: surveyorName || null,
                surveyorEmail: surveyorEmail || null,
                dueDate: parsedDueDate,
                windowStart: windowStart ? new Date(windowStart) : null,
                windowEnd: windowEnd ? new Date(windowEnd) : null,
                estimatedCost: estimatedCost ? Number(estimatedCost) : null,
                notes: notes || null,
                facilityId,
                companyId: user.companyId,
                status: computeSurveyStatus({ dueDate: parsedDueDate, status: 'SCHEDULED' }),
            },
            include: { facility: { select: { id: true, name: true } } },
        });

        res.status(201).json({ success: true, data: survey });
    } catch (error) {
        logger.error('Error creating survey', { error });
        res.status(500).json({ success: false, error: 'Failed to create survey' });
    }
});

// PUT /:id — Update survey
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;

        const existing = await db.survey.findUnique({ where: { id: req.params.id } });
        if (!existing) {
            res.status(404).json({ success: false, error: 'Survey not found' });
            return;
        }

        const { surveyType, description, classSociety, surveyorName, surveyorEmail, dueDate, windowStart, windowEnd,
            completedDate, findings, conditions, estimatedCost, actualCost, documentUrl, notes, status } = req.body;

        const updateData: any = {};
        if (surveyType !== undefined) {
            if (!VALID_SURVEY_TYPES.includes(surveyType)) {
                res.status(400).json({ success: false, error: 'Invalid surveyType' });
                return;
            }
            updateData.surveyType = surveyType;
        }
        if (classSociety !== undefined) updateData.classSociety = classSociety;
        if (description !== undefined) updateData.description = description;
        if (surveyorName !== undefined) updateData.surveyorName = surveyorName;
        if (surveyorEmail !== undefined) updateData.surveyorEmail = surveyorEmail;
        if (dueDate !== undefined) updateData.dueDate = new Date(dueDate);
        if (windowStart !== undefined) updateData.windowStart = windowStart ? new Date(windowStart) : null;
        if (windowEnd !== undefined) updateData.windowEnd = windowEnd ? new Date(windowEnd) : null;
        if (completedDate !== undefined) {
            updateData.completedDate = completedDate ? new Date(completedDate) : null;
            if (completedDate) updateData.status = 'COMPLETED';
        }
        if (findings !== undefined) updateData.findings = findings;
        if (conditions !== undefined) updateData.conditions = conditions;
        if (estimatedCost !== undefined) updateData.estimatedCost = estimatedCost ? Number(estimatedCost) : null;
        if (actualCost !== undefined) updateData.actualCost = actualCost ? Number(actualCost) : null;
        if (documentUrl !== undefined) updateData.documentUrl = documentUrl;
        if (notes !== undefined) updateData.notes = notes;
        if (status !== undefined && !completedDate) updateData.status = status;

        const survey = await db.survey.update({
            where: { id: req.params.id },
            data: updateData,
            include: { facility: { select: { id: true, name: true } } },
        });

        res.json({ success: true, data: survey });
    } catch (error) {
        logger.error('Error updating survey', { error });
        res.status(500).json({ success: false, error: 'Failed to update survey' });
    }
});

// POST /:id/postpone — Postpone survey
router.post('/:id/postpone', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { newDueDate, reason } = req.body;

        if (!newDueDate) {
            res.status(400).json({ success: false, error: 'New due date is required' });
            return;
        }

        const existing = await db.survey.findUnique({ where: { id: req.params.id } });
        if (!existing) {
            res.status(404).json({ success: false, error: 'Survey not found' });
            return;
        }

        const survey = await db.survey.update({
            where: { id: req.params.id },
            data: {
                dueDate: new Date(newDueDate),
                status: 'POSTPONED',
                notes: reason ? `${existing.notes || ''}\n[Postponed] ${reason}`.trim() : existing.notes,
            },
            include: { facility: { select: { id: true, name: true } } },
        });

        res.json({ success: true, data: survey, message: 'Survey postponed' });
    } catch (error) {
        logger.error('Error postponing survey', { error });
        res.status(500).json({ success: false, error: 'Failed to postpone survey' });
    }
});

// DELETE /:id — Delete survey
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;

        const existing = await db.survey.findUnique({ where: { id: req.params.id } });
        if (!existing) {
            res.status(404).json({ success: false, error: 'Survey not found' });
            return;
        }

        await db.survey.delete({ where: { id: req.params.id } });
        res.json({ success: true, message: 'Survey deleted' });
    } catch (error) {
        logger.error('Error deleting survey', { error });
        res.status(500).json({ success: false, error: 'Failed to delete survey' });
    }
});

export default router;
