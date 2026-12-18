import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AdminAuthLevel, AdminRole, Prisma } from '@prisma/client';
import { body, validationResult } from 'express-validator';
import QRCode from 'qrcode';
import { config } from '../config';
import { prisma } from '../config/database';
import { authenticateAdmin } from '../middleware/auth';
import { DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS, requireAuditedAdminStepUp } from '../middleware/adminAuthorization';
import { ADMIN_ROLE_PERMISSIONS } from '../config/adminPermissions';
import { verifyTurnstile } from '../services/turnstileService';
import {
    createAdminSession,
    rotateRefreshToken,
} from '../services/adminSessionService';
import {
    AdminPasskeyAuthenticationError,
    createAdminAuthenticationChallenge,
    createAdminPasskeyRegistrationOptions,
    verifyAdminAuthentication,
    verifyAdminPasskeyRegistration,
} from '../services/adminPasskeyService';
import {
    AdminAuthAttemptStoreUnavailableError,
    type AdminMfaAttemptContext,
    type AdminMfaDecision,
    checkAdminLoginLimit,
    checkAdminMfaAttempt,
    clearAdminLoginFailures,
    clearAdminMfaFailures,
    consumeAdminMfaChallenge,
    recordAdminLoginFailure,
    recordAdminMfaFailure,
    releaseAdminMfaSessionAttempt,
    reserveAdminMfaAttempt,
    reserveAdminMfaSessionAttempt,
} from '../services/adminRateLimitService';
import {
    AdminAuditPersistenceError,
    auditAdminMutation as auditAdminSecurityMutation,
    auditAdminMutationFailure as auditAdminSecurityFailure,
    respondAdminAuditUnavailable as auditUnavailable,
} from '../services/adminMutationAudit';
import logger from '../config/logger';
import { isBcryptCompatiblePassword } from '../utils/passwordPolicy';
import {
    ADMIN_RECOVERY_CODE_COUNT,
    createAdminRecoveryCodes,
    createAdminTotpEnrollment,
    findMatchingAdminRecoveryCode,
    verifyAdminTotp,
} from '../services/adminTotpService';
import {
    ADMIN_TRUSTED_DEVICE_MAX_AGE_MS,
    consumeAdminTrustedDevice,
    issueAdminTrustedDevice,
} from '../services/adminTrustedDeviceService';

const router = Router();
const ACCESS_COOKIE = 'admin_access_token';
const REFRESH_COOKIE = 'admin_refresh_token';
const SESSION_COOKIE = 'admin_session_id';
const TRUSTED_DEVICE_COOKIE = 'admin_trusted_device';
// Covers both /api/auth/admin and /api/v1/auth/admin refresh contracts. The
// backend never treats these cookies as tenant-user credentials.
const ADMIN_COOKIE_PATH = '/api';
const ADMIN_MFA_CHALLENGE_ISSUER = 'neryth-admin-mfa';
const ADMIN_MFA_CHALLENGE_AUDIENCE = 'neryth-admin-mfa-verify';
// Platform-admin passwords are provisioned with at least this many characters.
// Shorter submissions are rejected as ordinary invalid credentials so the
// login response never discloses the password policy.
const ADMIN_PASSWORD_MIN_LENGTH = 12;
// Pre-computed bcrypt hash of a random 32-byte string nobody knows. Compared
// when the administrator does not exist or is inactive so those branches cost
// the same bcrypt work as a wrong password and cannot be told apart by timing.
// Generated with: bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 12)
// Cost factor MUST match the admin password hash cost (12, routes/admin.ts).
const ADMIN_DUMMY_BCRYPT_HASH = '$2a$12$Ha3fBWoemZ..DrNHq/NLsOa66JIoDH1kZVYD3O1B8cxexkmM14N5C';
// Failure codes that represent a wrong or replayed second factor and therefore
// count toward the per-challenge and per-administrator MFA budgets.
interface AdminMfaChallengePayload extends jwt.JwtPayload {
    purpose: 'admin-mfa';
    adminId: string;
    securityVersion: number;
    jti: string;
    exp: number;
}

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

function setTrustedDeviceCookie(res: Response, token: string, expiresAt: Date): void {
    const remainingMs = Math.max(0, Math.min(
        ADMIN_TRUSTED_DEVICE_MAX_AGE_MS,
        expiresAt.getTime() - Date.now(),
    ));
    res.cookie(TRUSTED_DEVICE_COOKIE, token, cookieOptions(remainingMs));
}

function clearTrustedDeviceCookie(res: Response): void {
    res.clearCookie(TRUSTED_DEVICE_COOKIE, cookieOptions());
}

export function issueAdminMfaChallenge(admin: { id: string; securityVersion: number }): string {
    if (!config.adminJwtSecret) throw new Error('ADMIN_JWT_SECRET is required');
    return jwt.sign({
        purpose: 'admin-mfa',
        adminId: admin.id,
        securityVersion: admin.securityVersion,
        jti: crypto.randomUUID(),
    }, config.adminJwtSecret, {
        algorithm: 'HS256',
        expiresIn: '5m',
        issuer: ADMIN_MFA_CHALLENGE_ISSUER,
        audience: ADMIN_MFA_CHALLENGE_AUDIENCE,
    });
}

export function verifyAdminMfaChallenge(token: string): AdminMfaChallengePayload {
    if (!config.adminJwtSecret) throw new Error('ADMIN_JWT_SECRET is required');
    const decoded = jwt.verify(token, config.adminJwtSecret, {
        algorithms: ['HS256'],
        issuer: ADMIN_MFA_CHALLENGE_ISSUER,
        audience: ADMIN_MFA_CHALLENGE_AUDIENCE,
    }) as AdminMfaChallengePayload;
    if (decoded.purpose !== 'admin-mfa'
        || typeof decoded.adminId !== 'string'
        || typeof decoded.securityVersion !== 'number'
        || typeof decoded.jti !== 'string'
        || typeof decoded.exp !== 'number') {
        throw new Error('Invalid admin MFA challenge');
    }
    return decoded;
}

function mfaAttemptContext(challenge: AdminMfaChallengePayload): AdminMfaAttemptContext & { jti: string } {
    return { adminId: challenge.adminId, jti: challenge.jti, expiresAtMs: challenge.exp * 1000 };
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

/**
 * Sign-in steps run before any admin is authenticated on the request, but the
 * shared audit helpers read the actor from it. Give them an explicit actor
 * (same Object.create pattern as redactedAuditedStepUp below). Never pass
 * passwords, codes or tokens in the audit details.
 */
function signInActorRequest(
    req: Request,
    admin: { id: string; email?: string; role?: AdminRole },
    session?: { id: string; authLevel: AdminAuthLevel },
): Request {
    const actorReq = Object.create(req) as Request;
    Object.defineProperties(actorReq, {
        adminUser: { value: { id: admin.id, email: admin.email, role: admin.role } },
        adminAuthLevel: { value: session?.authLevel },
        adminSessionId: { value: session?.id },
    });
    return actorReq;
}

/**
 * Failed sign-ins keep their ordinary 401: the denial already happened, so an
 * unwritable audit row is logged rather than turned into a different response.
 * Only called for administrators that exist (the audit row needs their id), so
 * unknown emails cannot create rows.
 */
async function auditSignInFailure(
    req: Request,
    admin: { id: string; email?: string; role?: AdminRole },
    action: string,
    safePath: string,
    code: string,
): Promise<void> {
    if (!await auditAdminSecurityFailure(signInActorRequest(req, admin), { action, safePath }, code)) {
        logger.warn('Admin sign-in failure could not be audited', { action, code, requestId: req.requestId });
    }
}

function requestUserAgent(req: Request): string | null {
    return typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 512) : null;
}

/**
 * Every unauthenticated platform-admin login step is served only on the admin
 * domain in production. Returns true when the response has been sent.
 */
function rejectOutsideAdminDomain(req: Request, res: Response): boolean {
    if (config.nodeEnv === 'production' && !req.isAdminDomain) {
        res.status(403).json({ success: false, error: { code: 'ADMIN_DOMAIN_REQUIRED', message: 'Admin login is only available on the admin domain.' } });
        return true;
    }
    return false;
}

function respondAdminAuthUnavailable(res: Response): void {
    res.status(503).json({ success: false, error: { code: 'ADMIN_AUTH_UNAVAILABLE', message: 'Administrator sign-in is temporarily unavailable.' } });
}

function respondMfaAttemptRefused(res: Response, decision: Extract<AdminMfaDecision, { allowed: false }>): void {
    if (decision.reason === 'ADMIN_LOCKED') {
        res.status(429).json({ success: false, error: { code: 'ADMIN_MFA_RATE_LIMITED', message: 'Too many verification attempts.' }, retryAfterMs: decision.retryAfterMs });
        return;
    }
    res.status(401).json({ success: false, error: { code: 'ADMIN_MFA_CHALLENGE_INVALID', message: 'Verification challenge is no longer valid. Sign in again.' } });
}

/**
 * Compare against the stored hash, or the dummy hash when there is none, so
 * unknown and inactive administrators take the same bcrypt time as a wrong
 * password.
 */
async function adminPasswordMatches(
    admin: { isActive: boolean; passwordHash: string } | null,
    password: string,
): Promise<boolean> {
    const matches = await bcrypt.compare(password, admin?.passwordHash ?? ADMIN_DUMMY_BCRYPT_HASH);
    return Boolean(admin?.isActive) && matches && password.length >= ADMIN_PASSWORD_MIN_LENGTH;
}

/** Post-success bookkeeping must never turn an issued session into an error. */
async function bestEffort(work: Promise<void>, operation: string): Promise<void> {
    try {
        await work;
    } catch (error) {
        logger.warn('Admin auth attempt bookkeeping failed', {
            operation,
            reason: error instanceof Error ? error.name : 'unknown',
        });
    }
}

/**
 * In-session code checks (step-up, recovery-code regeneration, authenticator
 * enrolment) draw on the session's own budget and the administrator's 24-hour
 * cap, never the sign-in budget: a stolen access token cannot keep the real
 * administrator from signing in with TOTP or from stepping up in another
 * session. A session that spends its budget is ended. A refusal is answered and
 * audited here; an attempt-store outage propagates to the caller.
 */
async function reserveSessionMfaAttempt(req: Request, res: Response, action: string, safePath: string): Promise<boolean> {
    const decision = await reserveAdminMfaSessionAttempt(req.adminUser!.id, req.adminSessionId!);
    if (decision.allowed) return true;
    if (decision.reason === 'SESSION_EXHAUSTED') {
        // Ten codes without a success: an attacker or a broken client. Ending it does not wait on the audit.
        await prisma.adminSession.updateMany({
            where: { id: req.adminSessionId!, adminUserId: req.adminUser!.id, revokedAt: null },
            data: { revokedAt: new Date(), revokeReason: 'mfa_attempts_exhausted' },
        });
        await auditSessionMfaFailure(req, action, safePath, 'ADMIN_MFA_SESSION_ENDED');
        clearSessionCookies(res);
        res.status(401).json({ success: false, error: { code: 'ADMIN_MFA_SESSION_ENDED', message: 'Too many verification attempts; this session has ended. Sign in again.' } });
        return false;
    }
    await auditSessionMfaFailure(req, action, safePath, 'ADMIN_MFA_RATE_LIMITED');
    respondMfaAttemptRefused(res, decision);
    return false;
}

/** As for sign-in, a refused code keeps its own answer; an unwritable audit row is only logged. Its 24-hour cap slot stays spent. */
async function auditSessionMfaFailure(req: Request, action: string, safePath: string, code: string): Promise<void> {
    if (!await auditAdminSecurityFailure(req, { action, safePath }, code)) {
        logger.warn('Admin session code failure could not be audited', { action, code, requestId: req.requestId });
    }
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
    // Shape only: the minimum length is enforced as an ordinary credential
    // failure below so this response never reveals the password policy.
    body('password').isString().isLength({ min: 1 }),
    async (req: Request, res: Response) => {
        try {
            if (rejectOutsideAdminDomain(req, res)) return;
            const errors = validationResult(req);
            const password = req.body.password;
            if (!errors.isEmpty() || !isBcryptCompatiblePassword(password) || password.length === 0) {
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Email and password are required.' } });
                return;
            }

            const email = String(req.body.email).toLowerCase();
            const ipAddress = requestIp(req);
            const limit = await checkAdminLoginLimit(email, ipAddress);
            if (!limit.allowed) {
                res.status(429).json({ success: false, error: { code: 'ADMIN_LOGIN_RATE_LIMITED', message: 'Too many login attempts.' }, retryAfterMs: limit.retryAfterMs });
                return;
            }

            const turnstile = await verifyTurnstile(req.body.turnstileToken, ipAddress, 'admin-login');
            if (!turnstile.success) {
                await recordAdminLoginFailure(email, ipAddress, 'bot');
                res.status(401).json({ success: false, error: { code: 'TURNSTILE_FAILED', message: 'Bot verification failed.' } });
                return;
            }

            const admin = await prisma.adminUser.findUnique({ where: { email } });
            // Always run bcrypt (against the dummy hash when needed) before
            // branching on whether the administrator exists.
            const passwordAccepted = await adminPasswordMatches(admin, password);
            if (!admin || !passwordAccepted) {
                await recordAdminLoginFailure(email, ipAddress);
                if (admin) await auditSignInFailure(req, admin, 'ADMIN_LOGIN_PASSWORD', '/admin/login', 'INVALID_CREDENTIALS');
                res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' } });
                return;
            }

            await bestEffort(clearAdminLoginFailures(email, ipAddress), 'clear-login-failures');

            if (admin.totpEnabled) {
                if (!admin.totpSecret) {
                    res.status(503).json({ success: false, error: { code: 'ADMIN_MFA_CONFIGURATION_INVALID', message: 'Administrator MFA configuration is unavailable.' } });
                    return;
                }
                const trustedToken = req.cookies?.[TRUSTED_DEVICE_COOKIE];
                if (typeof trustedToken === 'string') {
                    const trustedLogin = await prisma.$transaction(async (tx) => {
                        const trusted = await consumeAdminTrustedDevice(tx, {
                            token: trustedToken,
                            adminUserId: admin.id,
                            securityVersion: admin.securityVersion,
                            userAgent: requestUserAgent(req),
                        });
                        if (!trusted.accepted) return trusted;
                        const created = await createAdminSession({
                            adminUserId: admin.id,
                            authLevel: AdminAuthLevel.PASSWORD_TOTP,
                            userAgent: requestUserAgent(req),
                            ipAddress,
                            // AUTHN-11: a trusted device skips the sign-in code only. No stepUpAt, so
                            // step-up-gated actions still need a fresh code (/admin/totp/step-up).
                        }, tx);
                        await tx.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
                        await auditAdminSecurityMutation(signInActorRequest(req, admin, created.session), {
                            action: 'ADMIN_LOGIN_TRUSTED_DEVICE',
                            safePath: '/admin/login',
                            result: { outcome: 'success' },
                        }, tx);
                        return { ...trusted, created };
                    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
                    if (trustedLogin.accepted) {
                        setTrustedDeviceCookie(res, trustedLogin.token, trustedLogin.device.expiresAt);
                        setSessionCookies(res, trustedLogin.created.session.id, trustedLogin.created.refreshToken);
                        res.json({
                            success: true,
                            data: {
                                accessToken: issueAdminAccessToken(admin, trustedLogin.created.session),
                                authLevel: AdminAuthLevel.PASSWORD_TOTP,
                                trustedDevice: true,
                                user: publicAdmin(admin),
                            },
                        });
                        return;
                    }
                    clearTrustedDeviceCookie(res);
                }
                res.json({
                    success: true,
                    data: {
                        mfaRequired: true,
                        method: 'TOTP',
                        challengeToken: issueAdminMfaChallenge(admin),
                    },
                });
                return;
            }

            const created = await createAdminSession({
                adminUserId: admin.id,
                authLevel: AdminAuthLevel.PASSWORD,
                userAgent: requestUserAgent(req),
                ipAddress,
                stepUpAt: new Date(),
            });
            // Audited before any credential reaches the client.
            await auditAdminSecurityMutation(signInActorRequest(req, admin, created.session), {
                action: 'ADMIN_LOGIN_PASSWORD',
                safePath: '/admin/login',
                result: { outcome: 'success' },
            });
            setSessionCookies(res, created.session.id, created.refreshToken);
            res.json({
                success: true,
                data: {
                    accessToken: issueAdminAccessToken(admin, created.session),
                    authLevel: AdminAuthLevel.PASSWORD,
                    mfaSetupRequired: true,
                    user: publicAdmin(admin),
                },
            });
        } catch (error) {
            if (error instanceof AdminAuthAttemptStoreUnavailableError) {
                logger.warn('Admin password step refused: attempt store unavailable', { requestId: req.requestId });
                respondAdminAuthUnavailable(res);
                return;
            }
            if (error instanceof AdminAuditPersistenceError) {
                auditUnavailable(res);
                return;
            }
            logger.error('Admin password step failed', { error: error instanceof Error ? error.message : 'unknown' });
            res.status(500).json({ success: false, error: { code: 'ADMIN_LOGIN_FAILED', message: 'Admin login failed.' } });
        }
    },
);

router.post('/admin/login/totp',
    body('challengeToken').isString().isLength({ min: 40, max: 4096 }),
    body('totpCode').matches(/^\d{6}$/),
    body('rememberDevice').optional().isBoolean(),
    async (req: Request, res: Response) => {
        if (rejectOutsideAdminDomain(req, res)) return;
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A valid authenticator code is required.' } });
            return;
        }
        let attempt: (AdminMfaAttemptContext & { jti: string }) | undefined;
        try {
            const challenge = verifyAdminMfaChallenge(String(req.body.challengeToken));
            attempt = mfaAttemptContext(challenge);
            const decision = await reserveAdminMfaAttempt(attempt);
            if (!decision.allowed) {
                logger.warn('Admin authenticator login refused', { code: decision.reason, requestId: req.requestId });
                respondMfaAttemptRefused(res, decision);
                return;
            }
            const consumable = attempt;
            const now = new Date();
            const result = await prisma.$transaction(async (tx) => {
                const admin = await tx.adminUser.findFirst({
                    where: {
                        id: challenge.adminId,
                        securityVersion: challenge.securityVersion,
                        isActive: true,
                        totpEnabled: true,
                    },
                });
                if (!admin?.totpSecret) {
                    throw new AdminAuthMutationError(401, 'ADMIN_MFA_CHALLENGE_INVALID', 'Authenticator verification failed.');
                }
                const verified = verifyAdminTotp({
                    token: String(req.body.totpCode),
                    encryptedSecret: admin.totpSecret,
                    afterTimeStep: admin.totpLastUsedStep,
                });
                if (!verified.valid) {
                    throw new AdminAuthMutationError(401, 'ADMIN_TOTP_INVALID', 'Authenticator code is invalid or already used.');
                }
                // Single-use challenge: claim it before any session exists so
                // a concurrent request with the same challenge cannot also
                // complete. A claimed-but-rolled-back challenge stays spent.
                if (!(await consumeAdminMfaChallenge(consumable))) {
                    throw new AdminAuthMutationError(401, 'ADMIN_MFA_CHALLENGE_INVALID', 'Authenticator verification failed.');
                }
                const accepted = await tx.adminUser.updateMany({
                    where: {
                        id: admin.id,
                        securityVersion: challenge.securityVersion,
                        totpEnabled: true,
                        totpLastUsedStep: admin.totpLastUsedStep,
                    },
                    data: { totpLastUsedStep: verified.timeStep, lastLoginAt: now },
                });
                if (accepted.count !== 1) {
                    throw new AdminAuthMutationError(401, 'ADMIN_TOTP_REPLAYED', 'Authenticator code is invalid or already used.');
                }
                const created = await createAdminSession({
                    adminUserId: admin.id,
                    authLevel: AdminAuthLevel.PASSWORD_TOTP,
                    userAgent: requestUserAgent(req),
                    ipAddress: requestIp(req),
                    stepUpAt: now,
                    now,
                }, tx);
                const trusted = req.body.rememberDevice === true
                    ? await issueAdminTrustedDevice(tx, {
                        adminUserId: admin.id,
                        securityVersion: admin.securityVersion,
                        userAgent: requestUserAgent(req),
                        now,
                    })
                    : null;
                await auditAdminSecurityMutation(signInActorRequest(req, admin, created.session), {
                    action: 'ADMIN_LOGIN_TOTP',
                    safePath: '/admin/login/totp',
                    metadata: { trustedDeviceIssued: Boolean(trusted) },
                    result: { outcome: 'success' },
                }, tx);
                return { admin, created, trusted };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

            if (result.trusted) {
                setTrustedDeviceCookie(res, result.trusted.token, result.trusted.device.expiresAt);
            }
            setSessionCookies(res, result.created.session.id, result.created.refreshToken);
            await bestEffort(clearAdminLoginFailures(result.admin.email, requestIp(req)), 'clear-login-failures');
            await bestEffort(clearAdminMfaFailures(result.admin.id), 'clear-mfa-failures');
            res.json({
                success: true,
                data: {
                    accessToken: issueAdminAccessToken(result.admin, result.created.session),
                    authLevel: AdminAuthLevel.PASSWORD_TOTP,
                    trustedDevice: Boolean(result.trusted),
                    user: publicAdmin(result.admin),
                },
            });
        } catch (error) {
            if (error instanceof AdminAuthAttemptStoreUnavailableError) {
                logger.warn('Admin authenticator login refused: attempt store unavailable', { requestId: req.requestId });
                respondAdminAuthUnavailable(res);
                return;
            }
            if (error instanceof AdminAuditPersistenceError) {
                auditUnavailable(res);
                return;
            }
            const failure = error instanceof AdminAuthMutationError
                ? error
                : new AdminAuthMutationError(401, 'ADMIN_MFA_CHALLENGE_INVALID', 'Authenticator verification failed.');
            // The administrator id comes from the signed, verified challenge.
            if (attempt) await auditSignInFailure(req, { id: attempt.adminId }, 'ADMIN_LOGIN_TOTP', '/admin/login/totp', failure.code);
            logger.warn('Admin authenticator login failed', { code: failure.code, requestId: req.requestId });
            res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
        }
    },
);

router.post('/admin/login/recovery/verify',
    body('challengeToken').isString().isLength({ min: 40, max: 4096 }),
    body('recoveryCode').isString().isLength({ min: 16, max: 32 }),
    async (req: Request, res: Response) => {
        if (rejectOutsideAdminDomain(req, res)) return;
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A valid recovery code is required.' } });
            return;
        }
        let attempt: (AdminMfaAttemptContext & { jti: string }) | undefined;
        try {
            const challenge = verifyAdminMfaChallenge(String(req.body.challengeToken));
            attempt = mfaAttemptContext(challenge);
            const decision = await reserveAdminMfaAttempt(attempt);
            if (!decision.allowed) {
                logger.warn('Admin challenge recovery refused', { code: decision.reason, requestId: req.requestId });
                respondMfaAttemptRefused(res, decision);
                return;
            }
            const consumable = attempt;
            const admin = await prisma.adminUser.findFirst({
                where: { id: challenge.adminId, securityVersion: challenge.securityVersion, isActive: true, totpEnabled: true },
                include: { recoveryCodes: { where: { usedAt: null } } },
            });
            if (!admin) throw new AdminAuthMutationError(401, 'ADMIN_MFA_CHALLENGE_INVALID', 'Recovery verification failed.');
            const matching = await findMatchingAdminRecoveryCode(admin.recoveryCodes, String(req.body.recoveryCode));
            if (!matching) throw new AdminAuthMutationError(401, 'RECOVERY_CODE_INVALID', 'Recovery code is invalid or already used.');

            const now = new Date();
            const created = await prisma.$transaction(async (tx) => {
                // Claim the single-use challenge before burning the recovery
                // code so a concurrent request cannot spend a second code.
                if (!(await consumeAdminMfaChallenge(consumable))) {
                    throw new AdminAuthMutationError(401, 'ADMIN_MFA_CHALLENGE_INVALID', 'Recovery verification failed.');
                }
                const consumed = await tx.adminRecoveryCode.updateMany({
                    where: { id: matching.id, adminUserId: admin.id, usedAt: null },
                    data: { usedAt: now },
                });
                if (consumed.count !== 1) {
                    throw new AdminAuthMutationError(401, 'RECOVERY_CODE_REUSED', 'Recovery code is invalid or already used.');
                }
                await tx.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: now } });
                const session = await createAdminSession({
                    adminUserId: admin.id,
                    authLevel: AdminAuthLevel.RECOVERY,
                    userAgent: requestUserAgent(req),
                    ipAddress: requestIp(req),
                    now,
                }, tx);
                // Break-glass: a recovery code was spent to obtain this session.
                await auditAdminSecurityMutation(signInActorRequest(req, admin, session.session), {
                    action: 'ADMIN_LOGIN_RECOVERY',
                    safePath: '/admin/login/recovery/verify',
                    result: { outcome: 'success' },
                }, tx);
                return session;
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
            setSessionCookies(res, created.session.id, created.refreshToken);
            await bestEffort(clearAdminMfaFailures(admin.id), 'clear-mfa-failures');
            res.json({
                success: true,
                data: {
                    accessToken: issueAdminAccessToken(admin, created.session),
                    authLevel: AdminAuthLevel.RECOVERY,
                    recoveryRestricted: true,
                    user: publicAdmin(admin),
                },
            });
        } catch (error) {
            if (error instanceof AdminAuthAttemptStoreUnavailableError) {
                logger.warn('Admin challenge recovery refused: attempt store unavailable', { requestId: req.requestId });
                respondAdminAuthUnavailable(res);
                return;
            }
            if (error instanceof AdminAuditPersistenceError) {
                auditUnavailable(res);
                return;
            }
            const failure = error instanceof AdminAuthMutationError
                ? error
                : new AdminAuthMutationError(401, 'RECOVERY_LOGIN_FAILED', 'Recovery verification failed.');
            if (attempt) await auditSignInFailure(req, { id: attempt.adminId }, 'ADMIN_LOGIN_RECOVERY', '/admin/login/recovery/verify', failure.code);
            logger.warn('Admin challenge recovery failed', { code: failure.code, requestId: req.requestId });
            res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
        }
    },
);

router.post('/admin/login/passkey/verify', body('loginId').isUUID(), async (req: Request, res: Response) => {
    try {
        if (rejectOutsideAdminDomain(req, res)) return;
        const errors = validationResult(req);
        if (!errors.isEmpty() || !req.body.response) {
            res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A login challenge and passkey response are required.' } });
            return;
        }
        const result = await verifyAdminAuthentication(req.body.loginId, req.body.response);
        // The WebAuthn challenge is single-use (consumed above); the
        // administrator is only known once it is consumed, so the shared MFA
        // budget is enforced here, before any session is issued.
        const decision = await checkAdminMfaAttempt({ adminId: result.adminUserId });
        if (!decision.allowed) {
            logger.warn('Admin passkey login refused', { code: decision.reason, requestId: req.requestId });
            respondMfaAttemptRefused(res, decision);
            return;
        }
        const admin = await prisma.adminUser.findUnique({ where: { id: result.adminUserId } });
        if (!admin || !admin.isActive) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_INACTIVE', message: 'Admin account is inactive.' } });
            return;
        }
        const created = await createAdminSession({ adminUserId: admin.id, authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN, userAgent: requestUserAgent(req), ipAddress: requestIp(req), stepUpAt: new Date() });
        await auditAdminSecurityMutation(signInActorRequest(req, admin, created.session), {
            action: 'ADMIN_LOGIN_PASSKEY',
            safePath: '/admin/login/passkey/verify',
            result: { outcome: 'success' },
        });
        setSessionCookies(res, created.session.id, created.refreshToken);
        await bestEffort(clearAdminMfaFailures(admin.id), 'clear-mfa-failures');
        res.json({ success: true, data: { accessToken: issueAdminAccessToken(admin, created.session), user: publicAdmin(admin) } });
    } catch (error) {
        if (error instanceof AdminAuthAttemptStoreUnavailableError) {
            logger.warn('Admin passkey login refused: attempt store unavailable', { requestId: req.requestId });
            respondAdminAuthUnavailable(res);
            return;
        }
        if (error instanceof AdminPasskeyAuthenticationError) {
            await bestEffort(recordAdminMfaFailure({ adminId: error.adminUserId }), 'record-mfa-failure');
        }
        logger.warn('Admin passkey verification failed', { reason: error instanceof Error ? error.message : 'unknown' });
        res.status(401).json({ success: false, error: { code: 'ADMIN_WEBAUTHN_FAILED', message: 'Passkey verification failed.' } });
    }
});

router.post('/admin/login/recovery',
    body('email').isEmail().normalizeEmail(),
    // Shape only, as on /admin/login: the length policy is a credential failure.
    body('password').isString().isLength({ min: 1 }),
    body('recoveryCode').isLength({ min: 8, max: 32 }),
    async (req: Request, res: Response) => {
        try {
            if (rejectOutsideAdminDomain(req, res)) return;
            const errors = validationResult(req);
            const password = req.body.password;
            if (!errors.isEmpty() || !isBcryptCompatiblePassword(password) || password.length === 0) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Recovery input is invalid.' } }); return; }
            const email = String(req.body.email).toLowerCase();
            const ipAddress = requestIp(req);
            const limit = await checkAdminLoginLimit(email, ipAddress);
            if (!limit.allowed) {
                res.status(429).json({ success: false, error: { code: 'ADMIN_LOGIN_RATE_LIMITED', message: 'Too many login attempts.' }, retryAfterMs: limit.retryAfterMs });
                return;
            }
            const turnstile = await verifyTurnstile(req.body.turnstileToken, ipAddress, 'admin-login');
            if (!turnstile.success) {
                await recordAdminLoginFailure(email, ipAddress, 'bot');
                res.status(401).json({ success: false, error: { code: 'TURNSTILE_FAILED', message: 'Bot verification failed.' } });
                return;
            }
            const admin = await prisma.adminUser.findUnique({ where: { email }, include: { recoveryCodes: { where: { usedAt: null } } } });
            const passwordAccepted = await adminPasswordMatches(admin, password);
            if (!admin || !passwordAccepted) {
                await recordAdminLoginFailure(email, ipAddress);
                if (admin) await auditSignInFailure(req, admin, 'ADMIN_LOGIN_RECOVERY', '/admin/login/recovery', 'INVALID_CREDENTIALS');
                res.status(401).json({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' } }); return;
            }
            const mfaDecision = await reserveAdminMfaAttempt({ adminId: admin.id });
            if (!mfaDecision.allowed) {
                respondMfaAttemptRefused(res, mfaDecision);
                return;
            }
            const candidate = await findMatchingAdminRecoveryCode(admin.recoveryCodes, String(req.body.recoveryCode));
            if (!candidate) {
                await recordAdminLoginFailure(email, ipAddress);
                await auditSignInFailure(req, admin, 'ADMIN_LOGIN_RECOVERY', '/admin/login/recovery', 'RECOVERY_CODE_INVALID');
                res.status(401).json({ success: false, error: { code: 'RECOVERY_CODE_INVALID', message: 'Recovery code is invalid or already used.' } });
                return;
            }
            const consumed = await prisma.adminRecoveryCode.updateMany({ where: { id: candidate.id, usedAt: null }, data: { usedAt: new Date() } });
            if (consumed.count !== 1) {
                await recordAdminLoginFailure(email, ipAddress);
                await auditSignInFailure(req, admin, 'ADMIN_LOGIN_RECOVERY', '/admin/login/recovery', 'RECOVERY_CODE_REUSED');
                res.status(401).json({ success: false, error: { code: 'RECOVERY_CODE_REUSED', message: 'Recovery code is invalid or already used.' } });
                return;
            }
            await bestEffort(clearAdminLoginFailures(email, ipAddress), 'clear-login-failures');
            await bestEffort(clearAdminMfaFailures(admin.id), 'clear-mfa-failures');
            const created = await createAdminSession({ adminUserId: admin.id, authLevel: AdminAuthLevel.RECOVERY, userAgent: requestUserAgent(req), ipAddress });
            await auditAdminSecurityMutation(signInActorRequest(req, admin, created.session), {
                action: 'ADMIN_LOGIN_RECOVERY',
                safePath: '/admin/login/recovery',
                result: { outcome: 'success' },
            });
            setSessionCookies(res, created.session.id, created.refreshToken);
            res.json({ success: true, data: { accessToken: issueAdminAccessToken(admin, created.session), recoveryRestricted: true, user: publicAdmin(admin) } });
        } catch (error) {
            if (error instanceof AdminAuthAttemptStoreUnavailableError) {
                logger.warn('Admin recovery login refused: attempt store unavailable', { requestId: req.requestId });
                respondAdminAuthUnavailable(res);
                return;
            }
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
    // The SPA hides controls by this list; the routes still enforce every permission.
    const permissions = req.adminUser ? ADMIN_ROLE_PERMISSIONS[req.adminUser.role] ?? [] : [];
    res.json({ success: true, data: { user: { ...req.adminUser, permissions }, authLevel: req.adminAuthLevel, sessionId: req.adminSessionId } });
});

router.get('/admin/security', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    const now = new Date();
    const [admin, recoveryCodes, trustedDevices] = await Promise.all([
        prisma.adminUser.findUnique({
            where: { id: req.adminUser.id },
            select: { totpEnabled: true, totpSecret: true, totpPendingSecret: true },
        }),
        prisma.adminRecoveryCode.findMany({
            where: { adminUserId: req.adminUser.id },
            select: { usedAt: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
        }),
        prisma.adminTrustedDevice.findMany({
            where: { adminUserId: req.adminUser.id, revokedAt: null, expiresAt: { gt: now } },
            select: { id: true, userAgent: true, createdAt: true, lastUsedAt: true, expiresAt: true },
            orderBy: { lastUsedAt: 'desc' },
        }),
    ]);
    if (!admin) {
        res.status(404).json({ success: false, error: { code: 'ADMIN_NOT_FOUND', message: 'Admin account was not found.' } });
        return;
    }
    const remainingCodes = recoveryCodes.filter((code) => !code.usedAt).length;
    res.json({
        success: true,
        data: {
            authenticator: {
                enabled: admin.totpEnabled && Boolean(admin.totpSecret),
                setupPending: Boolean(admin.totpPendingSecret),
                periodSeconds: 30,
                digits: 6,
            },
            recovery: {
                hasCodes: recoveryCodes.length > 0,
                remainingCodes,
                totalCodes: recoveryCodes.length,
                requiredCodes: ADMIN_RECOVERY_CODE_COUNT,
                lastRegeneratedAt: recoveryCodes[0]?.createdAt ?? null,
            },
            trustedDevices,
            enrollmentRequired: !admin.totpEnabled || !admin.totpSecret || remainingCodes !== ADMIN_RECOVERY_CODE_COUNT,
        },
    });
});

router.post('/admin/totp/setup', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    try {
        const admin = await prisma.adminUser.findUnique({ where: { id: req.adminUser.id } });
        if (!admin?.isActive) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_INACTIVE', message: 'Admin account is inactive.' } });
            return;
        }
        if (admin.totpEnabled && req.adminAuthLevel !== AdminAuthLevel.RECOVERY) {
            const stepUpAt = req.adminStepUpAt;
            if (!stepUpAt || Date.now() - stepUpAt.getTime() > 10 * 60_000) {
                res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'Enter a fresh authenticator code before replacing the authenticator.' } });
                return;
            }
        }
        const enrollment = createAdminTotpEnrollment(admin.email);
        await prisma.adminUser.update({
            where: { id: admin.id },
            data: { totpPendingSecret: enrollment.encryptedSecret },
        });
        const qrDataUrl = await QRCode.toDataURL(enrollment.otpauthUrl, {
            errorCorrectionLevel: 'M',
            margin: 2,
            width: 256,
        });
        res.json({
            success: true,
            data: {
                secret: enrollment.secret,
                otpauthUrl: enrollment.otpauthUrl,
                qrDataUrl,
                periodSeconds: 30,
                digits: 6,
            },
        });
    } catch (error) {
        logger.error('Admin authenticator setup failed', { requestId: req.requestId, error: error instanceof Error ? error.message : 'unknown' });
        res.status(500).json({ success: false, error: { code: 'ADMIN_TOTP_SETUP_FAILED', message: 'Authenticator setup could not be started.' } });
    }
});

router.post('/admin/totp/enable',
    authenticateAdmin,
    body('totpCode').matches(/^\d{6}$/),
    async (req: Request, res: Response) => {
        if (!req.adminUser || !req.adminSessionId) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
            return;
        }
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A valid authenticator code is required.' } });
            return;
        }
        try {
            if (!await reserveSessionMfaAttempt(req, res, 'ADMIN_TOTP_ENABLED', '/admin/totp/enable')) return;
            const pendingAdmin = await prisma.adminUser.findFirst({
                where: { id: req.adminUser.id, isActive: true },
            });
            if (!pendingAdmin?.totpPendingSecret) {
                throw new AdminAuthMutationError(409, 'ADMIN_TOTP_SETUP_REQUIRED', 'Start authenticator setup before verification.');
            }
            const verified = verifyAdminTotp({
                token: String(req.body.totpCode),
                encryptedSecret: pendingAdmin.totpPendingSecret,
            });
            if (!verified.valid) {
                throw new AdminAuthMutationError(401, 'ADMIN_TOTP_INVALID', 'Authenticator code is invalid.');
            }
            const recovery = await createAdminRecoveryCodes(pendingAdmin.id);
            const now = new Date();
            const result = await prisma.$transaction(async (tx) => {
                const installed = await tx.adminUser.updateMany({
                    where: {
                        id: pendingAdmin.id,
                        isActive: true,
                        securityVersion: pendingAdmin.securityVersion,
                        totpPendingSecret: pendingAdmin.totpPendingSecret,
                    },
                    data: {
                        totpSecret: pendingAdmin.totpPendingSecret,
                        totpPendingSecret: null,
                        totpEnabled: true,
                        totpLastUsedStep: verified.timeStep,
                        securityVersion: { increment: 1 },
                    },
                });
                if (installed.count !== 1) {
                    throw new AdminAuthMutationError(409, 'ADMIN_TOTP_SETUP_CHANGED', 'Authenticator setup changed; start again.');
                }
                await tx.adminRecoveryCode.deleteMany({ where: { adminUserId: pendingAdmin.id } });
                await tx.adminRecoveryCode.createMany({ data: recovery.rows });
                await tx.adminTrustedDevice.updateMany({
                    where: { adminUserId: pendingAdmin.id, revokedAt: null },
                    data: { revokedAt: now, revokeReason: 'authenticator_replaced' },
                });
                await tx.adminSession.updateMany({
                    where: { adminUserId: pendingAdmin.id, id: { not: req.adminSessionId! }, revokedAt: null },
                    data: { revokedAt: now, revokeReason: 'authenticator_replaced' },
                });
                const upgraded = await tx.adminSession.updateMany({
                    where: { id: req.adminSessionId, adminUserId: pendingAdmin.id, revokedAt: null },
                    data: { authLevel: AdminAuthLevel.PASSWORD_TOTP, stepUpAt: now },
                });
                if (upgraded.count !== 1) {
                    throw new AdminAuthMutationError(401, 'ADMIN_SESSION_REQUIRED', 'Admin session is no longer active.');
                }
                const [admin, session] = await Promise.all([
                    tx.adminUser.findUnique({ where: { id: pendingAdmin.id } }),
                    tx.adminSession.findUnique({ where: { id: req.adminSessionId! } }),
                ]);
                if (!admin || !session) throw new AdminAuthMutationError(401, 'ADMIN_SESSION_REQUIRED', 'Admin session is no longer active.');
                await auditAdminSecurityMutation(req, {
                    action: 'ADMIN_TOTP_ENABLED',
                    safePath: '/admin/totp/enable',
                    before: { authenticatorEnabled: pendingAdmin.totpEnabled },
                    after: { authenticatorEnabled: true, recoveryCodeCount: ADMIN_RECOVERY_CODE_COUNT },
                    result: { outcome: 'success' },
                }, tx);
                return { admin, session };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
            clearTrustedDeviceCookie(res);
            await bestEffort(releaseAdminMfaSessionAttempt(req.adminUser!.id, req.adminSessionId!), 'clear-mfa-failures');
            res.json({
                success: true,
                data: {
                    accessToken: issueAdminAccessToken(result.admin, result.session),
                    authLevel: AdminAuthLevel.PASSWORD_TOTP,
                    recoveryRestricted: false,
                    recoveryCodes: recovery.codes,
                },
            });
        } catch (error) {
            if (error instanceof AdminAuthAttemptStoreUnavailableError) {
                logger.warn('Admin authenticator enrolment refused: attempt store unavailable', { requestId: req.requestId });
                respondAdminAuthUnavailable(res);
                return;
            }
            if (error instanceof AdminAuditPersistenceError) {
                auditUnavailable(res);
                return;
            }
            const failure = error instanceof AdminAuthMutationError
                ? error
                : new AdminAuthMutationError(500, 'ADMIN_TOTP_ENABLE_FAILED', 'Authenticator setup could not be completed.');
            if (error instanceof AdminAuthMutationError) await auditSessionMfaFailure(req, 'ADMIN_TOTP_ENABLED', '/admin/totp/enable', failure.code);
            res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
        }
    },
);

router.post('/admin/totp/step-up',
    authenticateAdmin,
    body('totpCode').matches(/^\d{6}$/),
    async (req: Request, res: Response) => {
        if (!req.adminUser || !req.adminSessionId || req.adminAuthLevel !== AdminAuthLevel.PASSWORD_TOTP) {
            res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'A full authenticator session is required.' } });
            return;
        }
        if (!validationResult(req).isEmpty()) {
            res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A valid authenticator code is required.' } });
            return;
        }
        try {
            if (!await reserveSessionMfaAttempt(req, res, 'ADMIN_SESSION_TOTP_STEP_UP', '/admin/totp/step-up')) return;
            const now = new Date();
            const result = await prisma.$transaction(async (tx) => {
                const admin = await tx.adminUser.findFirst({ where: { id: req.adminUser!.id, isActive: true, totpEnabled: true } });
                if (!admin?.totpSecret) throw new AdminAuthMutationError(401, 'ADMIN_TOTP_INVALID', 'Authenticator code is invalid.');
                const verified = verifyAdminTotp({
                    token: String(req.body.totpCode),
                    encryptedSecret: admin.totpSecret,
                    afterTimeStep: admin.totpLastUsedStep,
                });
                if (!verified.valid) throw new AdminAuthMutationError(401, 'ADMIN_TOTP_INVALID', 'Authenticator code is invalid or already used.');
                const accepted = await tx.adminUser.updateMany({
                    where: { id: admin.id, totpLastUsedStep: admin.totpLastUsedStep, securityVersion: admin.securityVersion },
                    data: { totpLastUsedStep: verified.timeStep },
                });
                const updated = await tx.adminSession.updateMany({
                    where: { id: req.adminSessionId!, adminUserId: admin.id, revokedAt: null },
                    data: { stepUpAt: now },
                });
                if (accepted.count !== 1 || updated.count !== 1) {
                    throw new AdminAuthMutationError(401, 'ADMIN_TOTP_REPLAYED', 'Authenticator code is invalid or already used.');
                }
                const session = await tx.adminSession.findUnique({ where: { id: req.adminSessionId! } });
                if (!session) throw new AdminAuthMutationError(401, 'ADMIN_SESSION_REQUIRED', 'Admin session is no longer active.');
                await auditAdminSecurityMutation(req, {
                    action: 'ADMIN_SESSION_TOTP_STEP_UP',
                    safePath: '/admin/totp/step-up',
                    before: { stepUpFresh: false },
                    after: { stepUpFresh: true },
                    result: { outcome: 'success' },
                }, tx);
                return { admin, session, stepUpAt: now };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
            await bestEffort(releaseAdminMfaSessionAttempt(req.adminUser!.id, req.adminSessionId!), 'clear-mfa-failures');
            res.json({ success: true, data: { accessToken: issueAdminAccessToken(result.admin, result.session), stepUpAt: result.stepUpAt } });
        } catch (error) {
            if (error instanceof AdminAuthAttemptStoreUnavailableError) {
                logger.warn('Admin step-up refused: attempt store unavailable', { requestId: req.requestId });
                respondAdminAuthUnavailable(res);
                return;
            }
            if (error instanceof AdminAuditPersistenceError) {
                auditUnavailable(res);
                return;
            }
            const failure = error instanceof AdminAuthMutationError
                ? error
                : new AdminAuthMutationError(401, 'ADMIN_TOTP_INVALID', 'Authenticator verification failed.');
            await auditSessionMfaFailure(req, 'ADMIN_SESSION_TOTP_STEP_UP', '/admin/totp/step-up', failure.code);
            res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
        }
    },
);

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

// Enrolling a passkey refreshes step-up, so an admin who already has a second
// factor must prove it first (as TOTP setup does); otherwise a hijacked session
// with a stale step-up could mint its own step-up and keep a persistent passkey.
async function rejectPasskeyEnrollmentWithoutStepUp(req: Request, res: Response): Promise<boolean> {
    if (req.adminAuthLevel === AdminAuthLevel.RECOVERY) return false;
    const [admin, passkeys] = await Promise.all([
        prisma.adminUser.findUnique({ where: { id: req.adminUser!.id }, select: { totpEnabled: true } }),
        prisma.adminWebAuthnCredential.count({ where: { adminUserId: req.adminUser!.id } }),
    ]);
    if (!admin?.totpEnabled && passkeys === 0) return false;
    const stepUpAt = req.adminStepUpAt;
    if (stepUpAt && Date.now() - stepUpAt.getTime() <= DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS) return false;
    res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'Verify your existing authenticator before adding a passkey.' } });
    return true;
}

router.post('/admin/passkeys/options', authenticateAdmin, async (req: Request, res: Response) => {
    if (!req.adminUser || !req.adminSessionId) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    try {
        if (await rejectPasskeyEnrollmentWithoutStepUp(req, res)) return;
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
        if (await rejectPasskeyEnrollmentWithoutStepUp(req, res)) return;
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

router.post('/admin/recovery-codes/regenerate', authenticateAdmin, body('totpCode').matches(/^\d{6}$/), async (req: Request, res: Response) => {
    const adminId = req.adminUser?.id;
    if (!adminId || !req.adminSessionId || req.adminAuthLevel !== AdminAuthLevel.PASSWORD_TOTP) {
        res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'A full authenticator session is required.' } });
        return;
    }
    if (!validationResult(req).isEmpty()) {
        res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'A valid authenticator code is required.' } });
        return;
    }
    try {
        if (!await reserveSessionMfaAttempt(req, res, 'ADMIN_RECOVERY_CODES_REGENERATE', '/admin/recovery-codes/regenerate')) return;
        const admin = await prisma.adminUser.findFirst({ where: { id: adminId, isActive: true, totpEnabled: true } });
        if (!admin?.totpSecret) throw new AdminAuthMutationError(401, 'ADMIN_TOTP_INVALID', 'Authenticator code is invalid.');
        const verified = verifyAdminTotp({ token: String(req.body.totpCode), encryptedSecret: admin.totpSecret, afterTimeStep: admin.totpLastUsedStep });
        if (!verified.valid) throw new AdminAuthMutationError(401, 'ADMIN_TOTP_INVALID', 'Authenticator code is invalid or already used.');
        const recovery = await createAdminRecoveryCodes(adminId);
        const now = new Date();
        await prisma.$transaction(async (tx) => {
            const accepted = await tx.adminUser.updateMany({
                where: { id: admin.id, securityVersion: admin.securityVersion, totpLastUsedStep: admin.totpLastUsedStep },
                data: { totpLastUsedStep: verified.timeStep },
            });
            if (accepted.count !== 1) throw new AdminAuthMutationError(401, 'ADMIN_TOTP_REPLAYED', 'Authenticator code is invalid or already used.');
            const deleted = await tx.adminRecoveryCode.deleteMany({ where: { adminUserId: adminId } });
            await tx.adminRecoveryCode.createMany({ data: recovery.rows });
            await tx.adminSession.updateMany({
                where: { id: req.adminSessionId!, adminUserId: adminId, revokedAt: null },
                data: { stepUpAt: now },
            });
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_RECOVERY_CODES_REGENERATE',
                safePath: '/admin/recovery-codes/regenerate',
                before: { activeCodeCount: deleted.count },
                after: { activeCodeCount: recovery.codes.length },
                result: { outcome: 'success' },
            }, tx);
        });
        await bestEffort(releaseAdminMfaSessionAttempt(req.adminUser!.id, req.adminSessionId!), 'clear-mfa-failures');
        res.json({ success: true, data: { codes: recovery.codes } });
    } catch (error) {
        if (error instanceof AdminAuthAttemptStoreUnavailableError) {
            logger.warn('Admin recovery-code regeneration refused: attempt store unavailable', { requestId: req.requestId });
            respondAdminAuthUnavailable(res);
            return;
        }
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        if (error instanceof AdminAuthMutationError) {
            await auditSessionMfaFailure(req, 'ADMIN_RECOVERY_CODES_REGENERATE', '/admin/recovery-codes/regenerate', error.code);
            res.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.safeMessage } });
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

router.delete('/admin/trusted-devices/:deviceId', authenticateAdmin, redactedAuditedStepUp('ADMIN_TRUSTED_DEVICE_REVOKE', '/admin/trusted-devices/:deviceId'), async (req: Request, res: Response) => {
    if (!req.adminUser) {
        res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
        return;
    }
    try {
        await prisma.$transaction(async (tx) => {
            const revoked = await tx.adminTrustedDevice.updateMany({
                where: { id: req.params.deviceId, adminUserId: req.adminUser!.id, revokedAt: null },
                data: { revokedAt: new Date(), revokeReason: 'user_revocation' },
            });
            if (revoked.count !== 1) {
                throw new AdminAuthMutationError(404, 'ADMIN_TRUSTED_DEVICE_NOT_FOUND', 'Trusted device not found.');
            }
            await auditAdminSecurityMutation(req, {
                action: 'ADMIN_TRUSTED_DEVICE_REVOKE',
                safePath: '/admin/trusted-devices/:deviceId',
                before: { active: true },
                after: { active: false },
                result: { outcome: 'success' },
            }, tx);
        });
        // Clearing the current browser's cookie is conservative even when a
        // different device was selected; it never grants additional trust.
        clearTrustedDeviceCookie(res);
        res.json({ success: true, data: { revoked: true } });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            auditUnavailable(res);
            return;
        }
        const failure = error instanceof AdminAuthMutationError
            ? error
            : new AdminAuthMutationError(500, 'ADMIN_TRUSTED_DEVICE_REVOKE_FAILED', 'Trusted device could not be revoked.');
        res.status(failure.statusCode).json({ success: false, error: { code: failure.code, message: failure.safeMessage } });
    }
});

export default router;
