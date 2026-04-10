import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { prisma } from '../config/database';
import { authenticate } from '../middleware';
import { sendDeviceDeletionConfirmation } from '../services/emailService';
import logger from '../config/logger';

const router = Router();

// ============================================
// LIST DEVICE SESSIONS — current user's active devices
// ============================================
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const sessions = await prisma.deviceSession.findMany({
            where: { userId: req.user!.id, isActive: true },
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
        const currentUA = req.headers['user-agent'] || '';
        const enriched = sessions.map(s => ({
            ...s,
            isCurrent: false // Will be determined by matching refresh token
        }));

        // Try to find which session belongs to the current refresh token
        const refreshToken = req.cookies?.refresh_token;
        if (refreshToken) {
            const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
            const storedToken = await prisma.refreshToken.findUnique({
                where: { token: tokenHash },
                select: { id: true }
            });
            if (storedToken) {
                const currentSession = await prisma.deviceSession.findUnique({
                    where: { refreshTokenId: storedToken.id },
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
        const session = await prisma.deviceSession.findFirst({
            where: {
                id: req.params.id,
                userId: req.user!.id,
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

        await prisma.deviceSession.update({
            where: { id: session.id },
            data: {
                deleteConfirmToken: confirmToken,
                deleteConfirmExpires: confirmExpires
            }
        });

        // Get user info for email
        const user = await prisma.user.findUnique({
            where: { id: req.user!.id },
            select: { email: true, name: true }
        });

        if (user) {
            sendDeviceDeletionConfirmation(
                user.email,
                { browser: session.browser || undefined, os: session.os || undefined, deviceType: session.deviceType },
                confirmToken,
                user.name
            ).catch((err) => logger.warn('Device deletion email failed', { error: err?.message }));
        }

        res.json({
            success: true,
            message: 'Confirmation email sent. Check your inbox to confirm device removal.'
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

            const session = await prisma.deviceSession.findFirst({
                where: {
                    deleteConfirmToken: token,
                    deleteConfirmExpires: { gt: new Date() },
                    isActive: true
                }
            });

            if (!session) {
                res.status(400).json({ success: false, error: 'Invalid or expired confirmation token' });
                return;
            }

            // Revoke the associated refresh token
            if (session.refreshTokenId) {
                await prisma.refreshToken.updateMany({
                    where: { id: session.refreshTokenId, revokedAt: null },
                    data: { revokedAt: new Date() }
                });
            }

            // Deactivate the device session
            await prisma.deviceSession.update({
                where: { id: session.id },
                data: {
                    isActive: false,
                    deleteConfirmToken: null,
                    deleteConfirmExpires: null
                }
            });

            logger.info('Device session removed', { sessionId: session.id, userId: session.userId });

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
        const session = await prisma.deviceSession.findFirst({
            where: {
                id: req.params.id,
                userId: req.user!.id,
                isActive: true
            }
        });

        if (!session) {
            res.status(404).json({ success: false, error: 'Device session not found' });
            return;
        }

        // Revoke the associated refresh token
        if (session.refreshTokenId) {
            await prisma.refreshToken.updateMany({
                where: { id: session.refreshTokenId, revokedAt: null },
                data: { revokedAt: new Date() }
            });
        }

        // Deactivate the device session
        await prisma.deviceSession.update({
            where: { id: session.id },
            data: { isActive: false }
        });

        logger.info('Device session force removed', { sessionId: session.id, userId: session.userId });

        res.json({ success: true, message: 'Device removed successfully.' });
    } catch (error) {
        logger.error('Error force removing device', { error });
        res.status(500).json({ success: false, error: 'Failed to remove device' });
    }
});

export default router;
