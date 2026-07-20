import { Router, Request, Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { AdminAuthLevel, NotificationType, UsageAlertStatus, UsageAlertSeverity, UsageMetric, UsageThresholdScope, UsageWindow } from '@prisma/client';
import { prisma } from '../config/database';
import { requireAdminPermission, requireAuditedAdminPermission, requireAuditedAdminStepUp } from '../middleware/adminAuthorization';
import { AdminAuditClient, writeAdminAudit } from '../services/adminAuditService';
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

interface UsageAuditDetails {
    action: string;
    companyId?: string;
    userId?: string;
    targetId?: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    result: Record<string, unknown>;
}

class AdminAuditPersistenceError extends Error {
    constructor() { super('ADMIN_AUDIT_FAILED'); }
}

async function auditUsageMutation(req: Request, details: UsageAuditDetails, db?: AdminAuditClient): Promise<void> {
    try {
        await writeAdminAudit({
        actor: {
            id: req.adminUser!.id,
            email: req.adminUser!.email,
            role: req.adminUser!.role,
            authLevel: req.adminAuthLevel as AdminAuthLevel | undefined,
            ipAddress: req.ip,
            userAgent: req.get('user-agent'),
        },
        sessionId: req.adminSessionId,
        requestId: req.requestId,
        action: details.action,
        request: {
            method: req.method,
            path: req.originalUrl || req.path,
            ipAddress: req.ip,
            userAgent: req.get('user-agent'),
            params: req.params,
            query: req.query,
        },
        target: {
            companyId: details.companyId,
            userId: details.userId,
            description: `${details.action} ${details.targetId || details.companyId || ''}`.trim(),
            metadata: details.targetId ? { targetId: details.targetId } : undefined,
        },
        before: details.before,
        after: details.after,
        result: details.result,
        }, db);
    } catch (error) {
        if (db) throw new AdminAuditPersistenceError();
        throw error;
    }
}

async function auditUsageFailure(req: Request, details: Omit<UsageAuditDetails, 'result'>, code: string): Promise<boolean> {
    try {
        await auditUsageMutation(req, { ...details, result: { outcome: 'failure', code } });
        return true;
    } catch {
        return false;
    }
}

function auditUnavailable(res: Response): void {
    res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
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

router.post('/thresholds', requireAuditedAdminPermission('threshold.manage', 'USAGE_THRESHOLD_CREATE'), requireAuditedAdminStepUp('USAGE_THRESHOLD_CREATE'),
    body('companyId').isUUID(), body('name').isString().isLength({ min: 2, max: 120 }), body('scope').isIn(Object.values(UsageThresholdScope)),
    body('metric').isIn(Object.values(UsageMetric)), body('window').isIn(Object.values(UsageWindow)), body('limit').isFloat({ gt: 0 }),
    body('userId').optional().isUUID(), body('facilityId').optional().isUUID(), body('routeTemplate').optional().isString().isLength({ max: 180 }),
    body('severity').optional().isIn(Object.values(UsageAlertSeverity)), body('cooldownSeconds').optional().isInt({ min: 60, max: 2592000 }),
    async (req, res) => {
        if (validationError(req, res)) return;
        try {
            const input = { ...req.body, limit: Number(req.body.limit), cooldownSeconds: req.body.cooldownSeconds === undefined ? undefined : Number(req.body.cooldownSeconds), createdByAdminId: req.adminUser?.id };
            const result = await prisma.$transaction(async (tx) => {
                const created = await createUsageThreshold(input, tx);
                await auditUsageMutation(req, {
                    action: 'USAGE_THRESHOLD_CREATE', companyId: created.companyId, userId: created.userId || undefined,
                    targetId: created.id, after: { name: created.name, scope: created.scope, metric: created.metric, window: created.window, limit: created.limit, severity: created.severity, enabled: created.enabled },
                    result: { outcome: 'success' },
                }, tx);
                return created;
            });
            res.status(201).json({ data: result });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
            const code = error instanceof Error && error.message.startsWith('THRESHOLD_') ? error.message : 'THRESHOLD_CREATE_FAILED';
            if (!await auditUsageFailure(req, { action: 'USAGE_THRESHOLD_CREATE', companyId: req.body.companyId, userId: req.body.userId }, code)) { auditUnavailable(res); return; }
            res.status(code === 'THRESHOLD_CREATE_FAILED' ? 500 : 400).json({ error: { code, message: 'Threshold could not be created.' } });
        }
    });

router.patch('/thresholds/:id', requireAuditedAdminPermission('threshold.manage', 'USAGE_THRESHOLD_UPDATE'), requireAuditedAdminStepUp('USAGE_THRESHOLD_UPDATE'), param('id').isUUID(),
    body('companyId').isUUID(), body('name').optional().isString().isLength({ min: 2, max: 120 }), body('limit').optional().isFloat({ gt: 0 }), body('enabled').optional().isBoolean(), body('cooldownSeconds').optional().isInt({ min: 60, max: 2592000 }),
    async (req, res) => {
        if (validationError(req, res)) return;
        try {
            const companyId = String(req.body.companyId);
            const changes = { ...req.body };
            delete changes.companyId;
            const result = await prisma.$transaction(async (tx) => {
                const before = await tx.usageThreshold.findFirst({ where: { id: req.params.id, companyId } });
                const updated = await updateUsageThreshold(req.params.id, companyId, { ...changes, limit: req.body.limit === undefined ? undefined : Number(req.body.limit), cooldownSeconds: req.body.cooldownSeconds === undefined ? undefined : Number(req.body.cooldownSeconds) }, tx);
                await auditUsageMutation(req, {
                    action: 'USAGE_THRESHOLD_UPDATE', companyId, userId: updated.userId || undefined, targetId: updated.id,
                    before: before ? { name: before.name, limit: before.limit, enabled: before.enabled, cooldownSeconds: before.cooldownSeconds } : undefined,
                    after: { name: updated.name, limit: updated.limit, enabled: updated.enabled, cooldownSeconds: updated.cooldownSeconds },
                    result: { outcome: 'success' },
                }, tx);
                return updated;
            });
            res.json({ data: result });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
            const code = error instanceof Error && error.message === 'THRESHOLD_NOT_FOUND' ? 'THRESHOLD_NOT_FOUND' : 'THRESHOLD_UPDATE_FAILED';
            if (!await auditUsageFailure(req, { action: 'USAGE_THRESHOLD_UPDATE', companyId: req.body.companyId, targetId: req.params.id }, code)) { auditUnavailable(res); return; }
            res.status(code === 'THRESHOLD_NOT_FOUND' ? 404 : 400).json({ error: { code, message: 'Threshold could not be updated.' } });
        }
    });

router.delete('/thresholds/:id', requireAuditedAdminPermission('threshold.manage', 'USAGE_THRESHOLD_DELETE'), requireAuditedAdminStepUp('USAGE_THRESHOLD_DELETE'), param('id').isUUID(), query('companyId').isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    const companyId = String(req.query.companyId);
    try {
        await prisma.$transaction(async (tx) => {
            const before = await tx.usageThreshold.findFirst({ where: { id: req.params.id, companyId } });
            await deleteUsageThreshold(req.params.id, companyId, tx);
            await auditUsageMutation(req, {
                action: 'USAGE_THRESHOLD_DELETE', companyId, userId: before?.userId || undefined, targetId: req.params.id,
                before: before ? { name: before.name, scope: before.scope, metric: before.metric, enabled: before.enabled } : undefined,
                result: { outcome: 'success' },
            }, tx);
        });
        res.status(204).send();
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
        const code = error instanceof Error && error.message === 'THRESHOLD_NOT_FOUND' ? 'THRESHOLD_NOT_FOUND' : 'THRESHOLD_DELETE_FAILED';
        if (!await auditUsageFailure(req, { action: 'USAGE_THRESHOLD_DELETE', companyId, targetId: req.params.id }, code)) { auditUnavailable(res); return; }
        res.status(code === 'THRESHOLD_NOT_FOUND' ? 404 : 500).json({ error: { code, message: 'Threshold could not be deleted.' } });
    }
});

router.get('/alerts', requireAdminPermission('usage.read'), query('companyId').optional().isUUID(), query('status').optional().isIn(Object.values(UsageAlertStatus)), async (req, res) => {
    if (validationError(req, res)) return;
    try { res.json({ data: await listUsageAlerts({ companyId: req.query.companyId as string, status: req.query.status as UsageAlertStatus | undefined }) }); }
    catch { res.status(500).json({ error: { code: 'ALERT_LIST_FAILED', message: 'Usage alerts could not be loaded.' } }); }
});

router.post('/alerts/:id/acknowledge', requireAuditedAdminPermission('threshold.manage', 'USAGE_ALERT_ACKNOWLEDGE'), requireAuditedAdminStepUp('USAGE_ALERT_ACKNOWLEDGE'), param('id').isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try {
        await prisma.$transaction(async (tx) => {
            const alert = await tx.usageAlert.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, userId: true, status: true } });
            if (!alert) throw new Error('ALERT_NOT_FOUND');
            await acknowledgeUsageAlert(alert.id, alert.companyId, req.adminUser!.id, tx);
            await auditUsageMutation(req, {
                action: 'USAGE_ALERT_ACKNOWLEDGE', companyId: alert.companyId, userId: alert.userId || undefined, targetId: alert.id,
                before: { status: alert.status }, after: { status: UsageAlertStatus.ACKNOWLEDGED, acknowledgedBy: req.adminUser!.id },
                result: { outcome: 'success' },
            }, tx);
        });
        res.status(204).send();
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
        if (!await auditUsageFailure(req, { action: 'USAGE_ALERT_ACKNOWLEDGE', targetId: req.params.id }, 'ALERT_NOT_FOUND')) { auditUnavailable(res); return; }
        res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: 'Usage alert not found.' } });
    }
});

router.post('/alerts/:id/notify', requireAuditedAdminPermission('threshold.manage', 'USAGE_ALERT_NOTIFY'), requireAuditedAdminStepUp('USAGE_ALERT_NOTIFY'), param('id').isUUID(), body('title').isString().isLength({ min: 2, max: 120 }), body('message').isString().isLength({ min: 2, max: 1000 }), body('userId').optional().isUUID(), async (req, res) => {
    if (validationError(req, res)) return;
    try {
        const result = await prisma.$transaction(async (tx) => {
            const alert = await tx.usageAlert.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, userId: true, thresholdId: true } });
            if (!alert) throw new Error('ALERT_NOT_FOUND');
            const targetUserId = req.body.userId || alert.userId;
            const users = targetUserId
                ? await tx.user.findMany({ where: { id: targetUserId, companyId: alert.companyId, isActive: true }, select: { id: true } })
                : await tx.user.findMany({ where: { companyId: alert.companyId, isActive: true }, select: { id: true }, take: 1000 });
            if (!users.length) throw new Error('NOTIFICATION_TARGET_NOT_FOUND');
            await tx.notification.createMany({ data: users.map((user) => ({ userId: user.id, companyId: alert.companyId, type: NotificationType.SYSTEM_ALERT, title: String(req.body.title).trim(), message: String(req.body.message).trim(), metadata: { source: 'USAGE_ALERT', alertId: alert.id } })) });
            await auditUsageMutation(req, {
                action: 'USAGE_ALERT_NOTIFY', companyId: alert.companyId, userId: targetUserId || undefined, targetId: alert.id,
                after: { notificationCount: users.length }, result: { outcome: 'success' },
            }, tx);
            return { notified: users.length };
        });
        res.status(202).json({ data: result });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
        const code = error instanceof Error && ['ALERT_NOT_FOUND', 'NOTIFICATION_TARGET_NOT_FOUND'].includes(error.message) ? error.message : 'ALERT_NOTIFY_FAILED';
        if (!await auditUsageFailure(req, { action: 'USAGE_ALERT_NOTIFY', userId: req.body.userId, targetId: req.params.id }, code)) { auditUnavailable(res); return; }
        const status = code === 'ALERT_NOT_FOUND' ? 404 : code === 'NOTIFICATION_TARGET_NOT_FOUND' ? 400 : 500;
        const message = code === 'NOTIFICATION_TARGET_NOT_FOUND' ? 'No active user matched this notification.' : code === 'ALERT_NOT_FOUND' ? 'Usage alert not found.' : 'The notification could not be sent.';
        res.status(status).json({ error: { code, message } });
    }
});

export default router;
