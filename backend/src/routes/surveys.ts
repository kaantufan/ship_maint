import { Router, Request, Response } from 'express';
import { validationResult, body, param, query } from 'express-validator';
import {authenticate, requireRole} from '../middleware';
import { SurveyFindingSeverity, SurveyStatus, SurveyType, ClassSociety, UserRole } from '@prisma/client';
import { isAdminRole } from '../config/rbac';
import { assertFacilityAccess, assertFacilityReadAccess, getAssignedFacilityIds } from '../middleware/facilityAccess';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    listSurveys,
    getSurveyById,
    createSurvey,
    updateSurvey,
    deleteSurvey,
    updateSurveyStatus,
    getSurveyStats,
    getUpcomingSurveys,
    closeSurveyFinding,
    createSurveyFinding,
    SurveyFindingRuleError,
    CreateSurveyInput,
    UpdateSurveyInput,
    DATE_DERIVED_SURVEY_STATUSES,
    deriveSurveyStatus} from '../services/surveyService';
import logger from '../config/logger';

const router = Router();

// Writes: active facilities only, for everyone (same rule as the other facility-gated modules)
async function hasFacilityAccess(user: { id: string; role: UserRole; companyId: string }, facilityId: string): Promise<boolean> {
    return assertFacilityAccess(user, facilityId);
}

// Reads keep audit history: admins may also read inactive facilities
async function hasFacilityReadAccess(user: { id: string; role: UserRole; companyId: string }, facilityId: string): Promise<boolean> {
    return assertFacilityReadAccess(user, facilityId);
}

// Validation helpers
const validateSurveyCreate = [
    body('surveyType').notEmpty().isIn(Object.values(SurveyType)).withMessage('Invalid survey type'),
    body('classSociety').notEmpty().isIn(Object.values(ClassSociety)).withMessage('Invalid class society'),
    body('dueDate').notEmpty().isISO8601().withMessage('Valid due date is required'),
    body('facilityId').notEmpty().isUUID().withMessage('Valid facility ID is required'),
    body('surveyorEmail').optional().isEmail().withMessage('Valid email required'),
    body('estimatedCost').optional().isFloat({ min: 0 }).withMessage('Cost must be positive'),
];

const validateSurveyUpdate = [
    param('id').isUUID().withMessage('Valid survey ID is required'),
    body('surveyType').optional().isIn(Object.values(SurveyType)).withMessage('Invalid survey type'),
    body('classSociety').optional().isIn(Object.values(ClassSociety)).withMessage('Invalid class society'),
    body('dueDate').optional().isISO8601().withMessage('Valid due date required'),
    body('completedDate').optional().isISO8601().withMessage('Valid completed date required'),
    body('surveyorEmail').optional().isEmail().withMessage('Valid email required'),
    body('estimatedCost').optional().isFloat({ min: 0 }).withMessage('Cost must be positive'),
    body('actualCost').optional().isFloat({ min: 0 }).withMessage('Cost must be positive'),
];

// Body is { status } for a person-set status, or { followDueDate: true } to hand the status back to the due date.
const validateStatusUpdate = [
    param('id').isUUID().withMessage('Valid survey ID is required'),
    body('status').optional().isIn(Object.values(SurveyStatus)).withMessage('Invalid status'),
    body('followDueDate').optional().isBoolean({ strict: true }).withMessage('followDueDate must be true'),
];

// ============================================
// GET /api/surveys - List surveys
// ============================================
router.get('/',
    authenticate,
    [
        query('facilityId').optional().isUUID(),
        query('status').optional().isIn(Object.values(SurveyStatus)),
        query('surveyType').optional().isIn(Object.values(SurveyType)),
        query('classSociety').optional().isIn(Object.values(ClassSociety)),
        query('search').optional().isString().trim(),
    ],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'Invalid query parameters',
                        details: errors.array()}
                });
                return;
            }

            const user = req.user!;
            const { facilityId, status, surveyType, classSociety, search, dueDateFrom, dueDateTo } = req.query;
            let effectiveFacilityId: string | string[] | undefined = facilityId as string | undefined;

            // Check facility access for non-admin users
            if (facilityId && !(await hasFacilityReadAccess(user, facilityId as string))) {
                res.status(403).json({
                    error: { code: 'FORBIDDEN', message: 'No access to this facility' }
                });
                return;
            }
            if (!isAdminRole(user.role) && !effectiveFacilityId) {
                effectiveFacilityId = await getAssignedFacilityIds(user);
            }

            const filters = {
                facilityId: effectiveFacilityId,
                status: status as SurveyStatus | undefined,
                surveyType: surveyType as SurveyType | undefined,
                classSociety: classSociety as ClassSociety | undefined,
                search: search as string | undefined,
                dueDateFrom: dueDateFrom ? new Date(dueDateFrom as string) : undefined,
                dueDateTo: dueDateTo ? new Date(dueDateTo as string) : undefined};

            const result = await listSurveys(user.companyId, filters);

            res.json({
                success: true,
                data: result.surveys,
                meta: { total: result.total }});
        } catch (error: any) {
            logger.error('Error listing surveys', { error, user: req.user?.id });
            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch surveys' }
            });
        }
    }
);

// ============================================
// GET /api/surveys/stats - Survey statistics
// ============================================
router.get('/stats',
    authenticate,
    [query('facilityId').optional().isUUID()],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: { code: 'VALIDATION_ERROR', message: 'Invalid parameters' }
                });
                return;
            }

            const user = req.user!;
            const { facilityId } = req.query;
            let effectiveFacilityId: string | string[] | undefined = facilityId as string | undefined;

            // run-2 #18 — facility isolation: a non-admin may only request stats for a
            // facility they are assigned to.
            if (facilityId && !(await assertFacilityReadAccess(user, facilityId as string))) {
                res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
                return;
            }
            if (!isAdminRole(user.role) && !effectiveFacilityId) {
                effectiveFacilityId = await getAssignedFacilityIds(user);
            }

            const stats = await getSurveyStats(user.companyId, effectiveFacilityId);

            res.json({ success: true, data: stats });
        } catch (error: any) {
            logger.error('Error fetching survey stats', { error });
            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch statistics' }
            });
        }
    }
);

// ============================================
// GET /api/surveys/upcoming - Upcoming surveys
// ============================================
router.get('/upcoming',
    authenticate,
    [
        query('facilityId').optional().isUUID(),
        query('days').optional().isInt({ min: 1, max: 365 }),
    ],
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const { facilityId, days } = req.query;
            let effectiveFacilityId: string | string[] | undefined = facilityId as string | undefined;

            // run-2 #18 — facility isolation on upcoming surveys
            if (facilityId && !(await assertFacilityReadAccess(user, facilityId as string))) {
                res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
                return;
            }
            if (!isAdminRole(user.role) && !effectiveFacilityId) {
                effectiveFacilityId = await getAssignedFacilityIds(user);
            }

            const surveys = await getUpcomingSurveys(
                user.companyId,
                effectiveFacilityId,
                days ? parseInt(days as string, 10) : 90
            );

            res.json({ success: true, data: surveys });
        } catch (error: any) {
            logger.error('Error fetching upcoming surveys', { error });
            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch upcoming surveys' }
            });
        }
    }
);

// ============================================
// GET /api/surveys/:id - Get single survey
// ============================================
router.get('/:id',
    authenticate,
    [param('id').isUUID()],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: { code: 'VALIDATION_ERROR', message: 'Invalid survey ID' }
                });
                return;
            }

            const user = req.user!;
            const survey = await getSurveyById(req.params.id, user.companyId);

            if (!survey) {
                res.status(404).json({
                    error: { code: 'NOT_FOUND', message: 'Survey not found' }
                });
                return;
            }

            // Check facility access for non-admin users
            if (!await hasFacilityReadAccess(user, survey.facilityId)) {
                res.status(403).json({
                    error: { code: 'FORBIDDEN', message: 'No access to this survey' }
                });
                return;
            }

            // Parse findings from JSON if stored as string
            let findings = survey.findings;
            if (typeof findings === 'string') {
                try {
                    findings = JSON.parse(findings);
                } catch {
                    findings = null;
                }
            }

            res.json({
                success: true,
                data: { ...survey, findings }});
        } catch (error: any) {
            logger.error('Error fetching survey', { error, surveyId: req.params.id });
            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch survey' }
            });
        }
    }
);

// ============================================
// POST /api/surveys - Create survey
// ============================================
router.post('/',
    authenticate,
    requireRole('MANAGER'),
    validateSurveyCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'Validation failed',
                        details: errors.array()}
                });
                return;
            }

            const user = req.user!;
            const data: CreateSurveyInput = {
                ...req.body,
                dueDate: new Date(req.body.dueDate),
                windowStart: req.body.windowStart ? new Date(req.body.windowStart) : undefined,
                windowEnd: req.body.windowEnd ? new Date(req.body.windowEnd) : undefined};

            // Check facility access
            if (!await hasFacilityAccess(user, data.facilityId)) {
                res.status(403).json({
                    error: { code: 'FORBIDDEN', message: 'No access to this facility' }
                });
                return;
            }

            const survey = await createSurvey(user.companyId, data);

            res.status(201).json({
                success: true,
                data: survey});
        } catch (error: any) {
            logger.error('Error creating survey', { error, user: req.user?.id });

            if (error.message === 'Facility not found') {
                res.status(400).json({
                    error: { code: 'INVALID_FACILITY', message: error.message }
                });
                return;
            }

            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to create survey' }
            });
        }
    }
);

// ============================================
// PUT /api/surveys/:id - Update survey
// ============================================
router.put('/:id',
    authenticate,
    requireRole('MANAGER'),
    validateSurveyUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'Validation failed',
                        details: errors.array()}
                });
                return;
            }

            const user = req.user!;

            // Check existing survey exists and user has access
            const existing = await getSurveyById(req.params.id, user.companyId);
            if (!existing) {
                res.status(404).json({
                    error: { code: 'NOT_FOUND', message: 'Survey not found' }
                });
                return;
            }

            if (!await hasFacilityAccess(user, existing.facilityId)) {
                res.status(403).json({
                    error: { code: 'FORBIDDEN', message: 'No access to this survey' }
                });
                return;
            }

            const data: UpdateSurveyInput = {
                ...req.body};

            if (req.body.dueDate) {
                data.dueDate = new Date(req.body.dueDate);
            }
            if (req.body.windowStart) {
                data.windowStart = new Date(req.body.windowStart);
            }
            if (req.body.windowEnd) {
                data.windowEnd = new Date(req.body.windowEnd);
            }
            if (req.body.completedDate) {
                data.completedDate = new Date(req.body.completedDate);
            }

            const survey = await updateSurvey(req.params.id, user.companyId, data);

            res.json({
                success: true,
                data: survey});
        } catch (error: any) {
            logger.error('Error updating survey', { error, surveyId: req.params.id });
            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to update survey' }
            });
        }
    }
);

router.post(
    '/:id/findings',
    authenticate,
    requireRole(UserRole.MANAGER),
    [
        param('id').isUUID(),
        body('description').isString().trim().isLength({ min: 1, max: 4000 }),
        body('severity').isIn(Object.values(SurveyFindingSeverity)),
        body('dueDate').isISO8601(),
        body('ownerId').isUUID(),
        body('correctiveWorkOrderId').isUUID(),
    ],
    async (req: Request, res: Response) => {
        if (!validationResult(req).isEmpty()) {
            res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid survey finding' } });
            return;
        }
        try {
            const user = req.user!;
            const survey = await getSurveyById(req.params.id, user.companyId);
            if (!survey) {
                res.status(404).json({ error: { code: 'SURVEY_NOT_FOUND', message: 'Survey not found' } });
                return;
            }
            if (!(await assertFacilityAccess(user, survey.facilityId))) {
                res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this survey' } });
                return;
            }
            const finding = await createSurveyFinding(
                getTenantPrisma(user.companyId),
                user.companyId,
                survey.id,
                {
                    description: req.body.description,
                    severity: req.body.severity,
                    dueDate: new Date(req.body.dueDate),
                    ownerId: req.body.ownerId,
                    correctiveWorkOrderId: req.body.correctiveWorkOrderId,
                },
            );
            res.status(201).json({ success: true, data: finding });
        } catch (error) {
            if (error instanceof SurveyFindingRuleError) {
                res.status(error.status).json({ error: { code: error.code, message: error.message } });
                return;
            }
            logger.error('Failed to create survey finding', { error, surveyId: req.params.id });
            res.status(500).json({ error: { code: 'SURVEY_FINDING_CREATE_FAILED', message: 'Failed to create survey finding' } });
        }
    },
);

router.post(
    '/:surveyId/findings/:findingId/close',
    authenticate,
    requireRole(UserRole.MANAGER),
    [
        param('surveyId').isUUID(),
        param('findingId').isUUID(),
        body('closureEvidenceDocumentId').isUUID(),
    ],
    async (req: Request, res: Response) => {
        if (!validationResult(req).isEmpty()) {
            res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid finding closure' } });
            return;
        }
        try {
            const user = req.user!;
            const survey = await getSurveyById(req.params.surveyId, user.companyId);
            if (!survey) {
                res.status(404).json({ error: { code: 'SURVEY_NOT_FOUND', message: 'Survey not found' } });
                return;
            }
            if (!(await assertFacilityAccess(user, survey.facilityId))) {
                res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this survey' } });
                return;
            }
            const finding = await closeSurveyFinding(
                getTenantPrisma(user.companyId),
                user.companyId,
                req.params.findingId,
                {
                    actorId: user.id,
                    closureEvidenceDocumentId: req.body.closureEvidenceDocumentId,
                    surveyId: survey.id,
                },
            );
            res.json({ success: true, data: finding });
        } catch (error) {
            if (error instanceof SurveyFindingRuleError) {
                res.status(error.status).json({ error: { code: error.code, message: error.message } });
                return;
            }
            logger.error('Failed to close survey finding', { error, findingId: req.params.findingId });
            res.status(500).json({ error: { code: 'SURVEY_FINDING_CLOSE_FAILED', message: 'Failed to close survey finding' } });
        }
    },
);

// ============================================
// PATCH /api/surveys/:id/status - Update status
// ============================================
router.patch('/:id/status',
    authenticate,
    requireRole('TECHNICIAN'),
    validateStatusUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'Validation failed',
                        details: errors.array()}
                });
                return;
            }

            const { status, followDueDate } = req.body;
            if ((followDueDate === true) === (status !== undefined)) {
                res.status(400).json({
                    error: { code: 'VALIDATION_ERROR', message: 'Send either a status or followDueDate: true' }
                });
                return;
            }
            if (DATE_DERIVED_SURVEY_STATUSES.includes(status)) {
                res.status(400).json({
                    error: {
                        code: 'SURVEY_STATUS_FOLLOWS_DUE_DATE',
                        message: 'Scheduled, due soon and overdue follow the due date; send followDueDate: true instead',
                    }
                });
                return;
            }

            const user = req.user!;

            // Check existing survey exists and user has access
            const existing = await getSurveyById(req.params.id, user.companyId);
            if (!existing) {
                res.status(404).json({
                    error: { code: 'NOT_FOUND', message: 'Survey not found' }
                });
                return;
            }

            if (!await hasFacilityAccess(user, existing.facilityId)) {
                res.status(403).json({
                    error: { code: 'FORBIDDEN', message: 'No access to this survey' }
                });
                return;
            }

            if (followDueDate === true && existing.status === SurveyStatus.COMPLETED) {
                res.status(409).json({
                    error: { code: 'SURVEY_COMPLETED', message: 'A completed survey is not reopened' }
                });
                return;
            }

            const survey = await updateSurveyStatus(
                req.params.id,
                user.companyId,
                followDueDate === true
                    ? deriveSurveyStatus(SurveyStatus.SCHEDULED, existing.dueDate)
                    : status as SurveyStatus,
            );

            res.json({
                success: true,
                data: survey});
        } catch (error: any) {
            logger.error('Error updating survey status', { error, surveyId: req.params.id });
            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to update status' }
            });
        }
    }
);

// ============================================
// DELETE /api/surveys/:id - Delete survey
// ============================================
router.delete('/:id',
    authenticate,
    requireRole('MANAGER'),
    [param('id').isUUID()],
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: { code: 'VALIDATION_ERROR', message: 'Invalid survey ID' }
                });
                return;
            }

            const user = req.user!;

            // Check existing survey exists and user has access
            const existing = await getSurveyById(req.params.id, user.companyId);
            if (!existing) {
                res.status(404).json({
                    error: { code: 'NOT_FOUND', message: 'Survey not found' }
                });
                return;
            }

            if (!await hasFacilityAccess(user, existing.facilityId)) {
                res.status(403).json({
                    error: { code: 'FORBIDDEN', message: 'No access to this survey' }
                });
                return;
            }

            await deleteSurvey(req.params.id, user.companyId);

            res.json({
                success: true,
                message: 'Survey deleted successfully'});
        } catch (error: any) {
            logger.error('Error deleting survey', { error, surveyId: req.params.id });
            res.status(500).json({
                error: { code: 'INTERNAL_ERROR', message: 'Failed to delete survey' }
            });
        }
    }
);

export default router;
