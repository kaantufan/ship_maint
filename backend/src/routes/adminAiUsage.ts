import { Router } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { AdminAuthLevel } from '@prisma/client';
import { prisma } from '../config/database';
import { requireAdminPermission, requireAuditedAdminPermission, requireAuditedAdminStepUp } from '../middleware/adminAuthorization';
import { AdminAuditClient, writeAdminAudit } from '../services/adminAuditService';
import { deleteAiQuota, getAiAssistAllowanceOverview, getAiUsageOverview, listAiQuotas, saveAiAssistAllowance, saveAiQuota } from '../services/aiUsageAnalyticsService';
import { AI_ASSIST_SETTING_MAX } from '../services/aiAssistAllowanceService';

const router = Router();
const invalid = (req: any, res: any) => { const errors = validationResult(req); if (errors.isEmpty()) return false; res.status(400).json({ error: { code: 'INVALID_AI_USAGE_REQUEST', message: 'AI usage request is invalid.' } }); return true; };

class AdminAuditPersistenceError extends Error {
    constructor() { super('ADMIN_AUDIT_FAILED'); }
}

async function auditAiQuota(req: any, details: {
    action: string;
    companyId?: string;
    userId?: string;
    quotaId?: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    result: Record<string, unknown>;
}, db?: AdminAuditClient): Promise<void> {
    try {
        await writeAdminAudit({
        actor: {
            id: req.adminUser.id,
            email: req.adminUser.email,
            role: req.adminUser.role,
            authLevel: req.adminAuthLevel as AdminAuthLevel | undefined,
            ipAddress: req.ip,
            userAgent: req.get?.('user-agent'),
        },
        sessionId: req.adminSessionId,
        requestId: req.requestId,
        action: details.action,
        request: {
            method: req.method,
            path: req.originalUrl || req.path,
            ipAddress: req.ip,
            userAgent: req.get?.('user-agent'),
            params: req.params,
            query: req.query,
        },
        target: {
            companyId: details.companyId,
            userId: details.userId,
            description: `${details.action} ${details.quotaId || details.companyId || ''}`.trim(),
            metadata: details.quotaId ? { quotaId: details.quotaId } : undefined,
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

async function auditAiFailure(req: any, details: { action: string; companyId?: string; userId?: string; quotaId?: string }, code: string): Promise<boolean> {
    try {
        await auditAiQuota(req, { ...details, result: { outcome: 'failure', code } });
        return true;
    } catch {
        return false;
    }
}

function auditUnavailable(res: any): void {
    res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
}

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

router.post('/quotas', requireAuditedAdminPermission('aiQuota.manage', 'AI_QUOTA_SAVE'), requireAuditedAdminStepUp('AI_QUOTA_SAVE'), body('companyId').isUUID(), body('userId').optional().isUUID(), body('monthlyTokenLimit').optional().isInt({ min: 1 }), body('monthlyCostLimitUsd').optional().isFloat({ gt: 0 }), body('hardStop').optional().isBoolean(), async (req, res) => {
    if (invalid(req, res)) return;
    try {
        const input = { ...req.body, monthlyTokenLimit: req.body.monthlyTokenLimit === undefined ? undefined : Number(req.body.monthlyTokenLimit), monthlyCostLimitUsd: req.body.monthlyCostLimitUsd === undefined ? undefined : Number(req.body.monthlyCostLimitUsd), createdByAdminId: req.adminUser?.id };
        const result = await prisma.$transaction(async (tx) => {
            const before = await tx.aiUsageQuota.findFirst({ where: { companyId: input.companyId, userId: input.userId || null } });
            const quota = await saveAiQuota(input, tx);
            await auditAiQuota(req, {
                action: before ? 'AI_QUOTA_UPDATE' : 'AI_QUOTA_CREATE', companyId: quota.companyId, userId: quota.userId || undefined, quotaId: quota.id,
                before: before ? { monthlyTokenLimit: before.monthlyTokenLimit, monthlyCostLimitUsd: before.monthlyCostLimitUsd, hardStop: before.hardStop, enabled: before.enabled } : undefined,
                after: { monthlyTokenLimit: quota.monthlyTokenLimit, monthlyCostLimitUsd: quota.monthlyCostLimitUsd, hardStop: quota.hardStop, enabled: quota.enabled },
                result: { outcome: 'success' },
            }, tx);
            return quota;
        });
        res.status(201).json({ data: result });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
        const code = error instanceof Error && /LIMIT|SCOPE|COMPANY|REQUIRED/.test(error.message) ? error.message : 'AI_QUOTA_SAVE_FAILED';
        if (!await auditAiFailure(req, { action: 'AI_QUOTA_SAVE', companyId: req.body.companyId, userId: req.body.userId }, code)) { auditUnavailable(res); return; }
        res.status(code === 'AI_QUOTA_SAVE_FAILED' ? 500 : 400).json({ error: { code, message: 'AI quota could not be saved.' } });
    }
});

router.delete('/quotas/:id', requireAuditedAdminPermission('aiQuota.manage', 'AI_QUOTA_DELETE'), requireAuditedAdminStepUp('AI_QUOTA_DELETE'), param('id').isUUID(), async (req, res) => {
    if (invalid(req, res)) return;
    try {
        await prisma.$transaction(async (tx) => {
            const before = await tx.aiUsageQuota.findUnique({ where: { id: req.params.id } });
            if (!before) throw new Error('AI_QUOTA_NOT_FOUND');
            await deleteAiQuota(req.params.id, before.companyId, tx);
            await auditAiQuota(req, {
                action: 'AI_QUOTA_DELETE', companyId: before.companyId, userId: before.userId || undefined, quotaId: before.id,
                before: { monthlyTokenLimit: before.monthlyTokenLimit, monthlyCostLimitUsd: before.monthlyCostLimitUsd, hardStop: before.hardStop, enabled: before.enabled, aiAssistsPerUserOverride: before.aiAssistsPerUserOverride, aiAssistsCompanyCap: before.aiAssistsCompanyCap },
                result: { outcome: 'success' },
            }, tx);
        });
        res.status(204).send();
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
        if (!await auditAiFailure(req, { action: 'AI_QUOTA_DELETE', quotaId: req.params.id }, 'AI_QUOTA_NOT_FOUND')) { auditUnavailable(res); return; }
        res.status(404).json({ error: { code: 'AI_QUOTA_NOT_FOUND', message: 'AI quota not found.' } });
    }
});

// Per-seat AI-assist allowance. The company always comes from the admin's selection
// (query/body), never from a tenant session. Read-only viewers keep aiUsage.read.
router.get('/allowance', requireAdminPermission('aiUsage.read'), query('companyId').isUUID(), async (req, res) => {
    if (invalid(req, res)) return;
    try { res.json({ data: await getAiAssistAllowanceOverview(String(req.query.companyId)) }); }
    catch (error) {
        if (error instanceof Error && error.message === 'Company not found') { res.status(404).json({ error: { code: 'AI_ALLOWANCE_COMPANY_NOT_FOUND', message: 'Company not found.' } }); return; }
        res.status(500).json({ error: { code: 'AI_ALLOWANCE_FAILED', message: 'AI allowance could not be loaded.' } });
    }
});

const nullableAllowance = (field: string) => body(field).custom((value) => value === null || (Number.isInteger(value) && value >= 0 && value <= AI_ASSIST_SETTING_MAX));

router.post('/allowance', requireAuditedAdminPermission('aiQuota.manage', 'AI_ALLOWANCE_SAVE'), requireAuditedAdminStepUp('AI_ALLOWANCE_SAVE'), body('companyId').isUUID(), nullableAllowance('aiAssistsPerUserOverride'), nullableAllowance('aiAssistsCompanyCap'), async (req, res) => {
    if (invalid(req, res)) return;
    try {
        const input = { companyId: req.body.companyId as string, aiAssistsPerUserOverride: req.body.aiAssistsPerUserOverride as number | null, aiAssistsCompanyCap: req.body.aiAssistsCompanyCap as number | null, createdByAdminId: req.adminUser?.id };
        const saved = await prisma.$transaction(async (tx) => {
            const before = await tx.aiUsageQuota.findFirst({ where: { companyId: input.companyId, userId: null } });
            const quota = await saveAiAssistAllowance(input, tx);
            await auditAiQuota(req, {
                action: 'AI_ALLOWANCE_UPDATE', companyId: input.companyId, quotaId: quota.id,
                before: { aiAssistsPerUserOverride: before?.aiAssistsPerUserOverride ?? null, aiAssistsCompanyCap: before?.aiAssistsCompanyCap ?? null },
                after: { aiAssistsPerUserOverride: quota.aiAssistsPerUserOverride, aiAssistsCompanyCap: quota.aiAssistsCompanyCap },
                result: { outcome: 'success' },
            }, tx);
            return quota;
        });
        res.json({ data: { aiAssistsPerUserOverride: saved.aiAssistsPerUserOverride, aiAssistsCompanyCap: saved.aiAssistsCompanyCap } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) { auditUnavailable(res); return; }
        const code = error instanceof Error && /^(INVALID_AI_ALLOWANCE|COMPANY_NOT_FOUND)$/.test(error.message) ? error.message : 'AI_ALLOWANCE_SAVE_FAILED';
        if (!await auditAiFailure(req, { action: 'AI_ALLOWANCE_SAVE', companyId: req.body.companyId }, code)) { auditUnavailable(res); return; }
        res.status(code === 'AI_ALLOWANCE_SAVE_FAILED' ? 500 : 400).json({ error: { code, message: 'AI allowance could not be saved.' } });
    }
});

export default router;
