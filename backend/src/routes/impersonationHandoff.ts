import { Router, Request, Response } from 'express';
import logger from '../config/logger';
import { buildErrorResponse } from '../utils/errors';
import { setActivityContext, writeActivityEvent } from '../services/activityEventService';
import {
    IMPERSONATION_TOKEN_TTL,
    ImpersonationHandoffUnavailableError,
    consumeImpersonationHandoff,
    signImpersonationToken,
} from '../services/impersonationHandoffService';

const router = Router();

// POST /api/auth/impersonation/exchange — tenant app trades a one-time admin handoff code for the impersonation token.
router.post('/exchange', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    // Tenant tokens must never be minted on the admin origin.
    if (req.isAdminDomain) {
        res.status(403).json(buildErrorResponse('IMPERSONATION_WRONG_HOST', 'Open the impersonation link in the tenant app.'));
        return;
    }
    try {
        const grant = await consumeImpersonationHandoff(req.body?.code);
        if (!grant) {
            res.status(401).json(buildErrorResponse('IMPERSONATION_HANDOFF_INVALID', 'This impersonation link is invalid, used or expired.'));
            return;
        }
        // On a tenant host the code is already spent, so a mismatch cannot be retried elsewhere.
        if (req.tenantId && req.tenantId !== grant.companyId) {
            res.status(403).json(buildErrorResponse('IMPERSONATION_TENANT_MISMATCH', 'This impersonation link belongs to another tenant.'));
            return;
        }
        // Support access starts here, when the one-time code is spent. The tenant sees that Neryth support
        // entered, as whom and when; the operator's identity, address and stated reason stay in the god log.
        setActivityContext(req, {
            eventCode: 'SUPPORT_ACCESS_STARTED', category: 'USER_SESSION', entityType: 'User',
            entityId: grant.user.id, entityLabel: grant.user.name,
            safeMetadata: { targetRole: grant.user.role },
        });
        void writeActivityEvent(req, 'SUCCESS', { id: null, name: 'Neryth support', companyId: grant.companyId });
        res.json({
            success: true,
            data: {
                token: signImpersonationToken(grant),
                user: grant.user,
                companyName: grant.companyName,
                expiresIn: IMPERSONATION_TOKEN_TTL,
            },
        });
    } catch (error) {
        if (error instanceof ImpersonationHandoffUnavailableError) {
            res.status(503).json(buildErrorResponse('IMPERSONATION_HANDOFF_UNAVAILABLE', 'Impersonation is temporarily unavailable.'));
            return;
        }
        logger.error('Impersonation handoff exchange failed', { error: error instanceof Error ? error.message : 'unknown' });
        res.status(500).json(buildErrorResponse('IMPERSONATION_HANDOFF_FAILED', 'Impersonation could not be started.'));
    }
});

export default router;
