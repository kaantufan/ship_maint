import { Router, Request, Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { NotificationType, UsageAlertStatus, UsageAlertSeverity, UsageMetric, UsageThresholdScope, UsageWindow } from '@prisma/client';
import { prisma } from '../config/database';
import { requireAdminPermission, requireAdminStepUp } from '../middleware/adminAuthorization';
import { writeAdminAudit } from '../services/adminAuditService';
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
            const result = await prisma.$transaction(async (tx) => {
                const threshold = await createUsageThreshold({
                    companyId: String(req.body.companyId),
                    name: String(req.body.name),
                    scope: req.body.scope,
                    metric: req.body.metric,
                    window: req.body.window,
                    limit: Number(req.body.limit),
                    userId: req.body.userId ? String(req.body.userId) : undefined,
                    facilityId: req.body.facilityId ? String(req.body.facilityId) : undefined,
                    routeTemplate: req.body.routeTemplate ? String(req.body.routeTemplate) : undefined,
                    severity: req.body.severity,
                    cooldownSeconds: req.body.cooldownSeconds === undefined ? undefined : Number(req.body.cooldownSeconds),
                    createdByAdminId: req.adminUser!.id,
                }, tx);
                try {
                    await writeAdminAudit({
                        actor: { id: req.adminUser!.id, email: req.adminUser!.email, role: req.adminUser!.role, authLevel: req.adminAuthLevel, ipAddress: req.ip },
                        sessionId: req.adminSessionId,
                        requestId: req.requestId,
                        action: 'ADMIN_USAGE_THRESHOLD_CREATE',
                        target: {
                            companyId: threshold.companyId,
                            userId: threshold.userId,
                            description: `Platform admin created usage threshold ${threshold.id}`,
                            metadata: { thresholdId: threshold.id, facilityId: threshold.facilityId, scope: threshold.scope },
                        },
                        result: { status: 'committed' },
                    }, tx);
                } catch {
                    throw new Error('USAGE_AUDIT_UNAVAILABLE');
                }
                return threshold;
            });
            res.status(201).json({ data: result });
        } catch (error) {
            const errorCode = error instanceof Error ? error.message : '';
            if (errorCode === 'USAGE_AUDIT_UNAVAILABLE') {
                res.status(503).json({ error: { code: errorCode, message: 'Threshold was not committed because audit storage is unavailable.' } });
                return;
            }
            const code = errorCode.startsWith('THRESHOLD_') ? errorCode : 'THRESHOLD_CREATE_FAILED';
            res.status(code === 'THRESHOLD_CREATE_FAILED' ? 500 : 400).json({ error: { code, message: 'Threshold could not be created.' } });
        }
    });

router.patch('/thresholds/:id', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(),
    body('companyId').isUUID(), body('name').optional().isString().isLength({ min: 2, max: 120 }), body('limit').optional().isFloat({ gt: 0 }), body('enabled').optional().isBoolean(), body('cooldownSeconds').optional().isInt({ min: 60, max: 2592000 }),
    async (req, res) => {
        if (validationError(req, res)) return;
        try {
            const result = await prisma.$transaction(async (tx) => {
                const input = {
                    ...(req.body.name === undefined ? {} : { name: String(req.body.name) }),
                    ...(req.body.limit === undefined ? {} : { limit: Number(req.body.limit) }),
                    ...(req.body.enabled === undefined ? {} : { enabled: req.body.enabled as boolean }),
                    ...(req.body.cooldownSeconds === undefined ? {} : { cooldownSeconds: Number(req.body.cooldownSeconds) }),
                };
                const threshold = await updateUsageThreshold(req.params.id, String(req.body.companyId), input, tx);
                try {
                    await writeAdminAudit({
                        actor: { id: req.adminUser!.id, email: req.adminUser!.email, role: req.adminUser!.role, authLevel: req.adminAuthLevel, ipAddress: req.ip },
                        sessionId: req.adminSessionId,
                        requestId: req.requestId,
                        action: 'ADMIN_USAGE_THRESHOLD_UPDATE',
                        target: {
                            companyId: threshold.companyId,
                            userId: threshold.userId,
                            description: `Platform admin updated usage threshold ${threshold.id}`,
                            metadata: { thresholdId: threshold.id, changedFields: Object.keys(input).sort() },
                        },
                        result: { status: 'committed' },
                    }, tx);
                } catch {
                    throw new Error('USAGE_AUDIT_UNAVAILABLE');
                }
                return threshold;
            });
            res.json({ data: result });
        } catch (error) {
            const errorCode = error instanceof Error ? error.message : '';
            if (errorCode === 'USAGE_AUDIT_UNAVAILABLE') {
                res.status(503).json({ error: { code: errorCode, message: 'Threshold was not updated because audit storage is unavailable.' } });
                return;
            }
            const code = errorCode === 'THRESHOLD_NOT_FOUND' ? 'THRESHOLD_NOT_FOUND' : 'THRESHOLD_UPDATE_FAILED';
            res.status(code === 'THRESHOLD_NOT_FOUND' ? 404 : 400).json({ error: { code, message: 'Threshold could not be updated.' } });
        }
    });

router.delete('/thresholds/:id', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(), query('companyId').isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try {
        await prisma.$transaction(async (tx) => {
            const companyId = String(req.query.companyId);
            const threshold = await tx.usageThreshold.findFirst({
                where: { id: req.params.id, companyId },
                select: { id: true, companyId: true, userId: true, facilityId: true },
            });
            if (!threshold) throw new Error('THRESHOLD_NOT_FOUND');
            await deleteUsageThreshold(threshold.id, companyId, tx);
            try {
                await writeAdminAudit({
                    actor: { id: req.adminUser!.id, email: req.adminUser!.email, role: req.adminUser!.role, authLevel: req.adminAuthLevel, ipAddress: req.ip },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'ADMIN_USAGE_THRESHOLD_DELETE',
                    target: {
                        companyId: threshold.companyId,
                        userId: threshold.userId,
                        description: `Platform admin deleted usage threshold ${threshold.id}`,
                        metadata: { thresholdId: threshold.id, facilityId: threshold.facilityId },
                    },
                    result: { status: 'committed' },
                }, tx);
            } catch {
                throw new Error('USAGE_AUDIT_UNAVAILABLE');
            }
        });
        res.status(204).send();
    } catch (error) {
        const errorCode = error instanceof Error ? error.message : '';
        if (errorCode === 'USAGE_AUDIT_UNAVAILABLE') {
            res.status(503).json({ error: { code: errorCode, message: 'Threshold was not deleted because audit storage is unavailable.' } });
            return;
        }
        const code = errorCode === 'THRESHOLD_NOT_FOUND' ? 'THRESHOLD_NOT_FOUND' : 'THRESHOLD_DELETE_FAILED';
        res.status(code === 'THRESHOLD_NOT_FOUND' ? 404 : 500).json({ error: { code, message: 'Threshold could not be deleted.' } });
    }
});

router.get('/alerts', requireAdminPermission('usage.read'), query('companyId').optional().isUUID(), query('status').optional().isIn(Object.values(UsageAlertStatus)), async (req, res) => {
    if (validationError(req, res)) return;
    try { res.json({ data: await listUsageAlerts({ companyId: req.query.companyId as string, status: req.query.status as UsageAlertStatus | undefined }) }); }
    catch { res.status(500).json({ error: { code: 'ALERT_LIST_FAILED', message: 'Usage alerts could not be loaded.' } }); }
});

router.post('/alerts/:id/acknowledge', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try {
        await prisma.$transaction(async (tx) => {
            const alert = await tx.usageAlert.findUnique({
                where: { id: req.params.id },
                select: { id: true, companyId: true, userId: true, thresholdId: true },
            });
            if (!alert) throw new Error('ALERT_NOT_FOUND');
            await acknowledgeUsageAlert(alert.id, req.adminUser!.id, tx);
            try {
                await writeAdminAudit({
                    actor: { id: req.adminUser!.id, email: req.adminUser!.email, role: req.adminUser!.role, authLevel: req.adminAuthLevel, ipAddress: req.ip },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'ADMIN_USAGE_ALERT_ACKNOWLEDGE',
                    target: {
                        companyId: alert.companyId,
                        userId: alert.userId,
                        description: `Platform admin acknowledged usage alert ${alert.id}`,
                        metadata: { alertId: alert.id, thresholdId: alert.thresholdId },
                    },
                    result: { status: 'committed' },
                }, tx);
            } catch {
                throw new Error('USAGE_AUDIT_UNAVAILABLE');
            }
        });
        res.status(204).send();
    } catch (error) {
        const code = error instanceof Error ? error.message : '';
        if (code === 'USAGE_AUDIT_UNAVAILABLE') {
            res.status(503).json({ error: { code, message: 'Usage alert was not acknowledged because audit storage is unavailable.' } });
            return;
        }
        res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Usage alert not found.' } });
    }
});

router.post('/alerts/:id/notify', requireAdminPermission('threshold.manage'), requireAdminStepUp(), param('id').isUUID(), body('title').isString().isLength({ min: 2, max: 120 }), body('message').isString().isLength({ min: 2, max: 1000 }), body('userId').optional().isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try {
        const notified = await prisma.$transaction(async (tx) => {
            const alert = await tx.usageAlert.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, userId: true, thresholdId: true } });
            if (!alert) throw new Error('ALERT_NOT_FOUND');
            const targetUserId = req.body.userId || alert.userId;
            const users = targetUserId
                ? await tx.user.findMany({ where: { id: targetUserId, companyId: alert.companyId, isActive: true }, select: { id: true } })
                : await tx.user.findMany({ where: { companyId: alert.companyId, isActive: true }, select: { id: true }, take: 1000 });
            if (!users.length) throw new Error('NOTIFICATION_TARGET_NOT_FOUND');
            await tx.notification.createMany({ data: users.map((user) => ({ userId: user.id, companyId: alert.companyId, type: NotificationType.SYSTEM_ALERT, title: String(req.body.title).trim(), message: String(req.body.message).trim(), metadata: { source: 'USAGE_ALERT', alertId: alert.id } })) });
            try {
                await writeAdminAudit({
                    actor: { id: req.adminUser!.id, email: req.adminUser!.email, role: req.adminUser!.role, authLevel: req.adminAuthLevel, ipAddress: req.ip },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'ADMIN_USAGE_ALERT_NOTIFY',
                    target: {
                        companyId: alert.companyId,
                        userId: targetUserId || null,
                        description: `Platform admin sent usage alert notification ${alert.id}`,
                        metadata: { alertId: alert.id, thresholdId: alert.thresholdId, targetMode: targetUserId ? 'user' : 'company' },
                    },
                    result: { notificationCount: users.length },
                }, tx);
            } catch {
                throw new Error('USAGE_AUDIT_UNAVAILABLE');
            }
            return users.length;
        });
        res.status(202).json({ data: { notified } });
    } catch (error) {
        const code = error instanceof Error ? error.message : '';
        if (code === 'USAGE_AUDIT_UNAVAILABLE') {
            res.status(503).json({ error: { code, message: 'Notification was not sent because audit storage is unavailable.' } });
            return;
        }
        if (code === 'ALERT_NOT_FOUND') {
            res.status(404).json({ error: { code, message: 'Usage alert not found.' } });
            return;
        }
        if (code === 'NOTIFICATION_TARGET_NOT_FOUND') {
            res.status(400).json({ error: { code, message: 'No active user matched this notification.' } });
            return;
        }
        res.status(500).json({ error: { code: 'ALERT_NOTIFY_FAILED', message: 'The notification could not be sent.' } });
    }
});

export default router;
