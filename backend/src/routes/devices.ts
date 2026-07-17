import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { body, param, validationResult } from 'express-validator';
import { LogAction, Prisma } from '@prisma/client';
import { authenticate } from '../middleware';
import { sendDeviceDeletionConfirmation } from '../services/emailService';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authService } from '../services/authService';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { HttpError } from '../utils/errors';

const router = Router();
const DEVICE_CONFIRMATION_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

const deviceConfirmationLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many device confirmation attempts. Please try again later.',
        },
    },
});

function exactBodyFields(allowedFields: readonly string[]) {
    return body().custom((value) => {
        if (value === undefined && allowedFields.length === 0) return true;
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('Request body must be an object');
        }
        if (Object.keys(value).some((field) => !allowedFields.includes(field))) {
            throw new Error('Request body contains unsupported fields');
        }
        return true;
    });
}

function rejectInvalidDeviceRequest(req: Request, res: Response): boolean {
    if (validationResult(req).isEmpty()) return false;
    res.status(400).json({
        error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
        },
    });
    return true;
}

function deviceRouteError(
    res: Response,
    error: unknown,
    fallbackCode: string,
    fallbackMessage: string,
): void {
    const trusted = error instanceof HttpError
        && Number.isInteger(error.statusCode)
        && error.statusCode >= 400
        && error.statusCode <= 599;
    if (trusted) {
        res.status(error.statusCode).json({
            error: { code: error.code, message: error.message },
        });
        return;
    }
    res.status(500).json({
        error: { code: fallbackCode, message: fallbackMessage },
    });
}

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
router.delete(
    '/:id',
    authenticate,
    param('id').isUUID(),
    exactBodyFields([]),
    async (req: Request, res: Response) => {
    if (rejectInvalidDeviceRequest(req, res)) return;
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const confirmToken = crypto.randomBytes(32).toString('hex');
        const confirmExpires = new Date(Date.now() + 60 * 60 * 1000);
        const requested = await db.$transaction(async (tx) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "device_sessions"
                WHERE "companyId" = ${req.user!.companyId}
                  AND "userId" = ${req.user!.id}
                  AND "id" = ${req.params.id}
                FOR UPDATE
            `);
            const session = await tx.deviceSession.findFirst({
                where: {
                    id: req.params.id,
                    userId: req.user!.id,
                    companyId: req.user!.companyId,
                    isActive: true,
                },
                select: {
                    id: true,
                    browser: true,
                    os: true,
                    deviceType: true,
                },
            });
            if (!session) return null;

            const confirmationStored = await tx.deviceSession.updateMany({
                where: {
                    id: session.id,
                    userId: req.user!.id,
                    companyId: req.user!.companyId,
                    isActive: true,
                },
                data: {
                    deleteConfirmToken: confirmToken,
                    deleteConfirmExpires: confirmExpires,
                },
            });
            if (confirmationStored.count !== 1) {
                throw new HttpError(
                    409,
                    'DEVICE_SESSION_CHANGED',
                    'Device session changed; retry the request',
                );
            }
            const user = await tx.user.findFirst({
                where: { id: req.user!.id, companyId: req.user!.companyId },
                select: { email: true, name: true },
            });
            if (!user) {
                throw new HttpError(409, 'DEVICE_OWNER_UNAVAILABLE', 'Device owner is unavailable');
            }
            await tx.activityLog.create({
                data: {
                    userId: req.user!.id,
                    action: LogAction.UPDATE,
                    entityType: 'DeviceSession',
                    entityId: session.id,
                    description: 'DEVICE_REMOVAL_CONFIRMATION_REQUESTED',
                    companyId: req.user!.companyId,
                    ipAddress: req.ip,
                    eventCode: 'DEVICE_REMOVAL_CONFIRMATION_REQUESTED',
                    category: 'USER_SESSION',
                    requestId: req.requestId,
                    outcome: 'REQUESTED',
                    metadata: {
                        securityEvent: true,
                        actorUserId: req.user!.id,
                        targetUserId: req.user!.id,
                        deviceSessionId: session.id,
                    },
                },
            });
            return { session, user };
        });

        if (!requested) {
            res.status(404).json({
                error: { code: 'DEVICE_SESSION_NOT_FOUND', message: 'Device session not found' },
            });
            return;
        }

        let delivered = false;
        try {
            delivered = await sendDeviceDeletionConfirmation(
                requested.user.email,
                {
                    browser: requested.session.browser || undefined,
                    os: requested.session.os || undefined,
                    deviceType: requested.session.deviceType,
                },
                confirmToken,
                requested.user.name,
            );
        } catch {
            delivered = false;
        }

        await db.activityLog.create({
            data: {
                userId: req.user!.id,
                action: LogAction.UPDATE,
                entityType: 'DeviceSession',
                entityId: requested.session.id,
                description: delivered
                    ? 'DEVICE_REMOVAL_CONFIRMATION_DELIVERY_ACCEPTED'
                    : 'DEVICE_REMOVAL_CONFIRMATION_DELIVERY_FAILED',
                companyId: req.user!.companyId,
                ipAddress: req.ip,
                eventCode: delivered
                    ? 'DEVICE_REMOVAL_CONFIRMATION_DELIVERY_ACCEPTED'
                    : 'DEVICE_REMOVAL_CONFIRMATION_DELIVERY_FAILED',
                category: 'USER_SESSION',
                requestId: req.requestId,
                outcome: delivered ? 'SUCCESS' : 'FAILED',
                metadata: {
                    securityEvent: true,
                    actorUserId: req.user!.id,
                    targetUserId: req.user!.id,
                    deviceSessionId: requested.session.id,
                },
            },
        });
        if (!delivered) {
            throw new HttpError(
                503,
                'DEVICE_REMOVAL_CONFIRMATION_DELIVERY_FAILED',
                'Device removal confirmation could not be delivered',
            );
        }

        res.json({
            success: true,
            message: 'Confirmation email sent. Check your inbox to confirm device removal.'
        });
    } catch (error: unknown) {
        logger.error('Error requesting device deletion', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        deviceRouteError(
            res,
            error,
            'DEVICE_REMOVAL_REQUEST_FAILED',
            'Failed to request device removal',
        );
    }
    },
);

// ============================================
// CONFIRM DEVICE DELETION — validates token, removes device
// ============================================
router.post('/confirm-delete',
    deviceConfirmationLimiter,
    exactBodyFields(['token']),
    body('token').isString().bail().matches(DEVICE_CONFIRMATION_TOKEN_PATTERN),
    async (req: Request, res: Response) => {
        if (rejectInvalidDeviceRequest(req, res)) return;
        try {
            const { token } = req.body;
            const removed = await authService.confirmDeviceSessionRemoval(token, {
                ipAddress: req.ip,
                requestId: req.requestId,
            });
            if (!removed) {
                res.status(400).json({
                    error: {
                        code: 'INVALID_CONFIRMATION_TOKEN',
                        message: 'Invalid or expired confirmation token',
                    },
                });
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
        } catch (error: unknown) {
            logger.error('Error confirming device deletion', {
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            deviceRouteError(
                res,
                error,
                'DEVICE_REMOVAL_CONFIRMATION_FAILED',
                'Failed to remove device',
            );
        }
    }
);

// ============================================
// FORCE REMOVE DEVICE (skip email confirmation) — for admins or immediate removal
// ============================================
router.post(
    '/:id/force-remove',
    authenticate,
    param('id').isUUID(),
    exactBodyFields([]),
    async (req: Request, res: Response) => {
    if (rejectInvalidDeviceRequest(req, res)) return;
    try {
        const removed = await authService.removeDeviceSession(
            req.user!.companyId,
            req.user!.id,
            req.params.id,
            {
                actorUserId: req.user!.id,
                ipAddress: req.ip,
                requestId: req.requestId,
            },
        );
        if (!removed) {
            res.status(404).json({
                error: { code: 'DEVICE_SESSION_NOT_FOUND', message: 'Device session not found' },
            });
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
    } catch (error: unknown) {
        logger.error('Error force removing device', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        deviceRouteError(
            res,
            error,
            'DEVICE_REMOVAL_FAILED',
            'Failed to remove device',
        );
    }
    },
);

export default router;
