import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { authenticate } from '../middleware';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authService } from '../services/authService';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { buildErrorResponse } from '../utils/errors';
import { SecurityEmailSuppressedError } from '../services/securityEventOutboxService';

const router = Router();

// ============================================
// LIST DEVICE SESSIONS — current user's active devices
// ============================================
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const sessions = await db.deviceSession.findMany({
            where: {
                userId: req.user!.id,
                companyId: req.user!.companyId,
                isActive: true,
            },
            select: {
                id: true,
                deviceName: true,
                deviceType: true,
                browser: true,
                os: true,
                ipAddress: true,
                lastIpAddress: true,
                lastActiveAt: true,
                createdAt: true
            },
            orderBy: { lastActiveAt: 'desc' }
        });

        // Mark current device
        const enriched = sessions.map(s => ({
            ...s,
            isCurrent: false // Will be determined by matching refresh token
        }));

        // Try to find which session belongs to the current refresh token
        const refreshToken = req.cookies?.refresh_token;
        if (refreshToken) {
            const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
            const storedToken = await db.refreshToken.findFirst({
                where: {
                    token: tokenHash,
                    userId: req.user!.id,
                    companyId: req.user!.companyId,
                },
                select: { id: true }
            });
            if (storedToken) {
                const currentSession = await db.deviceSession.findFirst({
                    where: {
                        refreshTokenId: storedToken.id,
                        userId: req.user!.id,
                        companyId: req.user!.companyId,
                        isActive: true,
                    },
                    select: { id: true }
                });
                if (currentSession) {
                    const idx = enriched.findIndex(s => s.id === currentSession.id);
                    if (idx !== -1) enriched[idx].isCurrent = true;
                }
            }
        }

        res.json({ success: true, data: enriched });
    } catch (error) {
        logger.error('Error fetching device sessions', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch devices' });
    }
});

// ============================================
// REQUEST DEVICE DELETION — sends confirmation email
// ============================================
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const queued = await authService.requestDeviceSessionRemoval(
            req.user!.companyId,
            req.user!.id,
            req.params.id,
        );
        if (!queued) {
            res.status(404).json(buildErrorResponse('DEVICE_SESSION_NOT_FOUND', 'Device session not found'));
            return;
        }
        res.status(202).json({
            success: true,
            message: 'Device removal confirmation queued.',
        });
    } catch (error) {
        if (error instanceof SecurityEmailSuppressedError) {
            res.status(409).json(buildErrorResponse(error.code, error.message));
            return;
        }
        logger.error('Error requesting device deletion', { error });
        res.status(500).json(buildErrorResponse('DEVICE_REMOVAL_REQUEST_FAILED', 'Failed to request device removal'));
    }
});

// ============================================
// CONFIRM DEVICE DELETION — validates token, removes device
// ============================================
router.post('/confirm-delete',
    async (req: Request, res: Response) => {
        try {
            const { token } = req.body;
            if (!token) {
                res.status(400).json(buildErrorResponse('DEVICE_CONFIRMATION_TOKEN_REQUIRED', 'Token is required'));
                return;
            }

            const removed = await authService.confirmDeviceSessionRemoval(token);
            if (!removed) {
                res.status(400).json(buildErrorResponse('DEVICE_CONFIRMATION_INVALID', 'Invalid or expired confirmation token'));
                return;
            }

            invalidateUserCache(removed.userId);
            disconnectPersonnelSockets(
                removed.companyId,
                [removed.userId],
                'device-session-removed',
            );

            logger.info('Device session removed', removed);

            res.json({ success: true, message: 'Device has been removed and logged out.' });
        } catch (error) {
            logger.error('Error confirming device deletion', { error });
            res.status(500).json(buildErrorResponse('DEVICE_REMOVAL_FAILED', 'Failed to remove device'));
        }
    }
);

// ============================================
// FORCE REMOVE DEVICE (skip email confirmation) — for admins or immediate removal
// ============================================
router.post('/:id/force-remove', authenticate, async (req: Request, res: Response) => {
    try {
        const removed = await authService.removeDeviceSession(
            req.user!.companyId,
            req.user!.id,
            req.params.id,
        );
        if (!removed) {
            res.status(404).json({ success: false, error: 'Device session not found' });
            return;
        }


        invalidateUserCache(req.user!.id);
        disconnectPersonnelSockets(
            req.user!.companyId,
            [req.user!.id],
            'device-session-removed',
        );

        logger.info('Device session force removed', {
            sessionId: req.params.id,
            userId: req.user!.id,
        });

        res.json({ success: true, message: 'Device removed successfully.' });
    } catch (error) {
        logger.error('Error force removing device', { error });
        res.status(500).json({ success: false, error: 'Failed to remove device' });
    }
});

export default router;
