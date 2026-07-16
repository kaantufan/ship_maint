import { Router, Request, Response } from 'express';
import { query, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { requireAdminPermission } from '../middleware/adminAuthorization';
import { listAdminActivity } from '../services/adminActivityService';

const router = Router();

router.get('/', requireAdminPermission('activity.read'),
    query('companyId').optional().isUUID(),
    query('userId').optional().isUUID(),
    query('facilityId').optional().isUUID(),
    query('eventCode').optional().isString().isLength({ min: 1, max: 80 }),
    query('category').optional().isString().isLength({ min: 1, max: 80 }),
    query('startDate').optional().isISO8601(),
    query('endDate').optional().isISO8601(),
    // The cursor is base64url encoded, so the standard base64 validator would
    // incorrectly reject '-' and '_' characters. The service performs the
    // structural validation after decoding it.
    query('cursor').optional().isString().isLength({ max: 512 }),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt(),
    async (req: Request, res: Response) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) { res.status(400).json({ error: { code: 'INVALID_ACTIVITY_FILTERS', message: 'Activity filters are invalid.' } }); return; }
        try {
            const companyId = req.query.companyId as string | undefined;
            const userId = req.query.userId as string | undefined;
            const facilityId = req.query.facilityId as string | undefined;
            if (companyId && userId) {
                const user = await prisma.user.findUnique({ where: { id: userId }, select: { companyId: true } });
                if (!user || user.companyId !== companyId) { res.status(400).json({ error: { code: 'ACTIVITY_SCOPE_MISMATCH', message: 'The selected user does not belong to the selected company.' } }); return; }
            }
            if (companyId && !(await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } }))) { res.status(400).json({ error: { code: 'COMPANY_NOT_FOUND', message: 'Company not found.' } }); return; }
            if (facilityId) {
                const facility = await prisma.facility.findUnique({ where: { id: facilityId }, select: { companyId: true } });
                if (!facility || (companyId && facility.companyId !== companyId)) { res.status(400).json({ error: { code: 'ACTIVITY_SCOPE_MISMATCH', message: 'The selected facility is outside the selected company.' } }); return; }
            }
            const page = await listAdminActivity({ companyId, userId, facilityId, eventCode: req.query.eventCode as string, category: req.query.category as string, startDate: req.query.startDate ? new Date(String(req.query.startDate)) : undefined, endDate: req.query.endDate ? new Date(String(req.query.endDate)) : undefined, cursor: req.query.cursor as string, pageSize: Number(req.query.pageSize) || 50 }, { privileged: req.adminUser?.role !== 'PLATFORM_SUPPORT' });
            res.json({ data: page });
        } catch (error) {
            if (error instanceof Error && error.message === 'INVALID_CURSOR') { res.status(400).json({ error: { code: 'INVALID_CURSOR', message: 'Activity cursor is invalid.' } }); return; }
            res.status(500).json({ error: { code: 'ACTIVITY_QUERY_FAILED', message: 'Activity could not be loaded.' } });
        }
    });

export default router;
