import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { authenticate } from '../middleware';
import { sendDeviceDeletionConfirmation } from '../services/emailService';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authService } from '../services/authService';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { safeEmailErrorMetadata } from '../utils/emailSafety';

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
        const db = getTenantPrisma(req.user!.companyId);
        const session = await db.deviceSession.findFirst({
            where: {
                id: req.params.id,
                userId: req.user!.id,
                companyId: req.user!.companyId,
                isActive: true
            }
        });

        if (!session) {
            res.status(404).json({ success: false, error: 'Device session not found' });
            return;
        }

        // Generate confirmation token
        const confirmToken = crypto.randomBytes(32).toString('hex');
        const confirmExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

        const confirmationStored = await db.deviceSession.updateMany({
            where: {
                id: session.id,
                userId: req.user!.id,
                companyId: req.user!.companyId,
                isActive: true,
            },
            data: {
                deleteConfirmToken: confirmToken,
                deleteConfirmExpires: confirmExpires
            }
        });
        if (confirmationStored.count !== 1) {
            res.status(409).json({ success: false, error: 'Device session changed; retry the request' });
            return;
        }

        // Get user info for email
        const user = await db.user.findFirst({
            where: { id: req.user!.id, companyId: req.user!.companyId },
            select: { email: true, name: true }
        });

        if (user) {
            sendDeviceDeletionConfirmation(
                user.email,
                { browser: session.browser || undefined, os: session.os || undefined, deviceType: session.deviceType },
                confirmToken,
                user.name
            ).catch((error) => logger.warn('Device deletion email submission failed', {
                userId: req.user!.id,
                companyId: req.user!.companyId,
                ...safeEmailErrorMetadata(error),
            }));
        }

        res.json({
            success: true,
            message: 'Confirmation email submission initiated. Delivery is not guaranteed.'
        });
    } catch (error) {
        logger.error('Error requesting device deletion', { error });
        res.status(500).json({ success: false, error: 'Failed to request device removal' });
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
                res.status(400).json({ success: false, error: 'Token is required' });
                return;
            }

            const removed = await authService.confirmDeviceSessionRemoval(token);
            if (!removed) {
                res.status(400).json({ success: false, error: 'Invalid or expired confirmation token' });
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
            res.status(500).json({ success: false, error: 'Failed to remove device' });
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
