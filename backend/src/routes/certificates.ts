import { Router, Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, hasPermission, requireRole } from '../middleware';
import { UserRole } from '@prisma/client';
import { assertFacilityAccess, assertFacilityReadAccess, getAssignedFacilityIds } from '../middleware/facilityAccess';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
import {
    validateCertificateCreate,
    validateCertificateUpdate,
    validateDocumentUrl,
    validateUUID} from '../middleware/validators';
import {
    listCertificates,
    getCertificateById,
    createCertificate,
    updateCertificate,
    renewCertificate,
    deleteCertificate,
    checkExpiryStatus,
    getCertificateStats,
    CertificateNotFoundError,
    BusinessRuleError} from '../services/certificateService';

const router = Router();

const isAdminRole = (role: UserRole): boolean =>
    role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;

// shortcut: keyed by the certificate service's English BusinessRuleError text, so a reworded message
// falls back to BUSINESS_RULE; move the codes onto the service errors when it is next changed.
const CERTIFICATE_RULE_CODES: Record<string, string> = {
    'Expiry date must be after issued date': 'CERTIFICATE_EXPIRY_BEFORE_ISSUE',
    // Thrown only when the facility does not exist in the company.
    'Facility not found or access denied': 'FACILITY_NOT_FOUND',
    'Renewed certificate history is immutable': 'CERTIFICATE_RENEWED_LOCKED',
    'Certificate already has a renewal successor': 'CERTIFICATE_ALREADY_RENEWED',
    'Certificate renewal lineage cannot be deleted': 'CERTIFICATE_RENEWAL_DELETE_FORBIDDEN',
};

// Error handler helper
function handleServiceError(res: Response, error: unknown, fallbackMessage: string) {
    if (error instanceof CertificateNotFoundError) {
        res.status(404).json({ success: false, error: { code: 'CERTIFICATE_NOT_FOUND', message: error.message } });
    } else if (error instanceof BusinessRuleError) {
        res.status(400).json({
            success: false,
            error: { code: CERTIFICATE_RULE_CODES[error.message] ?? 'BUSINESS_RULE', message: error.message },
        });
    } else {
        logger.error(fallbackMessage, { error });
        res.status(500).json({ success: false, error: fallbackMessage });
    }
}

// ============================================
// LIST certificates
// ============================================
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const prisma = getTenantPrisma(user.companyId);

        const {
            classSociety,
            status,
            facilityId,
            search,
            page = '1',
            limit = '20'} = req.query;

        // Non-admin users can only see their assigned facilities
        let effectiveFacilityId: string | string[] | undefined = facilityId as string | undefined;
        if (!isAdminRole(user.role)) {
            const assignedFacilityIds = await getAssignedFacilityIds(user);

            if (assignedFacilityIds.length === 0) {
                return res.json({
                    success: true,
                    data: [],
                    pagination: { page: 1, limit: 20, total: 0, pages: 0 }});
            }

            // If facility filter provided, check it's in user's assignments
            if (effectiveFacilityId && !assignedFacilityIds.includes(effectiveFacilityId)) {
                return res.status(403).json({
                    success: false,
                    error: { code: 'FACILITY_ACCESS_DENIED', message: 'You do not have access to this facility' } });
            }

            // If no facility filter, restrict to every assigned facility.
            if (!effectiveFacilityId) {
                effectiveFacilityId = assignedFacilityIds;
            }
        }

        const result = await listCertificates(prisma, user.companyId, {
            classSociety: classSociety as string,
            status: status as string,
            facilityId: effectiveFacilityId,
            search: search as string,
            page: parsePositiveInteger(page, 1, 1_000_000),
            limit: parsePositiveInteger(limit, 20, 100)});

        res.json({
            success: true,
            data: result.certificates,
            pagination: result.pagination});
    } catch (error) {
        logger.error('Error fetching certificates', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch certificates' });
    }
});

// ============================================
// GET certificate statistics
// ============================================
router.get('/stats/summary', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const prisma = getTenantPrisma(user.companyId);
        const { facilityId } = req.query;

        // M4 fix — facility isolation on stats, mirroring the list endpoint scoping.
        // Non-admin roles (TECHNICIAN/VIEWER/REQUESTER) are restricted to their
        // assigned facilities; supplying an unassigned facilityId is rejected.
        let effectiveFacilityId: string | string[] | undefined = facilityId as string | undefined;
        if (!isAdminRole(user.role)) {
            const assignedFacilityIds = await getAssignedFacilityIds(user);
            if (effectiveFacilityId && !assignedFacilityIds.includes(effectiveFacilityId as string)) {
                return res.status(403).json({ success: false, error: { code: 'FACILITY_ACCESS_DENIED', message: 'You do not have access to this facility' } });
            }
            if (!effectiveFacilityId) {
                effectiveFacilityId = assignedFacilityIds;
            }
        }

        const stats = await getCertificateStats(
            prisma,
            user.companyId,
            effectiveFacilityId
        );

        res.json({ success: true, data: stats });
    } catch (error) {
        logger.error('Error fetching certificate stats', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch certificate statistics' });
    }
});

// ============================================
// TRIGGER expiry status check
// ============================================
router.post('/check-expiry', authenticate, requireRole(UserRole.ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const prisma = getTenantPrisma(user.companyId);

        const updatedCount = await checkExpiryStatus(prisma, user.companyId);

        res.json({
            success: true,
            message: `Checked and updated ${updatedCount} certificate(s)`,
            updatedCount});
    } catch (error) {
        logger.error('Error checking certificate expiry', { error });
        res.status(500).json({ success: false, error: 'Failed to check certificate expiry status' });
    }
});

router.post(
    '/:id/renew',
    authenticate,
    requireRole(UserRole.MANAGER),
    hasPermission('CERTIFICATE_UPDATE'),
    validateUUID('id'),
    body('issuedDate').isISO8601().withMessage('Valid issue date is required'),
    body('expiryDate').isISO8601().withMessage('Valid expiry date is required'),
    validateDocumentUrl(1000),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: { code: 'VALIDATION_ERROR', message: 'Invalid renewal data' },
                });
                return;
            }
            const user = req.user!;
            const prisma = getTenantPrisma(user.companyId);
            const existing = await getCertificateById(prisma, req.params.id, user.companyId);
            if (!(await assertFacilityAccess(user, existing.facilityId))) {
                res.status(403).json({
                    error: { code: 'CERTIFICATE_FORBIDDEN', message: 'No access to this certificate' },
                });
                return;
            }
            const certificate = await renewCertificate(
                prisma,
                req.params.id,
                user.companyId,
                {
                    ...req.body,
                    issuedDate: new Date(req.body.issuedDate),
                    expiryDate: new Date(req.body.expiryDate),
                    lastEndorsement: req.body.lastEndorsement
                        ? new Date(req.body.lastEndorsement)
                        : undefined,
                    nextEndorsement: req.body.nextEndorsement
                        ? new Date(req.body.nextEndorsement)
                        : undefined,
                },
            );
            res.status(201).json({ success: true, data: certificate });
        } catch (error) {
            if (error instanceof CertificateNotFoundError) {
                res.status(404).json({ error: { code: 'CERTIFICATE_NOT_FOUND', message: 'Certificate not found' } });
                return;
            }
            if (error instanceof BusinessRuleError) {
                res.status(409).json({ error: { code: 'CERTIFICATE_RENEWAL_CONFLICT', message: error.message } });
                return;
            }
            logger.error('Failed to renew certificate', { error, certificateId: req.params.id });
            res.status(500).json({ error: { code: 'CERTIFICATE_RENEWAL_FAILED', message: 'Failed to renew certificate' } });
        }
    },
);

// ============================================
// GET single certificate
// ============================================
router.get('/:id', authenticate, validateUUID('id'), async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
            return;
        }

        const user = req.user!;
        const prisma = getTenantPrisma(user.companyId);

        const certificate = await getCertificateById(prisma, req.params.id, user.companyId);

        // Check facility access for non-admin users
        if (!isAdminRole(user.role)) {
            if (!(await assertFacilityReadAccess(user, certificate.facilityId))) {
                res.status(403).json({ success: false, error: { code: 'CERTIFICATE_FORBIDDEN', message: 'You do not have access to this certificate' } });
                return;
            }
        }

        res.json({ success: true, data: certificate });
    } catch (error) {
        handleServiceError(res, error, 'Failed to fetch certificate');
    }
});

// ============================================
// CREATE certificate
// ============================================
router.post('/',
    authenticate,
    requireRole(UserRole.TECHNICIAN),
    hasPermission('CERTIFICATE_CREATE'),
    validateCertificateCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const prisma = getTenantPrisma(user.companyId);

            if (!(await assertFacilityAccess(user, req.body.facilityId))) {
                res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to this facility' } });
                return;
            }

            const certificate = await createCertificate(prisma, user.companyId, {
                ...req.body,
                issuedDate: new Date(req.body.issuedDate),
                expiryDate: new Date(req.body.expiryDate),
                lastEndorsement: req.body.lastEndorsement ? new Date(req.body.lastEndorsement) : undefined,
                nextEndorsement: req.body.nextEndorsement ? new Date(req.body.nextEndorsement) : undefined});

            res.status(201).json({ success: true, data: certificate });
        } catch (error) {
            handleServiceError(res, error, 'Failed to create certificate');
        }
    }
);

// ============================================
// UPDATE certificate
// ============================================
router.put('/:id',
    authenticate,
    requireRole(UserRole.TECHNICIAN),
    hasPermission('CERTIFICATE_UPDATE'),
    validateCertificateUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const prisma = getTenantPrisma(user.companyId);
            const existing = await getCertificateById(prisma, req.params.id, user.companyId);
            if (!(await assertFacilityAccess(user, existing.facilityId))) {
                res.status(403).json({ error: { code: 'CERTIFICATE_FORBIDDEN', message: 'No access to this certificate' } });
                return;
            }
            if (req.body.facilityId && !(await assertFacilityAccess(user, req.body.facilityId))) {
                res.status(403).json({ error: { code: 'FACILITY_FORBIDDEN', message: 'No access to the target facility' } });
                return;
            }

            const updateData: any = { ...req.body };

            // Convert date strings to Date objects if provided
            if (updateData.issuedDate) {
                updateData.issuedDate = new Date(updateData.issuedDate);
            }
            if (updateData.expiryDate) {
                updateData.expiryDate = new Date(updateData.expiryDate);
            }
            if (updateData.lastEndorsement !== undefined) {
                updateData.lastEndorsement = updateData.lastEndorsement ? new Date(updateData.lastEndorsement) : null;
            }
            if (updateData.nextEndorsement !== undefined) {
                updateData.nextEndorsement = updateData.nextEndorsement ? new Date(updateData.nextEndorsement) : null;
            }

            const certificate = await updateCertificate(prisma, req.params.id, user.companyId, updateData);

            res.json({ success: true, data: certificate });
        } catch (error) {
            handleServiceError(res, error, 'Failed to update certificate');
        }
    }
);

// ============================================
// DELETE certificate
// ============================================
router.delete('/:id',
    authenticate,
    requireRole(UserRole.TECHNICIAN),
    hasPermission('CERTIFICATE_DELETE'),
    validateUUID('id'),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const prisma = getTenantPrisma(user.companyId);
            const existing = await getCertificateById(prisma, req.params.id, user.companyId);
            if (!(await assertFacilityAccess(user, existing.facilityId))) {
                res.status(403).json({ error: { code: 'CERTIFICATE_FORBIDDEN', message: 'No access to this certificate' } });
                return;
            }

            await deleteCertificate(prisma, req.params.id, user.companyId);

            res.json({ success: true, message: 'Certificate deleted successfully' });
        } catch (error) {
            handleServiceError(res, error, 'Failed to delete certificate');
        }
    }
);

export default router;
