import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AdminAuthLevel } from '@prisma/client';
import { body, param, validationResult } from 'express-validator';
import { config } from '../config';
import { prisma } from '../config/database';
import { authenticateAdmin, requireAdminStepUp } from '../middleware/auth';
import { verifyTurnstile } from '../services/turnstileService';
import {
    createAdminSession,
    revokeAllAdminSessions,
    revokeSession,
    rotateRefreshToken,
} from '../services/adminSessionService';
import {
    createAdminAuthenticationChallenge,
    createAdminPasskeyRegistrationOptions,
    verifyAdminAuthentication,
    verifyAdminPasskeyRegistration,
} from '../services/adminPasskeyService';
import {
    checkAdminLoginLimit,
    clearAdminLoginFailures,
    recordAdminLoginFailure,
} from '../services/adminRateLimitService';
import logger from '../config/logger';
import { writeAdminAudit, type AdminAuditAction, type AdminAuditInput } from '../services/adminAuditService';

const router = Router();
const ACCESS_COOKIE = 'admin_access_token';
const REFRESH_COOKIE = 'admin_refresh_token';
const SESSION_COOKIE = 'admin_session_id';
// Covers both /api/auth/admin and /api/v1/auth/admin refresh contracts. The
// backend never treats these cookies as tenant-user credentials.
const ADMIN_COOKIE_PATH = '/api';

function publicAdmin(admin: { id: string; email: string; name: string; role: string }) {
    return { id: admin.id, email: admin.email, name: admin.name, role: admin.role, type: 'admin' as const };
}

function cookieOptions(maxAge?: number) {
    return {
        httpOnly: true,
        secure: config.nodeEnv === 'production',
        sameSite: 'strict' as const,
        path: ADMIN_COOKIE_PATH,
        ...(maxAge === undefined ? {} : { maxAge }),
    };
}

function setSessionCookies(res: Response, sessionId: string, refreshToken: string): void {
    res.cookie(REFRESH_COOKIE, refreshToken, cookieOptions(8 * 60 * 60_000));
    res.cookie(SESSION_COOKIE, sessionId, cookieOptions(8 * 60 * 60_000));
}

function setAccessCookie(res: Response, accessToken: string): void {
    res.cookie(ACCESS_COOKIE, accessToken, cookieOptions(5 * 60_000));
}

function clearSessionCookies(res: Response): void {
    res.clearCookie(ACCESS_COOKIE, cookieOptions());
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
    res.clearCookie(SESSION_COOKIE, cookieOptions());
}

export function issueAdminAccessToken(admin: {
    id: string;
    email: string;
    role: string;
    securityVersion: number;
}, session: { id: string; authLevel: AdminAuthLevel }): string {
    if (!config.adminJwtSecret) throw new Error('ADMIN_JWT_SECRET is required');
    return jwt.sign({
        adminId: admin.id,
        email: admin.email,
        role: admin.role,
        type: 'admin',
        sid: session.id,
        jti: crypto.randomUUID(),
        authLevel: session.authLevel,
        securityVersion: admin.securityVersion,
    }, config.adminJwtSecret, {
        algorithm: 'HS256',
        expiresIn: '5m',
        issuer: 'neryth-admin',
        audience: 'neryth-admin-api',
    });
}

function requestIp(req: Request): string {
    return req.ip || req.socket.remoteAddress || 'unknown';
}

function requestUserAgent(req: Request): string | null {
    return typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 512) : null;
}

function adminAuditInput(
    req: Request,
    adminUserId: string,
    action: AdminAuditAction,
    sessionId?: string | null,
    status: 'committed' | 'attempted' = 'committed',
): AdminAuditInput {
    return {
        actor: { id: adminUserId },
        sessionId,
        requestId: req.requestId,
        action,
        request: { method: req.method },
        result: { status },
    };
}

router.post('/admin/login',
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 12 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Email and password are required.' } });
                return;
            }
            if (config.nodeEnv === 'production' && !req.isAdminDomain) {
                res.status(403).json({ success: false, error: { code: 'ADMIN_DOMAIN_REQUIRED', message: 'Admin login is only available on the admin domain.' } });
                return;
            }

            const email = String(req.body.email).toLowerCase();
            const ipAddress = requestIp(req);
            const limit = checkAdminLoginLimit(email, ipAddress);
            if (!limit.allowed) {
                res.status(429).json({ success: false, error: { code: 'ADMIN_LOGIN_RATE_LIMITED', message: 'Too many login attempts.' }, retryAfterMs: limit.retryAfterMs });
                return;
            }

            const turnstile = await verifyTurnstile(req.body.turnstileToken, ipAddress, 'admin-login');
            if (!turnstile.success) {
                recordAdminLoginFailure(email, ipAddress);
                res.status(401).json({ success: false, error: { code: 'TURNSTILE_FAILED', message: 'Bot verification failed.' } });
                return;
            }

            const admin = await prisma.adminUser.findUnique({ where: { email } });
            if (!admin || !admin.isActive || !(await bcrypt.compare(String(req.body.password), admin.passwordHash))) {
                recordAdminLoginFailure(email, ipAddress);
                res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' } });
                return;
            }

            // A brand-new admin cannot complete WebAuthn until a first passkey
            // exists. In observe mode, issue a recovery-scoped bootstrap
            // session so the admin can reach only the security surface and
            // register that first passkey. Required mode remains fail-closed.
            const passkeyCount = await prisma.adminWebAuthnCredential.count({ where: { adminUserId: admin.id } });
            if (passkeyCount === 0 && process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE !== 'required') {
                const bootstrap = await prisma.$transaction(async (tx) => {
                    const created = await createAdminSession({
                        adminUserId: admin.id,
                        authLevel: AdminAuthLevel.RECOVERY,
                        userAgent: requestUserAgent(req),
                        ipAddress,
                    }, tx);
                    await writeAdminAudit(
                        adminAuditInput(req, admin.id, 'ADMIN_LOGIN_SUCCEEDED', created.session.id),
                        tx,
                    );
                    return created;
                });
                setSessionCookies(res, bootstrap.session.id, bootstrap.refreshToken);
                setAccessCookie(res, issueAdminAccessToken(admin, bootstrap.session));
                clearAdminLoginFailures(email, ipAddress);
                res.json({
                    success: true,
                    data: {
                        recoveryRestricted: true,
                        bootstrapPasskeyRequired: true,
                        user: publicAdmin(admin),
                    },
                });
                return;
            }

            const challenge = await createAdminAuthenticationChallenge(
                admin.id,
                () => writeAdminAudit(adminAuditInput(
                    req,
                    admin.id,
                    'ADMIN_LOGIN_CHALLENGE_REQUESTED',
                    undefined,
                    'attempted',
                )),
            );
            clearAdminLoginFailures(email, ipAddress);
            res.json({ success: true, data: { loginId: challenge.loginId, options: challenge.options, requiresPasskey: true, user: publicAdmin(admin) } });
        } catch (error) {
            if (error instanceof Error && error.message === 'ADMIN_PASSKEY_NOT_ENROLLED') {
                res.status(409).json({ success: false, error: { code: 'ADMIN_PASSKEY_NOT_ENROLLED', message: 'A passkey must be enrolled before admin login.' } });
                return;
            }
            logger.error('Admin password step failed', { error: error instanceof Error ? error.message : 'unknown' });
            res.status(500).json({ success: false, error: { code: 'ADMIN_LOGIN_FAILED', message: 'Admin login failed.' } });
        }
    },
);

router.post(
    '/admin/login/passkey/verify',
    body('loginId').isUUID(),
    body('response').isObject(),
    async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A login challenge and passkey response are required.' } });
            return;
        }
        const authenticated = await prisma.$transaction(async (tx) => {
            const result = await verifyAdminAuthentication(req.body.loginId, req.body.response, tx);
            const admin = await tx.adminUser.findUnique({ where: { id: result.adminUserId } });
            if (!admin || !admin.isActive) return null;
            const created = await createAdminSession({
                adminUserId: admin.id,
                authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
                userAgent: requestUserAgent(req),
                ipAddress: requestIp(req),
                stepUpAt: new Date(),
            }, tx);
            await writeAdminAudit(
                adminAuditInput(req, admin.id, 'ADMIN_LOGIN_SUCCEEDED', created.session.id),
                tx,
            );
            return { admin, created };
        });
        if (!authenticated) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_INACTIVE', message: 'Admin account is inactive.' } });
            return;
        }
        const { admin, created } = authenticated;
        setSessionCookies(res, created.session.id, created.refreshToken);
        setAccessCookie(res, issueAdminAccessToken(admin, created.session));
        res.json({ success: true, data: { user: publicAdmin(admin) } });
    } catch (error) {
        logger.warn('Admin passkey verification failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(401).json({ success: false, error: { code: 'ADMIN_WEBAUTHN_FAILED', message: 'Passkey verification failed.' } });
    }
    },
);

router.post('/admin/login/recovery',
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 12 }),
    body('recoveryCode').isLength({ min: 8, max: 32 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Recovery input is invalid.' } }); return; }
            const email = String(req.body.email).toLowerCase();
            const ipAddress = requestIp(req);
            const limit = checkAdminLoginLimit(email, ipAddress);
            if (!limit.allowed) {
                res.status(429).json({ success: false, error: { code: 'ADMIN_LOGIN_RATE_LIMITED', message: 'Too many login attempts.' }, retryAfterMs: limit.retryAfterMs });
                return;
            }
            const turnstile = await verifyTurnstile(req.body.turnstileToken, ipAddress, 'admin-login');
            if (!turnstile.success) {
                recordAdminLoginFailure(email, ipAddress);
                res.status(401).json({ success: false, error: { code: 'TURNSTILE_FAILED', message: 'Bot verification failed.' } });
                return;
            }
            const admin = await prisma.adminUser.findUnique({ where: { email }, include: { recoveryCodes: { where: { usedAt: null } } } });
            if (!admin || !admin.isActive || !(await bcrypt.compare(String(req.body.password), admin.passwordHash))) {
                recordAdminLoginFailure(email, ipAddress);
                res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' } }); return;
            }
            const matching = await Promise.all(admin.recoveryCodes.map(async (code) => ({ code, valid: await bcrypt.compare(String(req.body.recoveryCode), code.codeHash) })));
            const candidate = matching.find((entry) => entry.valid)?.code;
            if (!candidate) {
                recordAdminLoginFailure(email, ipAddress);
                res.status(401).json({ success: false, error: { code: 'RECOVERY_CODE_INVALID', message: 'Recovery code is invalid or already used.' } });
                return;
            }
            const created = await prisma.$transaction(async (tx) => {
                const consumed = await tx.adminRecoveryCode.updateMany({
                    where: { id: candidate.id, adminUserId: admin.id, usedAt: null },
                    data: { usedAt: new Date() },
                });
                if (consumed.count !== 1) return null;
                const session = await createAdminSession({
                    adminUserId: admin.id,
                    authLevel: AdminAuthLevel.RECOVERY,
                    userAgent: requestUserAgent(req),
                    ipAddress,
                }, tx);
                await writeAdminAudit(
                    adminAuditInput(req, admin.id, 'ADMIN_RECOVERY_LOGIN_SUCCEEDED', session.session.id),
                    tx,
                );
                return session;
            });
            if (!created) {
                recordAdminLoginFailure(email, ipAddress);
                res.status(401).json({ success: false, error: { code: 'RECOVERY_CODE_REUSED', message: 'Recovery code is invalid or already used.' } });
                return;
            }
            clearAdminLoginFailures(email, ipAddress);
            setSessionCookies(res, created.session.id, created.refreshToken);
            setAccessCookie(res, issueAdminAccessToken(admin, created.session));
            res.json({ success: true, data: { recoveryRestricted: true, user: publicAdmin(admin) } });
        } catch (error) {
            logger.warn('Admin recovery login failed', { reason: error instanceof Error ? error.message : 'unknown' });
            res.status(401).json({ success: false, error: { code: 'RECOVERY_LOGIN_FAILED', message: 'Recovery login failed.' } });
        }
    },
);

router.post(
    '/admin/session/refresh',
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Request body must be empty.' } });
        return;
    }
    const sessionId = req.cookies?.[SESSION_COOKIE];
    const refreshToken = req.cookies?.[REFRESH_COOKIE];
    if (!sessionId || !refreshToken) { res.status(401).json({ success: false, error: { code: 'ADMIN_SESSION_REQUIRED', message: 'Admin session is required.' } }); return; }
    try {
        const result = await rotateRefreshToken(sessionId, refreshToken, {
            userAgent: requestUserAgent(req),
            ipAddress: requestIp(req),
            audit: { requestId: req.requestId, requestMethod: req.method },
        });
        if (!result.rotated && result.reason === 'concurrent_refresh') {
            res.status(409).json({
                success: false,
                error: {
                    code: 'ADMIN_REFRESH_CONFLICT',
                    message: 'Another admin session refresh completed. Retry with the current cookie.',
                },
            });
            return;
        }
        if (!result.rotated) { clearSessionCookies(res); res.status(401).json({ success: false, error: { code: result.reason.toUpperCase(), message: 'Admin session refresh failed.' } }); return; }
        const admin = await prisma.adminUser.findUnique({ where: { id: result.session.adminUserId } });
        if (!admin || !admin.isActive) { clearSessionCookies(res); res.status(401).json({ success: false, error: { code: 'ADMIN_INACTIVE', message: 'Admin account is inactive.' } }); return; }
        setSessionCookies(res, result.session.id, result.refreshToken);
        setAccessCookie(res, issueAdminAccessToken(admin, result.session));
        res.json({ success: true, data: { user: publicAdmin(admin) } });
    } catch (error) {
        logger.warn('Admin session refresh failed', { reason: error instanceof Error ? error.message : 'unknown' });
        clearSessionCookies(res); res.status(401).json({ success: false, error: { code: 'ADMIN_REFRESH_FAILED', message: 'Admin session refresh failed.' } });
    }
    },
);

router.post(
    '/admin/session/step-up/options',
    authenticateAdmin,
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Request body must be empty.' } });
        return;
    }
    if (!req.adminUser || !req.adminSessionId || req.adminAuthLevel === AdminAuthLevel.RECOVERY) {
        res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'A passkey-backed admin session is required.' } });
        return;
    }
    try {
        await writeAdminAudit(adminAuditInput(
            req,
            req.adminUser.id,
            'ADMIN_STEP_UP_CHALLENGE_REQUESTED',
            req.adminSessionId,
            'attempted',
        ));
        const options = await createAdminAuthenticationChallenge(
            req.adminUser.id,
            async () => undefined,
        );
        res.json({ success: true, data: options });
    } catch (error) {
        logger.warn('Admin step-up options failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(400).json({ success: false, error: { code: 'ADMIN_STEP_UP_OPTIONS_FAILED', message: 'Passkey step-up could not be started.' } });
    }
    },
);

router.post(
    '/admin/session/step-up/verify',
    authenticateAdmin,
    body('loginId').isUUID(),
    body('response').isObject(),
    async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId || req.adminAuthLevel === AdminAuthLevel.RECOVERY) {
        res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'A passkey-backed admin session is required.' } });
        return;
    }
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A step-up challenge and passkey response are required.' } });
        return;
    }
    try {
        const stepUpAt = new Date();
        const elevated = await prisma.$transaction(async (tx) => {
            const result = await verifyAdminAuthentication(req.body.loginId, req.body.response, tx);
            if (result.adminUserId !== req.adminUser!.id) return null;
            const updated = await tx.adminSession.updateMany({
                where: { id: req.adminSessionId, adminUserId: req.adminUser!.id, revokedAt: null },
                data: { stepUpAt },
            });
            if (updated.count !== 1) return null;
            const admin = await tx.adminUser.findUnique({ where: { id: req.adminUser!.id } });
            if (!admin || !admin.isActive) return null;
            const session = await tx.adminSession.findUnique({ where: { id: req.adminSessionId } });
            if (!session) return null;
            await writeAdminAudit(
                adminAuditInput(req, admin.id, 'ADMIN_STEP_UP_SUCCEEDED', session.id),
                tx,
            );
            return { admin, session };
        });
        if (!elevated) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_SESSION_REQUIRED', message: 'Admin session is no longer active.' } });
            return;
        }
        setAccessCookie(res, issueAdminAccessToken(elevated.admin, elevated.session));
        res.json({ success: true, data: { stepUpAt } });
    } catch (error) {
        logger.warn('Admin step-up verification failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(401).json({ success: false, error: { code: 'ADMIN_STEP_UP_INVALID', message: 'Passkey step-up failed.' } });
    }
    },
);

router.post(
    '/admin/session/logout',
    authenticateAdmin,
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Request body must be empty.' } });
        return;
    }
    if (!req.adminSessionId || !req.adminUser?.id) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    await prisma.$transaction(async (tx) => {
        const revoked = await revokeSession(req.adminSessionId!, 'manual_logout', new Date(), tx);
        if (!revoked) throw new Error('Admin session disappeared before logout commit.');
        await writeAdminAudit(
            adminAuditInput(req, req.adminUser!.id, 'ADMIN_SESSION_REVOKED', revoked.id),
            tx,
        );
    });
    clearSessionCookies(res); res.json({ success: true, data: { loggedOut: true } });
    },
);

router.post(
    '/admin/session/logout-all',
    authenticateAdmin,
    requireAdminStepUp,
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Request body must be empty.' } });
        return;
    }
    if (req.adminUser?.id) {
        await prisma.$transaction(async (tx) => {
            await revokeAllAdminSessions(req.adminUser!.id, 'manual_logout_all', new Date(), tx);
            await writeAdminAudit(
                adminAuditInput(req, req.adminUser!.id, 'ADMIN_ALL_SESSIONS_REVOKED', req.adminSessionId),
                tx,
            );
        });
    }
    clearSessionCookies(res); res.json({ success: true, data: { loggedOut: true } });
    },
);

router.get('/admin/me', authenticateAdmin, async (req: Request, res: Response) => {
    res.json({ success: true, data: { user: req.adminUser, authLevel: req.adminAuthLevel, sessionId: req.adminSessionId } });
});

router.get('/admin/passkeys', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }

    const [credentials, recoveryCodes] = await Promise.all([
        prisma.adminWebAuthnCredential.findMany({
            where: { adminUserId: req.adminUser.id },
            select: {
                credentialId: true,
                name: true,
                deviceType: true,
                backedUp: true,
                transports: true,
                createdAt: true,
                lastUsedAt: true,
            },
            orderBy: { createdAt: 'asc' },
        }),
        prisma.adminRecoveryCode.findMany({
            where: { adminUserId: req.adminUser.id },
            select: { usedAt: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
        }),
    ]);

    res.json({
        success: true,
        data: {
            passkeys: credentials.map((credential) => ({
                credentialId: credential.credentialId.toString('base64url'),
                name: credential.name,
                deviceType: credential.deviceType,
                backedUp: credential.backedUp,
                transports: credential.transports,
                createdAt: credential.createdAt,
                lastUsedAt: credential.lastUsedAt,
            })),
            recovery: {
                hasCodes: recoveryCodes.length > 0,
                remainingCodes: recoveryCodes.filter((code) => !code.usedAt).length,
                totalCodes: recoveryCodes.length,
                lastRegeneratedAt: recoveryCodes[0]?.createdAt ?? null,
                status: recoveryCodes.length > 0 ? 'ready' : 'missing',
            },
            enforcementMode: process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE === 'required' ? 'required' : 'observe',
        },
    });
});

router.get('/admin/sessions', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }

    const sessions = await prisma.adminSession.findMany({
        where: { adminUserId: req.adminUser.id, revokedAt: null },
        select: {
            id: true,
            authLevel: true,
            userAgent: true,
            ipHash: true,
            createdAt: true,
            lastSeenAt: true,
            idleExpiresAt: true,
            absoluteExpiresAt: true,
            revokedAt: true,
            stepUpAt: true,
        },
        orderBy: { lastSeenAt: 'desc' },
    });

    res.json({
        success: true,
        data: {
            sessions: sessions.map((session) => ({ ...session, current: session.id === req.adminSessionId })),
        },
    });
});

router.delete(
    '/admin/sessions/:sessionId',
    authenticateAdmin,
    requireAdminStepUp,
    param('sessionId').isUUID(),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Session identifier is invalid.' } });
        return;
    }
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    const session = await prisma.adminSession.findFirst({
        where: { id: req.params.sessionId, adminUserId: req.adminUser.id, revokedAt: null },
        select: { id: true },
    });
    if (!session) {
        res.status(404).json({ success: false, error: { code: 'ADMIN_SESSION_NOT_FOUND', message: 'Admin session not found.' } });
        return;
    }
    await prisma.$transaction(async (tx) => {
        await revokeSession(session.id, 'user_revocation', new Date(), tx);
        await writeAdminAudit(
            adminAuditInput(req, req.adminUser!.id, 'ADMIN_SESSION_REVOKED', session.id),
            tx,
        );
    });
    res.json({ success: true, data: { revoked: true, current: session.id === req.adminSessionId } });
    },
);

router.post(
    '/admin/passkeys/options',
    authenticateAdmin,
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Request body must be empty.' } });
        return;
    }
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    try {
        await writeAdminAudit(adminAuditInput(
            req,
            req.adminUser.id,
            'ADMIN_PASSKEY_REGISTRATION_REQUESTED',
            req.adminSessionId,
            'attempted',
        ));
        const options = await createAdminPasskeyRegistrationOptions(
            req.adminUser,
            req.adminSessionId,
            async () => undefined,
        );
        res.json({ success: true, data: options });
    } catch (error) {
        logger.warn('Admin passkey registration options failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(400).json({ success: false, error: { code: 'ADMIN_PASSKEY_OPTIONS_FAILED', message: 'Passkey enrollment could not be started.' } });
    }
    },
);

router.post(
    '/admin/passkeys/verify',
    authenticateAdmin,
    body('loginId').isUUID(),
    body('response').isObject(),
    body('name').optional().isString().isLength({ min: 1, max: 120 }),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Passkey enrollment input is invalid.' } });
        return;
    }
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    try {
        const enrolled = await prisma.$transaction(async (tx) => {
            await verifyAdminPasskeyRegistration(
                req.body.loginId,
                req.adminSessionId!,
                req.body.response,
                req.body.name || 'Admin passkey',
                tx,
            );
            const session = await tx.adminSession.update({
                where: { id: req.adminSessionId },
                data: { authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN, stepUpAt: new Date() },
            });
            const admin = await tx.adminUser.findUnique({ where: { id: req.adminUser!.id } });
            if (!admin || !admin.isActive) return null;
            await writeAdminAudit(
                adminAuditInput(req, admin.id, 'ADMIN_PASSKEY_ENROLLED', session.id),
                tx,
            );
            return { admin, session };
        });
        if (!enrolled) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_INACTIVE', message: 'Admin account is inactive.' } });
            return;
        }
        setAccessCookie(res, issueAdminAccessToken(enrolled.admin, enrolled.session));
        res.json({ success: true, data: { recoveryRestricted: false } });
    } catch (error) {
        logger.warn('Admin passkey enrollment failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(401).json({ success: false, error: { code: 'ADMIN_PASSKEY_ENROLLMENT_FAILED', message: 'Passkey enrollment failed.' } });
    }
    },
);

router.delete(
    '/admin/passkeys/:credentialId',
    authenticateAdmin,
    requireAdminStepUp,
    param('credentialId').isString().isLength({ min: 1, max: 2048 }).matches(/^[A-Za-z0-9_-]+$/),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Passkey identifier is invalid.' } });
        return;
    }
    if (!req.adminUser) { res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } }); return; }
    const credentialId = Buffer.from(req.params.credentialId, 'base64url');
    const deleted = await prisma.$transaction(async (tx) => {
        const result = await tx.adminWebAuthnCredential.deleteMany({
            where: { credentialId, adminUserId: req.adminUser!.id },
        });
        if (result.count !== 1) return result;
        await writeAdminAudit(
            adminAuditInput(req, req.adminUser!.id, 'ADMIN_PASSKEY_DELETED', req.adminSessionId),
            tx,
        );
        return result;
    });
    if (deleted.count !== 1) { res.status(404).json({ success: false, error: { code: 'ADMIN_PASSKEY_NOT_FOUND', message: 'Passkey not found.' } }); return; }
    res.json({ success: true, data: { deleted: true } });
    },
);

router.post(
    '/admin/recovery-codes/regenerate',
    authenticateAdmin,
    requireAdminStepUp,
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Request body must be empty.' } });
        return;
    }
    const adminId = req.adminUser?.id;
    if (!adminId) { res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } }); return; }
    const codes = Array.from({ length: 10 }, () => crypto.randomBytes(6).toString('hex').toUpperCase());
    await prisma.$transaction(async (tx) => {
        await tx.adminRecoveryCode.deleteMany({ where: { adminUserId: adminId, usedAt: null } });
        await tx.adminRecoveryCode.createMany({ data: await Promise.all(codes.map(async (code) => ({ adminUserId: adminId, codeHash: await bcrypt.hash(code, 12) }))) });
        await writeAdminAudit(
            adminAuditInput(req, adminId, 'ADMIN_RECOVERY_CODES_REGENERATED', req.adminSessionId),
            tx,
        );
    });
    res.json({ success: true, data: { codes } });
    },
);

export default router;
