import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { buildErrorResponse } from '../utils/errors';
import { getSubscriptionSummary } from '../services/subscriptionLifecycleService';
import { measureSubscriptionUsage } from '../services/subscriptionUsageService';

const router = Router();

router.use(authenticate, requireRole(UserRole.ADMIN));

router.get('/usage', async (req, res) => {
    const companyId = req.user?.companyId;
    if (!companyId) {
        res.status(401).json(buildErrorResponse('UNAUTHORIZED', 'Authentication required.'));
        return;
    }
    try {
        const data = await measureSubscriptionUsage(companyId);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({ success: true, data });
    } catch {
        res.status(500).json(buildErrorResponse('SUBSCRIPTION_USAGE_FAILED', 'Subscription usage could not be loaded.'));
    }
});

router.get('/', async (req, res) => {
    const companyId = req.user?.companyId;
    if (!companyId) {
        res.status(401).json(buildErrorResponse('UNAUTHORIZED', 'Authentication required.'));
        return;
    }
    try {
        const data = await getSubscriptionSummary(companyId);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json({ success: true, data });
    } catch {
        res.status(500).json(buildErrorResponse('SUBSCRIPTION_SUMMARY_FAILED', 'Subscription details could not be loaded.'));
    }
});

export default router;
