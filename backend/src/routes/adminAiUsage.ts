import { Router } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { requireAdminPermission, requireAdminStepUp } from '../middleware/adminAuthorization';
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
    try { res.status(201).json({ data: await saveAiQuota({ ...req.body, monthlyTokenLimit: req.body.monthlyTokenLimit === undefined ? undefined : Number(req.body.monthlyTokenLimit), monthlyCostLimitUsd: req.body.monthlyCostLimitUsd === undefined ? undefined : Number(req.body.monthlyCostLimitUsd), createdByAdminId: req.adminUser?.id }) }); }
    catch (error) { const code = error instanceof Error && /LIMIT|SCOPE|COMPANY|REQUIRED/.test(error.message) ? error.message : 'AI_QUOTA_SAVE_FAILED'; res.status(code === 'AI_QUOTA_SAVE_FAILED' ? 500 : 400).json({ error: { code, message: 'AI quota could not be saved.' } }); }
});

router.delete('/quotas/:id', requireAdminPermission('aiQuota.manage'), requireAdminStepUp(), param('id').isUUID(), async (req, res) => {
    if (invalid(req, res)) return;
    try { await deleteAiQuota(req.params.id); res.status(204).send(); } catch { res.status(404).json({ error: { code: 'AI_QUOTA_NOT_FOUND', message: 'AI quota not found.' } }); }
});

export default router;
