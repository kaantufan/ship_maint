import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AdminAuthLevel } from '@prisma/client';
import { body, validationResult } from 'express-validator';
import { config } from '../config';
import { prisma } from '../config/database';
import { authenticateAdmin } from '../middleware/auth';
import { requireAuditedAdminStepUp } from '../middleware/adminAuthorization';
import { verifyTurnstile } from '../services/turnstileService';
import {
    createAdminSession,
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
import {
    AdminAuditPersistenceError,
    auditAdminMutation as auditAdminSecurityMutation,
    auditAdminMutationFailure as auditAdminSecurityFailure,
    respondAdminAuditUnavailable as auditUnavailable,
} from '../services/adminMutationAudit';
import logger from '../config/logger';
import { isBcryptCompatiblePassword } from '../utils/passwordPolicy';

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

class AdminAuthMutationError extends Error {
    constructor(
        readonly statusCode: number,
        readonly code: string,
        readonly safeMessage: string,
    ) {
        super(code);
    }
}

function redactedAuditedStepUp(action: string, safePath: string) {
    const auditedStepUp = requireAuditedAdminStepUp(action);
    return async (req: Request, res: Response, next: () => void): Promise<void> => {
        const auditSafeRequest = Object.create(req) as Request;
        Object.defineProperties(auditSafeRequest, {
            originalUrl: { value: safePath },
            path: { value: safePath },
            params: { value: {} },
            query: { value: {} },
        });
        await auditedStepUp(auditSafeRequest, res, next);
    };
}

router.post('/admin/login',
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 12 }).custom(isBcryptCompatiblePassword),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            const password = req.body.password;
            if (!errors.isEmpty() || !isBcryptCompatiblePassword(password)) {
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
            if (!admin || !admin.isActive || !(await bcrypt.compare(password, admin.passwordHash))) {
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
                const bootstrap = await createAdminSession({
                    adminUserId: admin.id,
                    authLevel: AdminAuthLevel.RECOVERY,
                    userAgent: requestUserAgent(req),
                    ipAddress,
                });
                setSessionCookies(res, bootstrap.session.id, bootstrap.refreshToken);
                clearAdminLoginFailures(email, ipAddress);
                res.json({
                    success: true,
                    data: {
                        accessToken: issueAdminAccessToken(admin, bootstrap.session),
                        recoveryRestricted: true,
                        bootstrapPasskeyRequired: true,
                        user: publicAdmin(admin),
                    },
                });
                return;
            }

            const challenge = await createAdminAuthenticationChallenge(admin.id);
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

router.post('/admin/login/passkey/verify', body('loginId').isUUID(), async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty() || !req.body.response) {
            res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A login challenge and passkey response are required.' } });
            return;
        }
        const result = await verifyAdminAuthentication(req.body.loginId, req.body.response);
        const admin = await prisma.adminUser.findUnique({ where: { id: result.adminUserId } });
        if (!admin || !admin.isActive) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_INACTIVE', message: 'Admin account is inactive.' } });
            return;
        }
        const created = await createAdminSession({ adminUserId: admin.id, authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN, userAgent: requestUserAgent(req), ipAddress: requestIp(req), stepUpAt: new Date() });
        setSessionCookies(res, created.session.id, created.refreshToken);
        res.json({ success: true, data: { accessToken: issueAdminAccessToken(admin, created.session), user: publicAdmin(admin) } });
    } catch (error) {
        logger.warn('Admin passkey verification failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(401).json({ success: false, error: { code: 'ADMIN_WEBAUTHN_FAILED', message: 'Passkey verification failed.' } });
    }
});

router.post('/admin/login/recovery',
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 12 }).custom(isBcryptCompatiblePassword),
    body('recoveryCode').isLength({ min: 8, max: 32 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            const password = req.body.password;
            if (!errors.isEmpty() || !isBcryptCompatiblePassword(password)) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Recovery input is invalid.' } }); return; }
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
            if (!admin || !admin.isActive || !(await bcrypt.compare(password, admin.passwordHash))) {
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
            const consumed = await prisma.adminRecoveryCode.updateMany({ where: { id: candidate.id, usedAt: null }, data: { usedAt: new Date() } });
            if (consumed.count !== 1) {
                recordAdminLoginFailure(email, ipAddress);
                res.status(401).json({ success: false, error: { code: 'RECOVERY_CODE_REUSED', message: 'Recovery code is invalid or already used.' } });
                return;
            }
            clearAdminLoginFailures(email, ipAddress);
            const created = await createAdminSession({ adminUserId: admin.id, authLevel: AdminAuthLevel.RECOVERY, userAgent: requestUserAgent(req), ipAddress });
            setSessionCookies(res, created.session.id, created.refreshToken);
            res.json({ success: true, data: { accessToken: issueAdminAccessToken(admin, created.session), recoveryRestricted: true, user: publicAdmin(admin) } });
        } catch (error) {
            logger.warn('Admin recovery login failed', { reason: error instanceof Error ? error.message : 'unknown' });
            res.status(401).json({ success: false, error: { code: 'RECOVERY_LOGIN_FAILED', message: 'Recovery login failed.' } });
        }
    },
);

router.post('/admin/session/refresh', async (req: Request, res: Response) => {
    const sessionId = req.cookies?.[SESSION_COOKIE];
    const refreshToken = req.cookies?.[REFRESH_COOKIE];
    if (!sessionId || !refreshToken) { res.status(401).json({ success: false, error: { code: 'ADMIN_SESSION_REQUIRED', message: 'Admin session is required.' } }); return; }
    try {
        const result = await rotateRefreshToken(sessionId, refreshToken, { userAgent: requestUserAgent(req), ipAddress: requestIp(req) });
        if (!result.rotated) { clearSessionCookies(res); res.status(401).json({ success: false, error: { code: result.reason.toUpperCase(), message: 'Admin session refresh failed.' } }); return; }
        const admin = await prisma.adminUser.findUnique({ where: { id: result.session.adminUserId } });
        if (!admin || !admin.isActive) { clearSessionCookies(res); res.status(401).json({ success: false, error: { code: 'ADMIN_INACTIVE', message: 'Admin account is inactive.' } }); return; }
        setSessionCookies(res, result.session.id, result.refreshToken);
        res.json({ success: true, data: { accessToken: issueAdminAccessToken(admin, result.session), user: publicAdmin(admin) } });
    } catch (error) {
        logger.warn('Admin session refresh failed', { reason: error instanceof Error ? error.message : 'unknown' });
        clearSessionCookies(res); res.status(401).json({ success: false, error: { code: 'ADMIN_REFRESH_FAILED', message: 'Admin session refresh failed.' } });
    }
});

router.post('/admin/session/step-up/options', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId || req.adminAuthLevel === AdminAuthLevel.RECOVERY) {
        res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'A passkey-backed admin session is required.' } });
        return;
    }
    try {
        const options = await createAdminAuthenticationChallenge(req.adminUser.id);
        res.json({ success: true, data: options });
    } catch (error) {
        logger.warn('Admin step-up options failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(400).json({ success: false, error: { code: 'ADMIN_STEP_UP_OPTIONS_FAILED', message: 'Passkey step-up could not be started.' } });
    }
});

router.post('/admin/session/step-up/verify', authenticateAdmin, body('loginId').isUUID(), async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId || req.adminAuthLevel === AdminAuthLevel.RECOVERY) {
        res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'A passkey-backed admin session is required.' } });
        return;
    }
    const errors = validationResult(req);
    if (!errors.isEmpty() || !req.body.response) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A step-up challenge and passkey response are required.' } });
        return;
    }
    try {
        const stepUpAt = new Date();
        const { admin, session } = await prisma.$transaction(async (tx) => {
            const result = await verifyAdminAuthentication(req.body.loginId, req.body.response, tx);
            if (result.adminUserId !== req.adminUser!.id) {
                throw new AdminAuthMutationError(401, 'ADMIN_STEP_UP_INVALID', 'Passkey step-up failed.');
            }
            const updated = await tx.adminSession.updateMany({
                where: { id: req.adminSessionId, adminUserId: req.adminUser!.id, revokedAt: null },
                data: { stepUpAt },
            });
            if (updated.count !== 1) {
                throw new AdminAuthMutationError(401, 'ADMIN_SESSION_REQUIRED', 'Admin session is no longer active.');
            }
            const currentAdmin = await tx.adminUser.findFirst({ where: { id: req.adminUser!.id, isActive: true } });
            if (!currentAdmin) {
                throw new AdminAuthMutationError(401, 'ADMIN_INACTIVE', 'Admin account is inactive.');
            }
            const currentSession = await tx.adminSession.findUnique({ where: { id: req.adminSessionId } });
            if (!currentSession) {
                throw new AdminAuthMutationError(401, 'ADMIN_SESSION_REQUIRED', 'Admin session is no longer active.');
            }
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_SESSION_STEP_UP',
                safePath: '/admin/session/step-up/verify',
                before: { stepUpFresh: false },
                after: { stepUpFresh: true, sessionAuthLevel: currentSession.authLevel },
                result: { outcome: 'success' },
            }, tx);
            return { admin: currentAdmin, session: currentSession };
        });
        res.json({ success: true, data: { accessToken: issueAdminAccessToken(admin, session), stepUpAt } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        const failure = error instanceof AdminAuthMutationError
            ? error
            : new AdminAuthMutationError(401, 'ADMIN_STEP_UP_INVALID', 'Passkey step-up failed.');
        if (!await auditAdminSecurityFailure(req, {
            action: 'ADMIN_SESSION_STEP_UP',
            safePath: '/admin/session/step-up/verify',
        }, failure.code)) {
            auditUnavailable(res);
            return;
        }
        logger.warn('Admin step-up verification failed', {
            requestId: req.requestId,
            adminUserId: req.adminUser.id,
            code: failure.code,
        });
        res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
    }
});

router.post('/admin/session/logout', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId) {
        clearSessionCookies(res);
        res.json({ success: true, data: { loggedOut: true } });
        return;
    }
    try {
        await prisma.$transaction(async (tx) => {
            const revoked = await tx.adminSession.updateMany({
                where: { id: req.adminSessionId, adminUserId: req.adminUser!.id, revokedAt: null },
                data: { revokedAt: new Date(), revokeReason: 'manual_logout' },
            });
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_SESSION_LOGOUT',
                safePath: '/admin/session/logout',
                before: { active: revoked.count === 1 },
                after: { active: false },
                result: { outcome: 'success', revokedCount: revoked.count },
            }, tx);
        });
        clearSessionCookies(res);
        res.json({ success: true, data: { loggedOut: true } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        if (!await auditAdminSecurityFailure(req, {
            action: 'ADMIN_SESSION_LOGOUT',
            safePath: '/admin/session/logout',
        }, 'ADMIN_SESSION_LOGOUT_FAILED')) {
            auditUnavailable(res);
            return;
        }
        res.status(500).json({ success: false, error: { code: 'ADMIN_SESSION_LOGOUT_FAILED', message: 'Admin logout failed.' } });
    }
});

router.post('/admin/session/logout-all', authenticateAdmin, redactedAuditedStepUp('ADMIN_SESSION_LOGOUT_ALL', '/admin/session/logout-all'), async (req: Request, res: Response) => {
    if (!req.adminUser) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    try {
        await prisma.$transaction(async (tx) => {
            const revoked = await tx.adminSession.updateMany({
                where: { adminUserId: req.adminUser!.id, revokedAt: null },
                data: { revokedAt: new Date(), revokeReason: 'manual_logout_all' },
            });
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_SESSION_LOGOUT_ALL',
                safePath: '/admin/session/logout-all',
                before: { activeSessionCount: revoked.count },
                after: { activeSessionCount: 0 },
                result: { outcome: 'success', revokedCount: revoked.count },
            }, tx);
        });
        clearSessionCookies(res);
        res.json({ success: true, data: { loggedOut: true } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        if (!await auditAdminSecurityFailure(req, {
            action: 'ADMIN_SESSION_LOGOUT_ALL',
            safePath: '/admin/session/logout-all',
        }, 'ADMIN_SESSION_LOGOUT_ALL_FAILED')) {
            auditUnavailable(res);
            return;
        }
        res.status(500).json({ success: false, error: { code: 'ADMIN_SESSION_LOGOUT_ALL_FAILED', message: 'Admin sessions could not be revoked.' } });
    }
});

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

router.delete('/admin/sessions/:sessionId', authenticateAdmin, redactedAuditedStepUp('ADMIN_SESSION_REVOKE', '/admin/sessions/:sessionId'), async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    const isCurrentSession = req.params.sessionId === req.adminSessionId;
    try {
        await prisma.$transaction(async (tx) => {
            const session = await tx.adminSession.findFirst({
                where: { id: req.params.sessionId, adminUserId: req.adminUser!.id, revokedAt: null },
                select: { id: true },
            });
            if (!session) {
                throw new AdminAuthMutationError(404, 'ADMIN_SESSION_NOT_FOUND', 'Admin session not found.');
            }
            const revoked = await tx.adminSession.updateMany({
                where: { id: session.id, adminUserId: req.adminUser!.id, revokedAt: null },
                data: { revokedAt: new Date(), revokeReason: 'user_revocation' },
            });
            if (revoked.count !== 1) {
                throw new AdminAuthMutationError(404, 'ADMIN_SESSION_NOT_FOUND', 'Admin session not found.');
            }
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_SESSION_REVOKE',
                safePath: '/admin/sessions/:sessionId',
                metadata: { currentSession: isCurrentSession },
                before: { active: true },
                after: { active: false },
                result: { outcome: 'success' },
            }, tx);
        });
        res.json({ success: true, data: { revoked: true, current: isCurrentSession } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        const failure = error instanceof AdminAuthMutationError
            ? error
            : new AdminAuthMutationError(500, 'ADMIN_SESSION_REVOKE_FAILED', 'Admin session could not be revoked.');
        if (!await auditAdminSecurityFailure(req, {
            action: 'ADMIN_SESSION_REVOKE',
            safePath: '/admin/sessions/:sessionId',
            metadata: { currentSession: isCurrentSession },
        }, failure.code)) {
            auditUnavailable(res);
            return;
        }
        res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
    }
});

router.post('/admin/passkeys/options', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    try {
        const options = await createAdminPasskeyRegistrationOptions(req.adminUser, req.adminSessionId);
        res.json({ success: true, data: options });
    } catch (error) {
        logger.warn('Admin passkey registration options failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(400).json({ success: false, error: { code: 'ADMIN_PASSKEY_OPTIONS_FAILED', message: 'Passkey enrollment could not be started.' } });
    }
});

router.post('/admin/passkeys/verify', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId || typeof req.body.loginId !== 'string' || !req.body.response) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Passkey enrollment input is invalid.' } });
        return;
    }
    try {
        const { admin, session } = await prisma.$transaction(async (tx) => {
            await verifyAdminPasskeyRegistration(
                req.body.loginId,
                req.adminSessionId!,
                req.body.response,
                req.body.name || 'Admin passkey',
                tx,
            );
            const updated = await tx.adminSession.updateMany({
                where: { id: req.adminSessionId, adminUserId: req.adminUser!.id, revokedAt: null },
                data: { authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN, stepUpAt: new Date() },
            });
            if (updated.count !== 1) {
                throw new AdminAuthMutationError(401, 'ADMIN_SESSION_REQUIRED', 'Admin session is no longer active.');
            }
            const currentSession = await tx.adminSession.findUnique({ where: { id: req.adminSessionId } });
            if (!currentSession) {
                throw new AdminAuthMutationError(401, 'ADMIN_SESSION_REQUIRED', 'Admin session is no longer active.');
            }
            const currentAdmin = await tx.adminUser.findFirst({ where: { id: req.adminUser!.id, isActive: true } });
            if (!currentAdmin) {
                throw new AdminAuthMutationError(401, 'ADMIN_INACTIVE', 'Admin account is inactive.');
            }
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_PASSKEY_ENROLL',
                safePath: '/admin/passkeys/verify',
                after: { passkeyEnrolled: true, sessionAuthLevel: AdminAuthLevel.PASSWORD_WEBAUTHN },
                result: { outcome: 'success' },
            }, tx);
            return { admin: currentAdmin, session: currentSession };
        });
        res.json({ success: true, data: { accessToken: issueAdminAccessToken(admin, session), recoveryRestricted: false } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        const failure = error instanceof AdminAuthMutationError
            ? error
            : new AdminAuthMutationError(401, 'ADMIN_PASSKEY_ENROLLMENT_FAILED', 'Passkey enrollment failed.');
        if (!await auditAdminSecurityFailure(req, {
            action: 'ADMIN_PASSKEY_ENROLL',
            safePath: '/admin/passkeys/verify',
        }, failure.code)) {
            auditUnavailable(res);
            return;
        }
        logger.warn('Admin passkey enrollment failed', {
            requestId: req.requestId,
            adminUserId: req.adminUser.id,
            code: failure.code,
        });
        res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
    }
});

router.delete('/admin/passkeys/:credentialId', authenticateAdmin, redactedAuditedStepUp('ADMIN_PASSKEY_DELETE', '/admin/passkeys/:credentialId'), async (req: Request, res: Response) => {
    if (!req.adminUser) { res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } }); return; }
    const credentialId = Buffer.from(req.params.credentialId, 'base64url');
    try {
        await prisma.$transaction(async (tx) => {
            const deleted = await tx.adminWebAuthnCredential.deleteMany({
                where: { credentialId, adminUserId: req.adminUser!.id },
            });
            if (deleted.count !== 1) {
                throw new AdminAuthMutationError(404, 'ADMIN_PASSKEY_NOT_FOUND', 'Passkey not found.');
            }
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_PASSKEY_DELETE',
                safePath: '/admin/passkeys/:credentialId',
                before: { passkeyPresent: true },
                after: { passkeyDeleted: true },
                result: { outcome: 'success' },
            }, tx);
        });
        res.json({ success: true, data: { deleted: true } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        const failure = error instanceof AdminAuthMutationError
            ? error
            : new AdminAuthMutationError(500, 'ADMIN_PASSKEY_DELETE_FAILED', 'Passkey could not be deleted.');
        if (!await auditAdminSecurityFailure(req, {
            action: 'ADMIN_PASSKEY_DELETE',
            safePath: '/admin/passkeys/:credentialId',
        }, failure.code)) {
            auditUnavailable(res);
            return;
        }
        res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
    }
});

router.post('/admin/recovery-codes/regenerate', authenticateAdmin, redactedAuditedStepUp('ADMIN_RECOVERY_CODES_REGENERATE', '/admin/recovery-codes/regenerate'), async (req: Request, res: Response) => {
    const adminId = req.adminUser?.id;
    if (!adminId) { res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } }); return; }
    const codes = Array.from({ length: 10 }, () => crypto.randomBytes(6).toString('hex').toUpperCase());
    try {
        const codeHashes = await Promise.all(codes.map(async (code) => ({
            adminUserId: adminId,
            codeHash: await bcrypt.hash(code, 12),
        })));
        await prisma.$transaction(async (tx) => {
            const deleted = await tx.adminRecoveryCode.deleteMany({ where: { adminUserId: adminId, usedAt: null } });
            await tx.adminRecoveryCode.createMany({ data: codeHashes });
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_RECOVERY_CODES_REGENERATE',
                safePath: '/admin/recovery-codes/regenerate',
                before: { activeCodeCount: deleted.count },
                after: { activeCodeCount: codes.length },
                result: { outcome: 'success' },
            }, tx);
        });
        res.json({ success: true, data: { codes } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        if (!await auditAdminSecurityFailure(req, {
            action: 'ADMIN_RECOVERY_CODES_REGENERATE',
            safePath: '/admin/recovery-codes/regenerate',
        }, 'ADMIN_RECOVERY_CODES_REGENERATE_FAILED')) {
            auditUnavailable(res);
            return;
        }
        res.status(500).json({ success: false, error: { code: 'ADMIN_RECOVERY_CODES_REGENERATE_FAILED', message: 'Recovery codes could not be regenerated.' } });
    }
});

export default router;
