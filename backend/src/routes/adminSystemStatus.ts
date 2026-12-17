/**
 * Platform "System status" (admin console). Read model of system_status_entries:
 * check names, levels, counters and timestamps only. No tenant name or id, no
 * e-mail address and no raw error message ever reaches this response; error
 * details stay on the audited "Error reports" page.
 */
import { Router, Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { AdminAuthLevel } from '@prisma/client';
import logger from '../config/logger';
import { requireAdminPermission } from '../middleware/adminAuthorization';
import { writeAdminAudit } from '../services/adminAuditService';
import { CHECK_KEYS } from '../services/systemStatusRegistry';
import { markSeen, readStatus } from '../services/systemStatusService';

const router = Router();

router.get('/', requireAdminPermission('security.read'), async (_req: Request, res: Response) => {
    try {
        res.json({ data: await readStatus() });
    } catch {
        res.status(500).json({ error: { code: 'SYSTEM_STATUS_QUERY_FAILED', message: 'System status could not be loaded.' } });
    }
});

router.post(
    '/seen',
    requireAdminPermission('security.read'),
    body('keys').optional().isArray({ max: 50 }),
    body('keys.*').optional().isString().custom((key: string) => CHECK_KEYS.has(key)),
    async (req: Request, res: Response) => {
        if (!validationResult(req).isEmpty()) {
            res.status(400).json({ error: { code: 'INVALID_SYSTEM_STATUS_REQUEST', message: 'System status request is invalid.' } });
            return;
        }
        const keys = Array.isArray(req.body?.keys) && req.body.keys.length ? (req.body.keys as string[]) : undefined;
        try {
            const changed = await markSeen(keys, req.adminUser!.id);
            // Same rule as the other operator reads: the audit row is awaited, a failed write is logged, not fatal.
            try {
                await writeAdminAudit({
                    actor: {
                        id: req.adminUser!.id, email: req.adminUser!.email, role: req.adminUser!.role,
                        authLevel: req.adminAuthLevel as AdminAuthLevel | undefined, ipAddress: req.ip, userAgent: req.get('user-agent'),
                    },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'SYSTEM_STATUS_SEEN',
                    request: { method: req.method, path: req.originalUrl || req.path, ipAddress: req.ip, userAgent: req.get('user-agent'), params: req.params, query: req.query },
                    target: { companyId: null, description: 'SYSTEM_STATUS_SEEN', metadata: { keys: keys ?? 'all', changed } },
                    result: { outcome: 'success' },
                });
            } catch (error) {
                logger.error('Admin system-status audit failed', { adminUserId: req.adminUser?.id, error: error instanceof Error ? error.message : String(error) });
            }
            res.status(204).send();
        } catch {
            res.status(500).json({ error: { code: 'SYSTEM_STATUS_UPDATE_FAILED', message: 'System status could not be updated.' } });
        }
    },
);

export default router;
