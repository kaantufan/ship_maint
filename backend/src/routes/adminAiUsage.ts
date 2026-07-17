import { Router } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { requireAdminPermission, requireAdminStepUp } from '../middleware/adminAuthorization';
import { writeAdminAudit } from '../services/adminAuditService';
import { deleteAiQuota, getAiUsageOverview, listAiQuotas, saveAiQuota } from '../services/aiUsageAnalyticsService';

const router = Router();
const invalid = (req: any, res: any) => { const errors = validationResult(req); if (errors.isEmpty()) return false; res.status(400).json({ error: { code: 'INVALID_AI_USAGE_REQUEST', message: 'AI usage request is invalid.' } }); return true; };

router.get('/overview', requireAdminPermission('aiUsage.read'), query('companyId').optional().isUUID(), query('userId').optional().isUUID(), query('startDate').optional().isISO8601(), query('endDate').optional().isISO8601(), async (req, res) => {
    if (invalid(req, res)) return;
    try { res.json({ data: await getAiUsageOverview({ companyId: req.query.companyId as string, userId: req.query.userId as string, startDate: req.query.startDate ? new Date(String(req.query.startDate)) : undefined, endDate: req.query.endDate ? new Date(String(req.query.endDate)) : undefined, supportSafe: req.adminUser?.role === 'PLATFORM_SUPPORT' }) }); }
    catch { res.status(500).json({ error: { code: 'AI_USAGE_FAILED', message: 'AI usage could not be loaded.' } }); }
});

router.get('/quotas', requireAdminPermission('aiQuota.manage'), query('companyId').optional().isUUID(), async (req, res) => {
    if (invalid(req, res)) return;
    try { res.json({ data: await listAiQuotas(req.query.companyId as string | undefined) }); }
    catch { res.status(500).json({ error: { code: 'AI_QUOTA_LIST_FAILED', message: 'AI quotas could not be loaded.' } }); }
});

router.post('/quotas', requireAdminPermission('aiQuota.manage'), requireAdminStepUp(), body('companyId').isUUID(), body('userId').optional().isUUID(), body('monthlyTokenLimit').optional().isInt({ min: 1 }), body('monthlyCostLimitUsd').optional().isFloat({ gt: 0 }), body('hardStop').optional().isBoolean(), async (req, res) => {
    if (invalid(req, res)) return;
    try {
        const quota = await prisma.$transaction(async (tx) => {
            const saved = await saveAiQuota({
                companyId: String(req.body.companyId),
                userId: req.body.userId ? String(req.body.userId) : undefined,
                monthlyTokenLimit: req.body.monthlyTokenLimit === undefined ? undefined : Number(req.body.monthlyTokenLimit),
                monthlyCostLimitUsd: req.body.monthlyCostLimitUsd === undefined ? undefined : Number(req.body.monthlyCostLimitUsd),
                hardStop: req.body.hardStop,
                createdByAdminId: req.adminUser!.id,
            }, tx);
            try {
                await writeAdminAudit({
                    actor: {
                        id: req.adminUser!.id,
                        email: req.adminUser!.email,
                        role: req.adminUser!.role,
                        authLevel: req.adminAuthLevel,
                        ipAddress: req.ip,
                    },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'ADMIN_AI_QUOTA_SAVE',
                    target: {
                        companyId: saved.companyId,
                        userId: saved.userId,
                        description: `Platform admin saved AI quota ${saved.id}`,
                        metadata: { quotaId: saved.id, scope: saved.userId ? 'user' : 'company' },
                    },
                    result: { status: 'committed' },
                }, tx);
            } catch {
                throw new Error('AI_QUOTA_AUDIT_UNAVAILABLE');
            }
            return saved;
        });
        res.status(201).json({ data: quota });
    } catch (error) {
        const errorCode = error instanceof Error ? error.message : '';
        if (errorCode === 'AI_QUOTA_AUDIT_UNAVAILABLE') {
            res.status(503).json({ error: { code: errorCode, message: 'AI quota was not committed because audit storage is unavailable.' } });
            return;
        }
        const code = /LIMIT|SCOPE|COMPANY|REQUIRED/.test(errorCode) ? errorCode : 'AI_QUOTA_SAVE_FAILED';
        res.status(code === 'AI_QUOTA_SAVE_FAILED' ? 500 : 400).json({ error: { code, message: 'AI quota could not be saved.' } });
    }
});

router.delete('/quotas/:id', requireAdminPermission('aiQuota.manage'), requireAdminStepUp(), param('id').isUUID(), async (req, res) => {
    if (invalid(req, res)) return;
    try {
        await prisma.$transaction(async (tx) => {
            const quota = await tx.aiUsageQuota.findUnique({
                where: { id: req.params.id },
                select: { id: true, companyId: true, userId: true },
            });
            if (!quota) throw new Error('AI_QUOTA_NOT_FOUND');
            await deleteAiQuota(quota.id, tx);
            try {
                await writeAdminAudit({
                    actor: {
                        id: req.adminUser!.id,
                        email: req.adminUser!.email,
                        role: req.adminUser!.role,
                        authLevel: req.adminAuthLevel,
                        ipAddress: req.ip,
                    },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'ADMIN_AI_QUOTA_DELETE',
                    target: {
                        companyId: quota.companyId,
                        userId: quota.userId,
                        description: `Platform admin deleted AI quota ${quota.id}`,
                        metadata: { quotaId: quota.id, scope: quota.userId ? 'user' : 'company' },
                    },
                    result: { status: 'committed' },
                }, tx);
            } catch {
                throw new Error('AI_QUOTA_AUDIT_UNAVAILABLE');
            }
        });
        res.status(204).send();
    } catch (error) {
        const code = error instanceof Error ? error.message : 'AI_QUOTA_DELETE_FAILED';
        if (code === 'AI_QUOTA_AUDIT_UNAVAILABLE') {
            res.status(503).json({ error: { code, message: 'AI quota was not deleted because audit storage is unavailable.' } });
            return;
        }
        if (code === 'AI_QUOTA_NOT_FOUND' || code === 'P2025') {
            res.status(404).json({ error: { code: 'AI_QUOTA_NOT_FOUND', message: 'AI quota not found.' } });
            return;
        }
        res.status(500).json({ error: { code: 'AI_QUOTA_DELETE_FAILED', message: 'AI quota could not be deleted.' } });
    }
});

export default router;
