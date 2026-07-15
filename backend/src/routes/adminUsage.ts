import { Router, Request, Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { NotificationType, UsageAlertStatus, UsageAlertSeverity, UsageMetric, UsageThresholdScope, UsageWindow } from '@prisma/client';
import { prisma } from '../config/database';
import { requireAdminPermission, requireAdminStepUp } from '../middleware/adminAuthorization';
import { acknowledgeUsageAlert, createUsageThreshold, deleteUsageThreshold, getCompanyUsage, getUsageOverview, listUsageAlerts, listUsageThresholds, updateUsageThreshold } from '../services/usageAnalyticsService';

const router = Router();

function validationError(req: Request, res: Response): boolean {
    const errors = validationResult(req);
    if (errors.isEmpty()) return false;
    res.status(400).json({ error: { code: 'INVALID_USAGE_REQUEST', message: 'Usage request is invalid.' } });
    return true;
}

function parseDate(value: unknown): Date | undefined {
    if (!value) return undefined;
    const date = new Date(String(value));
    return Number.isNaN(date.getTime()) ? undefined : date;
}

router.get('/overview', requireAdminPermission('usage.read'),
    query('companyId').optional().isUUID(), query('userId').optional().isUUID(), query('facilityId').optional().isUUID(),
    query('startDate').optional().isISO8601(), query('endDate').optional().isISO8601(),
    async (req, res) => {
        if (validationError(req, res)) return;
        try {
            const data = await getUsageOverview({ companyId: req.query.companyId as string, userId: req.query.userId as string, facilityId: req.query.facilityId as string, startDate: parseDate(req.query.startDate), endDate: parseDate(req.query.endDate), supportSafe: req.adminUser?.role === 'PLATFORM_SUPPORT' });
            res.json({ data });
        } catch {
            res.status(500).json({ error: { code: 'USAGE_OVERVIEW_FAILED', message: 'Usage overview could not be loaded.' } });
        }
    });

router.get('/companies/:companyId', requireAdminPermission('usage.read'), param('companyId').isUUID(), query('startDate').optional().isISO8601(), query('endDate').optional().isISO8601(), async (req, res) => {
    if (validationError(req, res)) return;
    try {
        const company = await prisma.company.findUnique({ where: { id: req.params.companyId }, select: { id: true } });
        if (!company) { res.status(404).json({ error: { code: 'COMPANY_NOT_FOUND', message: 'Company not found.' } }); return; }
        res.json({ data: await getCompanyUsage(req.params.companyId, { startDate: parseDate(req.query.startDate), endDate: parseDate(req.query.endDate), supportSafe: req.adminUser?.role === 'PLATFORM_SUPPORT' }) });
    } catch {
        res.status(500).json({ error: { code: 'COMPANY_USAGE_FAILED', message: 'Company usage could not be loaded.' } });
    }
});

router.get('/thresholds', requireAdminPermission('threshold.manage'), query('companyId').optional().isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try { res.json({ data: await listUsageThresholds(req.query.companyId as string | undefined) }); }
    catch { res.status(500).json({ error: { code: 'THRESHOLD_LIST_FAILED', message: 'Thresholds could not be loaded.' } }); }
});

router.post('/thresholds', requireAdminPermission('threshold.manage'), requireAdminStepUp(),
    body('companyId').isUUID(), body('name').isString().isLength({ min: 2, max: 120 }), body('scope').isIn(Object.values(UsageThresholdScope)),
    body('metric').isIn(Object.values(UsageMetric)), body('window').isIn(Object.values(UsageWindow)), body('limit').isFloat({ gt: 0 }),
    body('userId').optional().isUUID(), body('facilityId').optional().isUUID(), body('routeTemplate').optional().isString().isLength({ max: 180 }),
    body('severity').optional().isIn(Object.values(UsageAlertSeverity)), body('cooldownSeconds').optional().isInt({ min: 60, max: 2592000 }),
    async (req, res) => {
        if (validationError(req, res)) return;
        try {
            const result = await createUsageThreshold({ ...req.body, limit: Number(req.body.limit), cooldownSeconds: req.body.cooldownSeconds === undefined ? undefined : Number(req.body.cooldownSeconds), createdByAdminId: req.adminUser?.id });
            res.status(201).json({ data: result });
        } catch (error) {
            const code = error instanceof Error && error.message.startsWith('THRESHOLD_') ? error.message : 'THRESHOLD_CREATE_FAILED';
            res.status(code === 'THRESHOLD_CREATE_FAILED' ? 500 : 400).json({ error: { code, message: 'Threshold could not be created.' } });
        }
    });

router.patch('/thresholds/:id', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(),
    body('companyId').isUUID(), body('name').optional().isString().isLength({ min: 2, max: 120 }), body('limit').optional().isFloat({ gt: 0 }), body('enabled').optional().isBoolean(), body('cooldownSeconds').optional().isInt({ min: 60, max: 2592000 }),
    async (req, res) => {
        if (validationError(req, res)) return;
        try { res.json({ data: await updateUsageThreshold(req.params.id, String(req.body.companyId), { ...req.body, limit: req.body.limit === undefined ? undefined : Number(req.body.limit), cooldownSeconds: req.body.cooldownSeconds === undefined ? undefined : Number(req.body.cooldownSeconds) }) }); }
        catch (error) { const code = error instanceof Error && error.message === 'THRESHOLD_NOT_FOUND' ? 'THRESHOLD_NOT_FOUND' : 'THRESHOLD_UPDATE_FAILED'; res.status(code === 'THRESHOLD_NOT_FOUND' ? 404 : 400).json({ error: { code, message: 'Threshold could not be updated.' } }); }
    });

router.delete('/thresholds/:id', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(), query('companyId').isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try { await deleteUsageThreshold(req.params.id, String(req.query.companyId)); res.status(204).send(); }
    catch (error) { const code = error instanceof Error && error.message === 'THRESHOLD_NOT_FOUND' ? 'THRESHOLD_NOT_FOUND' : 'THRESHOLD_DELETE_FAILED'; res.status(code === 'THRESHOLD_NOT_FOUND' ? 404 : 500).json({ error: { code, message: 'Threshold could not be deleted.' } }); }
});

router.get('/alerts', requireAdminPermission('usage.read'), query('companyId').optional().isUUID(), query('status').optional().isIn(Object.values(UsageAlertStatus)), async (req, res) => {
    if (validationError(req, res)) return;
    try { res.json({ data: await listUsageAlerts({ companyId: req.query.companyId as string, status: req.query.status as UsageAlertStatus | undefined }) }); }
    catch { res.status(500).json({ error: { code: 'ALERT_LIST_FAILED', message: 'Usage alerts could not be loaded.' } }); }
});

router.post('/alerts/:id/acknowledge', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try { await acknowledgeUsageAlert(req.params.id, req.adminUser!.id); res.status(204).send(); }
    catch { res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Usage alert not found.' } }); }
});

router.post('/alerts/:id/notify', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(), body('title').isString().isLength({ min: 2, max: 120 }), body('message').isString().isLength({ min: 2, max: 1000 }), body('userId').optional().isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try {
        const alert = await prisma.usageAlert.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, userId: true, thresholdId: true } });
        if (!alert) { res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Usage alert not found.' } }); return; }
        const targetUserId = req.body.userId || alert.userId;
        const users = targetUserId
            ? await prisma.user.findMany({ where: { id: targetUserId, companyId: alert.companyId, isActive: true }, select: { id: true } })
            : await prisma.user.findMany({ where: { companyId: alert.companyId, isActive: true }, select: { id: true }, take: 1000 });
        if (!users.length) { res.status(400).json({ error: { code: 'NOTIFICATION_TARGET_NOT_FOUND', message: 'No active user matched this notification.' } }); return; }
        await prisma.notification.createMany({ data: users.map((user) => ({ userId: user.id, companyId: alert.companyId, type: NotificationType.SYSTEM_ALERT, title: String(req.body.title).trim(), message: String(req.body.message).trim(), metadata: { source: 'USAGE_ALERT', alertId: alert.id } })) });
        res.status(202).json({ data: { notified: users.length } });
    } catch { res.status(500).json({ error: { code: 'ALERT_NOTIFY_FAILED', message: 'The notification could not be sent.' } }); }
});

export default router;
