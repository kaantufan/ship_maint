import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { body, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { config } from '../config';
import {authenticate, requireRole} from '../middleware';
import { invalidateUserCache } from '../middleware/auth';
import { trackError } from '../middleware/errorTracker';
import {
    LogAction,
    MaintenanceStatus,
    NotificationOutboxChannel,
    NotificationOutboxStatus,
    Prisma,
    UserStatus,
} from '@prisma/client';
import { getRoleCapabilities } from '../config/rbac';
import { getActorCapabilities } from '../services/capabilityService';
import {
    authService,
    DeviceLimitReachedError,
    RefreshAlreadyRotatedError,
} from '../services/authService';
import { passwordResetTokenDigest, sendNewDeviceAlert } from '../services/emailService';
import { generateSecret, generateURI, verifySync } from 'otplib';
import QRCode from 'qrcode';
import { verifyTurnstile } from '../services/turnstileService';
import logger from '../config/logger';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    buildUserAuthorizationVersion,
    bumpUserAuthorizationUpdatedAt,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { getAccessibleFacilityIds } from '../services/facilityScopeService';
import {
    PASSWORD_POLICY_MESSAGE,
    PASSWORD_POLICY_PATTERN,
    satisfiesPasswordPolicy,
} from '../utils/passwordPolicy';
import { USER_ACCESS_TOKEN_VERIFY_OPTIONS } from '../config/userAccessTokenContract';
import { writeAdminAudit } from '../services/adminAuditService';
import { RevocationStoreUnavailableError } from '../services/cacheInvalidator';
import { runUserAuthorizationMutation } from '../services/authorizationBarrierService';
import { HttpError } from '../utils/errors';
import {
    clearUserAuthCookies as clearAuthCookies,
    setUserAuthCookies as setAuthCookies,
} from '../utils/userAuthCookies';

const router = Router();

function authorizationMutationError(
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

/**
 * SECURITY: constant-time login.
 *
 * Pre-computed bcrypt hash of a random 32-byte string nobody knows. Used to
 * burn ~80–150ms of CPU in the user-not-found / inactive / pending / rejected
 * branches so an attacker cannot tell "user exists, wrong password" from
 * "user does not exist" by measuring response time.
 *
 * Generated once with: bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 12)
 * Cost factor MUST match the production bcrypt cost (currently 12, #16).
 */
const DUMMY_BCRYPT_HASH =
    '$2a$12$hiTnEPRq8F9zp0gIwMLFR.VtWRIIbd.MZ/6U0A4CPs4y3plPC7hi6';

// ============================================
// LOGIN (tenant-scoped) — supports email or username
// ============================================
router.post('/login',
    body('identifier').trim().isLength({ min: 2 }).withMessage('Email or username is required'),
    body('password').isLength({ min: 8 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }

            const { identifier, password, turnstileToken } = req.body;
            const isEmail = identifier.includes('@');
            const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
            const userAgent = req.headers['user-agent'] || '';

            // Cloudflare Turnstile bot protection (active when TURNSTILE_SECRET_KEY set)
            const turnstileResult = await verifyTurnstile(turnstileToken, ipAddress, 'user-login');
            if (!turnstileResult.success) {
                logger.warn('[Login] Turnstile verification failed', {
                    identifier,
                    ipAddress,
                    reason: turnstileResult.reason});
                res.status(400).json({
                    success: false,
                    error: 'Bot doğrulaması başarısız. Lütfen sayfayı yenileyin ve tekrar deneyin.',
                    code: 'TURNSTILE_FAILED'});
                return;
            }

            // Brute-force protection (use identifier as key)
            const lockCheck = await authService.checkAccountLock(identifier, ipAddress);
            if (lockCheck.locked) {
                const retryMinutes = Math.ceil((lockCheck.retryAfterMs || 0) / 60000);
                logger.warn('Account locked due to too many failed attempts', { identifier, ipAddress });
                res.status(429).json({ 
                    success: false, 
                    error: `Account temporarily locked. Try again in ${retryMinutes} minutes.`,
                    code: 'ACCOUNT_LOCKED'
                });
                return;
            }

            // Scope login to tenant if resolved from subdomain
            const companySelect = {
                id: true,
                name: true,
                isActive: true,
                logoUrl: true,
                terminology: true,
                status: true,
                subscriptionEndDate: true,
                trialEndsAt: true,
            };
            const userInclude = {
                company: { select: companySelect },
                rank: {
                    select: {
                        id: true,
                        name: true,
                        level: true,
                        canApprove: true,
                        permissions: true,
                        canManagePersonnel: true,
                        maxManageableLevel: true,
                        canAssignPermissions: true,
                        canCreateRanks: true,
                        department: true,
                    }
                }
            };
            let user;

            // Step 1: try strict tenant-scoped lookup (subdomain matched a real tenant)
            if (req.tenantId) {
                if (isEmail) {
                    user = await prisma.user.findUnique({
                        where: { email_companyId: { email: identifier, companyId: req.tenantId } },
                        include: userInclude
                    });
                } else {
                    user = await prisma.user.findUnique({
                        where: { username_companyId: { username: identifier.toLowerCase(), companyId: req.tenantId } },
                        include: userInclude
                    });
                }
            }

            // Step 2: tenantless fallback — ONLY when req.tenantId is undefined.
            // This covers the app.neryth.com shared shell (no subdomain → no tenant
            // context). When the subdomain resolves to a real tenant we deliberately
            // skip this lookup.
            //
            // P1-1 FIX (2026-05-23, sec_auditor_cia):
            //   Previous unconditional fallback let an attacker stand up
            //   evil.neryth.com, lure a victim to it, and the victim's real
            //   credentials silently authenticated against their actual tenant
            //   while the UI displayed evil's branding — a clean phishing vector.
            //   We now refuse to look outside the claimed tenant. Subdomain says
            //   X → only X's users are eligible to authenticate here.
            //
            // The tenantless path is still safe because:
            //   1. The JWT issued below contains user.companyId (real tenant).
            //   2. tenantPrisma extension auto-scopes every subsequent query.
            //   (See backend/src/__tests__/tenantIsolation.appSubdomain.test.ts.)
            if (!user && !req.tenantId) {
                if (isEmail) {
                    user = await prisma.user.findFirst({
                        where: { email: identifier, deletedAt: null },
                        include: userInclude,
                        orderBy: { createdAt: 'desc' }
                    });
                } else {
                    user = await prisma.user.findFirst({
                        where: { username: identifier.toLowerCase(), deletedAt: null },
                        include: userInclude,
                        orderBy: { createdAt: 'desc' }
                    });
                }
            }

            if (!user || !user.isActive) {
                // Constant-time guard: burn the same bcrypt CPU we'd spend on a
                // real user so the attacker cannot tell "no such user" from
                // "user exists, wrong password" via response timing.
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(identifier, ipAddress, false, req.tenantId, userAgent);
                trackError({
                    type: 'LOGIN_FAILED',
                    severity: 'warning',
                    message: 'User not found or inactive',
                    endpoint: '/api/auth/login',
                    method: 'POST',
                    statusCode: 401,
                    companyId: req.tenantId || null,
                    ipAddress,
                    userAgent,
                    metadata: { attemptedEmail: identifier, reason: 'USER_NOT_FOUND' }
                });
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            if (!isCompanyAuthenticationEligible(user.company)) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                res.status(401).json({ success: false, error: 'Company account is inactive' });
                return;
            }

            // Authentication eligibility must be resolved before any device
            // session is updated or evicted. Token issuance applies the same
            // policy as a final TOCTOU guard; keeping the route check generic
            // prevents APPROVED-but-unverified users from reaching that guard
            // as a 500 after mutating device state.
            if (user.status === UserStatus.REJECTED) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                res.status(401).json({ success: false, error: 'Account has been rejected. Contact your administrator.', code: 'ACCOUNT_REJECTED' });
                return;
            }

            if (!isUserAuthenticationEligible(user)) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                res.status(401).json({
                    success: false,
                    error: 'Account pending approval. Please verify your email first.',
                    code: 'ACCOUNT_PENDING',
                });
                return;
            }

            const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
            if (!isPasswordValid) {
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                trackError({
                    type: 'LOGIN_FAILED',
                    severity: 'warning',
                    message: 'Invalid credentials',
                    endpoint: '/api/auth/login',
                    method: 'POST',
                    statusCode: 401,
                    userId: user.id,
                    companyId: user.companyId,
                    ipAddress,
                    userAgent,
                    metadata: { attemptedEmail: identifier, reason: 'INVALID_PASSWORD' }
                });
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            // Credential re-check, refresh-token creation and device limit
            // and device linkage are one user-row-locked transaction. This is
            // the commit point for a login; no partial eviction or orphan token
            // can survive a failure or a concurrent password/device operation.
            const tokens = await authService.generateLoginSession(
                user.id,
                user.companyId,
                password,
                req,
            );
            if (!tokens) {
                await authService.recordLoginAttempt(
                    identifier,
                    ipAddress,
                    false,
                    user.companyId,
                    userAgent,
                );
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }
            const { isNewDevice, deviceInfo, user: currentUser } = tokens;
            if (isNewDevice) {
                sendNewDeviceAlert(currentUser.email, deviceInfo, ipAddress, currentUser.name)
                    .catch((err) => logger.warn('Failed to send device alert', { error: err }));
            }

            // Record successful login
            await authService.recordLoginAttempt(identifier, ipAddress, true, user.companyId, userAgent);

            // Set httpOnly cookies
            setAuthCookies(res, tokens.accessToken, tokens.refreshToken, req.hostname);

            logger.info('User logged in', {
                userId: currentUser.id,
                tenantId: currentUser.companyId,
                isNewDevice,
            });

            res.json({
                success: true,
                data: {
                    user: {
                        id: currentUser.id,
                        email: currentUser.email,
                        username: currentUser.username,
                        name: currentUser.name,
                        role: currentUser.role,
                        rankId: currentUser.rankId,
                        rank: currentUser.rank,
                        companyId: currentUser.companyId,
                        companyName: currentUser.company.name,
                        terminology: currentUser.company.terminology || {},
                        emailVerified: currentUser.emailVerified,
                        sessionType: 'user'
                    }
                }
            });
        } catch (error) {
            if (error instanceof DeviceLimitReachedError) {
                res.status(409).json({
                    error: {
                        code: error.code,
                        message: `Active device limit reached (${error.maxDevices}). Remove a device and try again.`,
                    },
                });
                return;
            }
            logger.error('Login error', { error });
            res.status(500).json({ success: false, error: 'Login failed' });
        }
    }
);

// ============================================
// REFRESH TOKEN
// ============================================
router.post('/refresh',
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({
                error: { code: 'VALIDATION_ERROR', message: 'Request body must be empty' },
            });
            return;
        }
        const refreshToken = req.cookies?.refresh_token;

        if (!refreshToken) {
            res.status(401).json({ success: false, error: 'No refresh token provided' });
            return;
        }

        const tokens = await authService.refreshTokens(refreshToken, req);

        if (!tokens) {
            clearAuthCookies(res, req.hostname);
            res.status(401).json({ success: false, error: 'Invalid or expired refresh token' });
            return;
        }

        setAuthCookies(res, tokens.accessToken, tokens.refreshToken, req.hostname);

        res.json({
            success: true,
            data: null
        });
    } catch (error) {
        if (error instanceof RefreshAlreadyRotatedError) {
            res.status(409).json({
                error: {
                    code: error.code,
                    message: 'Session was refreshed in another tab. Retry with the current cookie.',
                },
            });
            return;
        }
        logger.error('Token refresh error', { error });
        res.status(500).json({ success: false, error: 'Token refresh failed' });
    }
    }
);

// ============================================
// LOGOUT (server-side session invalidation)
// ============================================
router.post('/logout',
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({
                error: { code: 'VALIDATION_ERROR', message: 'Request body must be empty' },
            });
            return;
        }
        const refreshToken = req.cookies?.refresh_token;

        // Read access token from cookie OR Authorization header (API clients)
        let accessToken: string | undefined = req.cookies?.access_token;
        if (!accessToken) {
            const authHeader = req.headers.authorization;
            if (authHeader && authHeader.startsWith('Bearer ')) {
                accessToken = authHeader.substring(7);
            }
        }

        let accessPrincipal: {
            userId: string;
            companyId: string;
            type: 'user' | 'impersonation';
        } | undefined;

        // Verify claims before choosing the tenant whose durable audit boundary
        // authorizes the access-token side effects below.
        if (accessToken) {
            try {
                const decoded = jwt.verify(
                    accessToken,
                    config.jwtSecret,
                    USER_ACCESS_TOKEN_VERIFY_OPTIONS,
                ) as {
                    userId?: string;
                    companyId?: string;
                    type?: string;
                };
                if (
                    (decoded.type === 'user' || decoded.type === 'impersonation')
                    && typeof decoded.userId === 'string'
                    && typeof decoded.companyId === 'string'
                ) {
                    accessPrincipal = {
                        userId: decoded.userId,
                        companyId: decoded.companyId,
                        type: decoded.type,
                    };
                }
            } catch {
                // Ignore malformed/expired tokens. Never use unverified claims
                // to select another user's sockets for disconnection.
            }
        }

        if (accessPrincipal) {
            const principal = accessPrincipal;
            const tenantDb = getTenantPrisma(principal.companyId);
            await tenantDb.$transaction(async (tx) => {
                await tx.activityLog.create({
                    data: {
                        userId: principal.userId,
                        action: LogAction.LOGOUT,
                        entityType: 'User',
                        entityId: principal.userId,
                        description: 'USER_ACCESS_LOGOUT_REQUESTED',
                        companyId: principal.companyId,
                        ipAddress: req.ip,
                        eventCode: 'USER_ACCESS_LOGOUT_REQUESTED',
                        category: 'USER_SESSION',
                        requestId: req.requestId,
                        outcome: 'ATTEMPTED',
                        metadata: {
                            securityEvent: true,
                            credentialType: principal.type,
                        },
                    },
                });
            });
        }

        // Keep the durable mutation boundary unconditional so future callers do
        // not silently turn a missing cookie into an unaudited conditional path.
        await authService.revokeToken(refreshToken ?? '');

        // External denylist/cache/socket effects run only after every durable
        // boundary above succeeds. Failures therefore leave cookies untouched.
        if (accessToken && accessPrincipal) {
            try {
                const globallyRevoked = await authService.revokeAccessTokenStrict(accessToken);
                if (!globallyRevoked) {
                    throw new RevocationStoreUnavailableError(
                        'Access-token revocation could not be confirmed',
                    );
                }
            } catch (error) {
                if (!(error instanceof RevocationStoreUnavailableError)) throw error;
                const principal = accessPrincipal;
                const tenantDb = getTenantPrisma(principal.companyId);
                await tenantDb.$transaction(async (tx) => {
                    await tx.activityLog.create({
                        data: {
                            userId: principal.userId,
                            action: LogAction.LOGOUT,
                            entityType: 'User',
                            entityId: principal.userId,
                            description: 'USER_ACCESS_LOGOUT_DEGRADED',
                            companyId: principal.companyId,
                            ipAddress: req.ip,
                            eventCode: 'USER_ACCESS_LOGOUT_DEGRADED',
                            category: 'USER_SESSION',
                            requestId: req.requestId,
                            outcome: 'FAILED',
                            metadata: {
                                securityEvent: true,
                                credentialType: principal.type,
                                failureCode: error.code,
                            },
                        },
                    });
                });
                res.status(503).json({
                    error: {
                        code: 'ACCESS_TOKEN_REVOCATION_UNAVAILABLE',
                        message: 'Logout could not be confirmed across all instances. Retry shortly.',
                    },
                });
                return;
            }
            if (accessPrincipal.type === 'user') {
                invalidateUserCache(accessPrincipal.userId);
                disconnectPersonnelSockets(
                    accessPrincipal.companyId,
                    [accessPrincipal.userId],
                    'session-logged-out',
                );
            }

            const tenantDb = getTenantPrisma(accessPrincipal.companyId);
            await tenantDb.$transaction(async (tx) => {
                await tx.activityLog.create({
                    data: {
                        userId: accessPrincipal.userId,
                        action: LogAction.LOGOUT,
                        entityType: 'User',
                        entityId: accessPrincipal.userId,
                        description: 'USER_ACCESS_LOGOUT_COMPLETED',
                        companyId: accessPrincipal.companyId,
                        ipAddress: req.ip,
                        eventCode: 'USER_ACCESS_LOGOUT_COMPLETED',
                        category: 'USER_SESSION',
                        requestId: req.requestId,
                        outcome: 'SUCCESS',
                        metadata: {
                            securityEvent: true,
                            credentialType: accessPrincipal.type,
                        },
                    },
                });
            });
        }

        clearAuthCookies(res, req.hostname);
        res.json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
        logger.error('Logout failed', { error });
        res.status(500).json({
            error: { code: 'LOGOUT_FAILED', message: 'Failed to logout' },
        });
    }
    }
);

// ============================================
// LOGOUT ALL DEVICES
// ============================================
router.post('/logout-all',
    authenticate,
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({
                error: { code: 'VALIDATION_ERROR', message: 'Request body must be empty' },
            });
            return;
        }
        const db = getTenantPrisma(req.user!.companyId);
        await runUserAuthorizationMutation(db, req.user!.companyId, req.user!.id, async (tx, beginBarrier) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id" FROM "users"
                WHERE "companyId" = ${req.user!.companyId} AND "id" = ${req.user!.id}
                FOR UPDATE
            `);
            await beginBarrier();
            await bumpUserAuthorizationUpdatedAt(
                tx,
                req.user!.companyId,
                req.user!.id,
            );
            await tx.refreshToken.updateMany({
                where: {
                    userId: req.user!.id,
                    companyId: req.user!.companyId,
                    revokedAt: null,
                },
                data: { revokedAt: new Date() },
            });
            await tx.deviceSession.updateMany({
                where: {
                    userId: req.user!.id,
                    companyId: req.user!.companyId,
                    isActive: true,
                },
                data: { isActive: false },
            });
            await tx.activityLog.create({
                data: {
                    userId: req.user!.id,
                    action: LogAction.LOGOUT,
                    entityType: 'Session',
                    entityId: req.user!.id,
                    description: 'USER_ALL_SESSIONS_REVOKED',
                    companyId: req.user!.companyId,
                    ipAddress: req.ip,
                    eventCode: 'USER_ALL_SESSIONS_REVOKED',
                    category: 'USER_SESSION',
                    requestId: req.requestId,
                    outcome: 'SUCCESS',
                    metadata: { securityEvent: true },
                },
            });
            return { changed: true, value: true };
        });
        // Clear cache on all instances (R3 hardening, V7.2)
        invalidateUserCache(req.user!.id);
        disconnectPersonnelSockets(
            req.user!.companyId,
            [req.user!.id],
            'all-sessions-logged-out',
        );
        clearAuthCookies(res, req.hostname);
        logger.info('User logged out from all devices', { userId: req.user!.id });
        res.json({ success: true, message: 'Logged out from all devices' });
    } catch (error: unknown) {
        authorizationMutationError(
            res,
            error,
            'LOGOUT_ALL_FAILED',
            'Failed to logout from all devices',
        );
    }
    }
);

// ============================================
// ADMIN 2FA TOTP — setup, verify-and-enable, disable (P0-4)
// ============================================
import { authenticateAdmin, requireAdminStepUp } from '../middleware/auth';

router.post('/admin/2fa/setup',
    authenticateAdmin,
    requireAdminStepUp,
    body().custom((value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({
                error: { code: 'VALIDATION_ERROR', message: 'Request body must be empty' },
            });
            return;
        }
        const adminId = (req as any).adminUser?.id;
        if (!adminId) { res.status(401).json({ success: false, error: 'Not authenticated' }); return; }
        const adminUser = await prisma.adminUser.findUnique({ where: { id: adminId } });
        if (!adminUser || !adminUser.isActive) { res.status(404).json({ success: false, error: 'Admin not found' }); return; }
        if (adminUser.totpEnabled) { res.status(409).json({ success: false, error: '2FA already enabled' }); return; }

        const secret = generateSecret();
        const otpauthUrl = generateURI({ label: adminUser.email, issuer: 'Neryth Admin', secret });
        const qrDataUrl = await QRCode.toDataURL(otpauthUrl);
        const transitioned = await prisma.$transaction(async (tx) => {
            // Exact compare-and-swap protects both enrollment races:
            // - verify may enable the secret read above while QR generation runs;
            // - a parallel setup may replace the same pending secret first.
            // The losing request must never return a secret that was not stored.
            const update = await tx.adminUser.updateMany({
                where: {
                    id: adminId,
                    isActive: true,
                    securityVersion: adminUser.securityVersion,
                    totpEnabled: false,
                    totpSecret: adminUser.totpSecret,
                },
                data: { totpSecret: secret, totpEnabled: false },
            });
            if (update.count !== 1) return false;
            await writeAdminAudit({
                actor: {
                    id: req.adminUser!.id,
                    email: req.adminUser!.email,
                    role: req.adminUser!.role,
                    authLevel: req.adminAuthLevel,
                    ipAddress: req.ip,
                },
                sessionId: req.adminSessionId,
                requestId: req.requestId,
                action: 'ADMIN_2FA_SETUP_STARTED',
                target: {
                    userId: adminId,
                    description: 'Platform admin started TOTP enrollment',
                    metadata: { factorType: 'TOTP' },
                },
                result: { status: 'committed' },
            }, tx);
            return true;
        });
        if (!transitioned) {
            res.status(409).json({ success: false, error: '2FA state changed; start setup again' });
            return;
        }

        res.json({ success: true, data: { secret, otpauthUrl, qrDataUrl } });
    } catch (error) {
        logger.error('Admin 2FA setup error', { error });
        res.status(500).json({ success: false, error: 'Failed to start 2FA setup' });
    }
    }
);

router.post('/admin/2fa/verify',
    authenticateAdmin,
    requireAdminStepUp,
    body('totpCode').isLength({ min: 6, max: 8 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) { res.status(400).json({ success: false, error: 'Invalid totpCode' }); return; }
            const adminId = (req as any).adminUser?.id;
            const { totpCode } = req.body;
            const adminUser = await prisma.adminUser.findUnique({ where: { id: adminId } });
            if (!adminUser || !adminUser.isActive || !adminUser.totpSecret) { res.status(400).json({ success: false, error: 'No 2FA setup in progress' }); return; }
            const valid = verifySync({ token: totpCode, secret: adminUser.totpSecret, strategy: 'totp' }).valid;
            if (!valid) { res.status(401).json({ success: false, error: 'Invalid TOTP code' }); return; }

            const transitioned = await prisma.$transaction(async (tx) => {
                const update = await tx.adminUser.updateMany({
                    where: {
                        id: adminId,
                        isActive: true,
                        securityVersion: adminUser.securityVersion,
                        totpEnabled: false,
                        totpSecret: adminUser.totpSecret,
                    },
                    data: { totpEnabled: true },
                });
                if (update.count !== 1) return false;
                await writeAdminAudit({
                    actor: {
                        id: req.adminUser!.id,
                        email: req.adminUser!.email,
                        role: req.adminUser!.role,
                        authLevel: req.adminAuthLevel,
                        ipAddress: req.ip,
                    },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'ADMIN_2FA_ENABLED',
                    target: {
                        userId: adminId,
                        description: 'Platform admin enabled TOTP authentication',
                        metadata: { factorType: 'TOTP' },
                    },
                    result: { status: 'committed' },
                }, tx);
                return true;
            });
            if (!transitioned) {
                res.status(409).json({ success: false, error: '2FA state changed; retry with the current setup' });
                return;
            }
            res.json({ success: true, message: '2FA enabled' });
        } catch (error) {
            logger.error('Admin 2FA verify error', { error });
            res.status(500).json({ success: false, error: 'Failed to verify 2FA' });
        }
    }
);

router.post('/admin/2fa/disable',
    authenticateAdmin,
    requireAdminStepUp,
    body('totpCode').exists().bail().isString().bail().matches(/^\d{6,8}$/),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    success: false,
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'Request validation failed',
                    },
                });
                return;
            }
            const adminId = (req as any).adminUser?.id;
            const { totpCode } = req.body;
            const adminUser = await prisma.adminUser.findUnique({ where: { id: adminId } });
            if (!adminUser || !adminUser.isActive || !adminUser.totpEnabled || !adminUser.totpSecret) {
                res.status(400).json({ success: false, error: '2FA is not enabled' }); return;
            }
            const valid = verifySync({ token: totpCode, secret: adminUser.totpSecret, strategy: 'totp' }).valid;
            if (!valid) { res.status(401).json({ success: false, error: 'Invalid TOTP code' }); return; }

            const transitioned = await prisma.$transaction(async (tx) => {
                const update = await tx.adminUser.updateMany({
                    where: {
                        id: adminId,
                        isActive: true,
                        securityVersion: adminUser.securityVersion,
                        totpEnabled: true,
                        totpSecret: adminUser.totpSecret,
                    },
                    data: { totpEnabled: false, totpSecret: null },
                });
                if (update.count !== 1) return false;
                await writeAdminAudit({
                    actor: {
                        id: req.adminUser!.id,
                        email: req.adminUser!.email,
                        role: req.adminUser!.role,
                        authLevel: req.adminAuthLevel,
                        ipAddress: req.ip,
                    },
                    sessionId: req.adminSessionId,
                    requestId: req.requestId,
                    action: 'ADMIN_2FA_DISABLED',
                    target: {
                        userId: adminId,
                        description: 'Platform admin disabled TOTP authentication',
                        metadata: { factorType: 'TOTP' },
                    },
                    result: { status: 'committed' },
                }, tx);
                return true;
            });
            if (!transitioned) {
                res.status(409).json({ success: false, error: '2FA state changed; retry with the current setup' });
                return;
            }
            res.json({ success: true, message: '2FA disabled' });
        } catch (error) {
            logger.error('Admin 2FA disable error', { error });
            res.status(500).json({ success: false, error: 'Failed to disable 2FA' });
        }
    }
);

// ============================================
// TENANT BRANDING (public)
// ============================================
router.get('/branding', async (req: Request, res: Response) => {
    try {
        if (!req.tenantId) {
            res.json({ success: true, data: null });
            return;
        }

        const company = await prisma.company.findUnique({
            where: { id: req.tenantId },
            select: { name: true, logoUrl: true, subdomain: true, terminology: true }
        });

        res.json({ success: true, data: company });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to get branding' });
    }
});

// ============================================
// UPDATE TERMINOLOGY (admin only)
// ============================================
router.put('/terminology',
    authenticate,
    requireRole('ADMIN'),
    body('facility').optional().isString().isLength({ min: 1, max: 50 }),
    body('facilities').optional().isString().isLength({ min: 1, max: 50 }),
    body('system').optional().isString().isLength({ min: 1, max: 50 }),
    body('systems').optional().isString().isLength({ min: 1, max: 50 }),
    body('part').optional().isString().isLength({ min: 1, max: 50 }),
    body('parts').optional().isString().isLength({ min: 1, max: 50 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }

            const { facility, facilities, system, systems, part, parts } = req.body;
            const terminology: Record<string, string> = {};

            if (facility) terminology.facility = facility.trim();
            if (facilities) terminology.facilities = facilities.trim();
            if (system) terminology.system = system.trim();
            if (systems) terminology.systems = systems.trim();
            if (part) terminology.part = part.trim();
            if (parts) terminology.parts = parts.trim();

            const db = getTenantPrisma(req.user!.companyId);
            const company = await db.$transaction(async (tx: any) => {
                const updated = await tx.company.update({
                    where: { id: req.user!.companyId },
                    data: { terminology },
                    select: { terminology: true },
                });
                await tx.activityLog.create({
                    data: {
                        userId: req.user!.id,
                        action: LogAction.UPDATE,
                        entityType: 'Company',
                        entityId: req.user!.companyId,
                        description: 'COMPANY_TERMINOLOGY_UPDATED',
                        companyId: req.user!.companyId,
                        ipAddress: req.ip,
                        eventCode: 'COMPANY_TERMINOLOGY_UPDATED',
                        category: 'SETTINGS',
                        requestId: req.requestId,
                        outcome: 'SUCCESS',
                        metadata: { securityEvent: false, changedFields: Object.keys(terminology).sort() },
                    },
                });
                return updated;
            });

            logger.info('Terminology updated', { companyId: req.user!.companyId, terminology });

            res.json({ success: true, data: company.terminology });
        } catch (error) {
            logger.error('Failed to update terminology', { error });
            res.status(500).json({ success: false, error: 'Failed to update terminology' });
        }
    }
);

// ============================================
// GET CURRENT USER
// ============================================
router.get('/me', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const user = await db.user.findFirst({
            where: { id: req.user!.id },
            select: {
                id: true,
                email: true,
                username: true,
                name: true,
                role: true,
                emailVerified: true,
                rankId: true,
                rank: {
                    select: {
                        id: true,
                        name: true,
                        level: true,
                        canApprove: true,
                        permissions: true,
                        canManagePersonnel: true,
                        maxManageableLevel: true,
                        canAssignPermissions: true,
                        canCreateRanks: true,
                        department: true,
                    }
                },
                companyId: true,
                updatedAt: true,
                company: { select: { name: true, terminology: true, status: true, plan: true, trialEndsAt: true } },
                facilityAssignments: {
                    include: {
                        facility: { select: { id: true, name: true, identifier: true } }
                    }
                },
                partAssignments: {
                    include: {
                        part: { select: { id: true, name: true } }
                    }
                }
            }
        });

        if (!user) {
            res.status(404).json({ error: { code: 'USER_NOT_FOUND', message: 'User not found' } });
            return;
        }
        res.json({
            success: true,
            data: {
                ...user,
                sessionType: req.isGodSession ? 'impersonation' : 'user',
                capabilities: {
                    ...getRoleCapabilities(user.role),
                    ...getActorCapabilities({ role: user.role, rank: user.rank }),
                },
                // Use the same authorization fingerprint that authenticate()
                // validates for the JWT. This is the cache epoch shared with
                // facility capability responses; timestamp fallback keeps
                // compatibility with test/API clients that omit the claim.
                authzEpoch: req.user!.authzVersion ?? user.updatedAt.toISOString(),
            },
        });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to get user info' });
    }
});

// ============================================
// GET CURRENT USER MAINTENANCE RECORDS
// ============================================
router.get('/my-maintenance', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { page = 1, limit = 20, status } = req.query;
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        const where: any = {
            companyId: user.companyId,
            performedById: user.id
        };
        if (accessibleFacilityIds !== null) {
            where.part = {
                system: { facilityId: { in: accessibleFacilityIds } },
            };
        }

        if (typeof status === 'string' && status !== 'ALL') {
            if (!(status in MaintenanceStatus)) {
                res.status(400).json({ success: false, error: 'Invalid status filter' });
                return;
            }
            where.status = status as MaintenanceStatus;
        }

        const pageNum = Number(page) || 1;
        const limitNum = Number(limit) || 20;
        const skip = (pageNum - 1) * limitNum;

        const [records, total] = await Promise.all([
            db.maintenanceRecord.findMany({
                where,
                include: {
                    part: {
                        include: {
                            system: {
                                include: {
                                    facility: { select: { id: true, name: true } }
                                }
                            }
                        }
                    },
                    maintenanceType: { select: { id: true, name: true, color: true } },
                    approvedBy: { select: { id: true, name: true } }
                },
                orderBy: { performedDate: 'desc' },
                skip,
                take: limitNum
            }),
            db.maintenanceRecord.count({ where })
        ]);

        res.json({
            success: true,
            data: records,
            pagination: {
                page: pageNum,
                limit: limitNum,
                total,
                pages: Math.ceil(total / limitNum)
            }
        });
    } catch (error) {
        logger.error('Failed to fetch my maintenance records', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch maintenance records' });
    }
});

// ============================================
// CHANGE PASSWORD
// ============================================
router.post('/change-password',
    authenticate,
    body('currentPassword').isLength({ min: 8 }),
    body('newPassword').matches(PASSWORD_POLICY_PATTERN).withMessage(PASSWORD_POLICY_MESSAGE),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }

            const { currentPassword, newPassword } = req.body;

            const db = getTenantPrisma(req.user!.companyId);
            const user = await db.user.findFirst({
                where: { id: req.user!.id }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'User not found' });
                return;
            }

            const isPasswordValid = await bcrypt.compare(currentPassword, user.passwordHash);
            if (!isPasswordValid) {
                res.status(401).json({ success: false, error: 'Current password is incorrect' });
                return;
            }

            const newPasswordHash = await bcrypt.hash(newPassword, 12);

            await runUserAuthorizationMutation(db, user.companyId, user.id, async (tx, beginBarrier) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${user.companyId}
                      AND "id" = ${user.id}
                    FOR UPDATE
                `);
                const current = await tx.user.findFirst({
                    where: { id: user.id, _includeDeleted: true },
                    select: { passwordHash: true, isActive: true, deletedAt: true },
                });
                if (
                    !current
                    || !current.isActive
                    || current.deletedAt !== null
                    || !(await bcrypt.compare(currentPassword, current.passwordHash))
                ) throw new HttpError(
                    401,
                    'CURRENT_PASSWORD_INVALID',
                    'Current password is incorrect',
                );

                await beginBarrier();
                await tx.user.update({
                    where: { id: user.id },
                    data: { passwordHash: newPasswordHash },
                });
                await tx.refreshToken.updateMany({
                    where: { userId: user.id, companyId: user.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                await tx.deviceSession.updateMany({
                    where: { userId: user.id, companyId: user.companyId, isActive: true },
                    data: { isActive: false },
                });
                await tx.activityLog.create({
                    data: {
                        userId: user.id,
                        action: LogAction.UPDATE,
                        entityType: 'User',
                        entityId: user.id,
                        description: 'USER_PASSWORD_CHANGED',
                        companyId: user.companyId,
                        ipAddress: req.ip,
                        eventCode: 'USER_PASSWORD_CHANGED',
                        category: 'USER_SESSION',
                        requestId: req.requestId,
                        outcome: 'SUCCESS',
                        metadata: { securityEvent: true, sessionsRevoked: true },
                    },
                });
                return { changed: true, value: true };
            });
            invalidateUserCache(user.id);
            disconnectPersonnelSockets(
                user.companyId,
                [user.id],
                'password-changed',
            );

            res.json({ success: true, message: 'Password changed successfully' });
        } catch (error: unknown) {
            authorizationMutationError(
                res,
                error,
                'CHANGE_PASSWORD_FAILED',
                'Failed to change password',
            );
        }
    }
);

// ============================================
// VERIFY EMAIL (GET) — Redirect to frontend SPA for token handling
// If a user clicks the email link and it hits the API instead of frontend,
// redirect them to the correct frontend URL
// ============================================
router.get('/verify-email', (req: Request, res: Response) => {
    const token = req.query.token as string;
    const frontendUrl = process.env.APP_URL || 'http://localhost:5173';
    if (token) {
        res.redirect(`${frontendUrl}/verify-email?token=${token}`);
    } else {
        res.redirect(`${frontendUrl}/login`);
    }
});

// ============================================
// VERIFY EMAIL — atomically consumes the email token and issues a bound setup challenge
// ============================================
router.post('/verify-email',
    body('token').isLength({ min: 10 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid token' });
                return;
            }

            const { token } = req.body;

            const user = await prisma.user.findFirst({
                where: {
                    emailVerificationToken: token,
                    emailVerificationExpires: { gt: new Date() },
                    status: UserStatus.PENDING,
                    emailVerified: false
                },
                select: { id: true, companyId: true },
            });

            if (!user) {
                res.status(400).json({ success: false, error: 'Invalid or expired verification token' });
                return;
            }

            const db = getTenantPrisma(user.companyId);
            const verifiedState = await runUserAuthorizationMutation(db, user.companyId, user.id, async (tx, beginBarrier) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${user.companyId}
                      AND "id" = ${user.id}
                    FOR UPDATE
                `);
                const current = await tx.user.findFirst({
                    where: { id: user.id, _includeDeleted: true },
                    select: {
                        ...USER_AUTHORIZATION_STATE_SELECT,
                        emailVerificationToken: true,
                        emailVerificationExpires: true,
                    },
                });
                const now = new Date();
                if (
                    !current
                    || current.companyId !== user.companyId
                    || current.deletedAt !== null
                    || !current.isActive
                    || current.status !== UserStatus.PENDING
                    || current.emailVerified
                    || current.emailVerificationToken !== token
                    || !current.emailVerificationExpires
                    || current.emailVerificationExpires <= now
                ) return { changed: false, value: null };

                await beginBarrier();
                const consumed = await tx.user.updateMany({
                    where: {
                        id: current.id,
                        emailVerificationToken: token,
                        emailVerificationExpires: current.emailVerificationExpires,
                        status: UserStatus.PENDING,
                        emailVerified: false,
                        updatedAt: current.updatedAt,
                    },
                    data: {
                        emailVerified: true,
                        emailVerificationToken: null,
                        emailVerificationExpires: null,
                    },
                });
                if (consumed.count !== 1) throw new Error('Email verification state changed');

                const verified = await tx.user.findFirst({
                    where: { id: current.id, _includeDeleted: true },
                    select: USER_AUTHORIZATION_STATE_SELECT,
                });
                if (!verified) throw new Error('Verified authorization state unavailable');

                const setupToken = jwt.sign(
                    {
                        userId: verified.id,
                        companyId: verified.companyId,
                        scope: 'set-password',
                        authzVersion: buildUserAuthorizationVersion(verified as any),
                    },
                    config.jwtSecret,
                    { expiresIn: '30m' },
                );
                await tx.activityLog.create({
                    data: {
                        userId: verified.id,
                        action: LogAction.UPDATE,
                        entityType: 'User',
                        entityId: verified.id,
                        description: 'USER_EMAIL_VERIFIED',
                        companyId: verified.companyId,
                        ipAddress: req.ip,
                        eventCode: 'USER_EMAIL_VERIFIED',
                        category: 'USER_SESSION',
                        requestId: req.requestId,
                        outcome: 'SUCCESS',
                        metadata: { securityEvent: true },
                    },
                });
                return { changed: true, value: { user: verified, setupToken } };
            });
            if (!verifiedState) {
                res.status(400).json({ success: false, error: 'Invalid or expired verification token' });
                return;
            }
            invalidateUserCache(verifiedState.user.id);

            logger.info('Email verified, setup token issued', { userId: verifiedState.user.id });

            res.json({
                success: true,
                message: 'Email verified. Please set your password to complete registration.',
                setupToken: verifiedState.setupToken,
                expiresIn: 1800
            });
        } catch (error: unknown) {
            logger.error('Email verification error', {
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            authorizationMutationError(
                res,
                error,
                'EMAIL_VERIFICATION_FAILED',
                'Email verification failed',
            );
        }
    }
);

// ============================================
// SET PASSWORD — completes registration after /verify-email (P0-3)
// ============================================
router.post('/set-password',
    body('setupToken').isLength({ min: 20 }),
    body('password').matches(PASSWORD_POLICY_PATTERN).withMessage(PASSWORD_POLICY_MESSAGE),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Password does not meet the required policy' } });
                return;
            }
            const { setupToken, password } = req.body;
            if (!satisfiesPasswordPolicy(password)) {
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: PASSWORD_POLICY_MESSAGE } });
                return;
            }

            let payload: any;
            try {
                payload = jwt.verify(setupToken, config.jwtSecret);
            } catch {
                res.status(401).json({ success: false, error: { code: 'INVALID_TOKEN', message: 'Setup token is invalid or expired' } });
                return;
            }
            if (
                !payload
                || payload.scope !== 'set-password'
                || !payload.userId
                || !payload.companyId
                || !payload.authzVersion
            ) {
                res.status(401).json({ success: false, error: { code: 'INVALID_TOKEN', message: 'Setup token scope mismatch' } });
                return;
            }

            const user = await prisma.user.findUnique({ where: { id: payload.userId } });
            if (!user || !user.emailVerified) {
                res.status(400).json({ success: false, error: { code: 'NOT_VERIFIED', message: 'User not found or email not verified' } });
                return;
            }
            if (user.status === UserStatus.APPROVED && user.passwordHash) {
                res.status(409).json({ success: false, error: { code: 'ALREADY_SET', message: 'Password already set; use /reset-password to change it' } });
                return;
            }

            const passwordHash = await bcrypt.hash(password, 12);
            if (user.companyId !== payload.companyId) {
                res.status(401).json({ success: false, error: { code: 'INVALID_TOKEN', message: 'Setup token tenant mismatch' } });
                return;
            }
            const db = getTenantPrisma(payload.companyId);
            const passwordSetupResult = await runUserAuthorizationMutation(db, user.companyId, user.id, async (tx, beginBarrier) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${user.companyId}
                      AND "id" = ${user.id}
                    FOR UPDATE
                `);
                const current = await tx.user.findFirst({
                    where: { id: user.id, _includeDeleted: true },
                    select: USER_AUTHORIZATION_STATE_SELECT,
                });
                if (
                    !current
                    || current.companyId !== payload.companyId
                    || !current.emailVerified
                    || !current.isActive
                    || current.deletedAt
                ) {
                    return { changed: false, value: 'INELIGIBLE' as const };
                }
                if (buildUserAuthorizationVersion(current as any) !== payload.authzVersion) {
                    return { changed: false, value: 'STALE' as const };
                }
                if (current.status === UserStatus.APPROVED && current.passwordHash) {
                    return { changed: false, value: 'ALREADY_SET' as const };
                }
                await beginBarrier();
                await tx.user.update({
                    where: { id: user.id },
                    data: { status: UserStatus.APPROVED, passwordHash },
                });
                await tx.refreshToken.updateMany({
                    where: { userId: user.id, companyId: user.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                await tx.deviceSession.updateMany({
                    where: { userId: user.id, companyId: user.companyId, isActive: true },
                    data: { isActive: false },
                });
                await tx.activityLog.create({
                    data: {
                        userId: current.id,
                        action: LogAction.UPDATE,
                        entityType: 'User',
                        entityId: current.id,
                        description: 'USER_PASSWORD_SET',
                        companyId: current.companyId,
                        ipAddress: req.ip,
                        eventCode: 'USER_PASSWORD_SET',
                        category: 'USER_SESSION',
                        requestId: req.requestId,
                        outcome: 'SUCCESS',
                        metadata: { securityEvent: true, sessionsRevoked: true },
                    },
                });
                return { changed: true, value: 'SET' as const };
            });
            if (passwordSetupResult === 'STALE') {
                res.status(409).json({
                    success: false,
                    error: {
                        code: 'SETUP_CHALLENGE_STALE',
                        message: 'Account authorization changed; verify the current email again',
                    },
                });
                return;
            }
            if (passwordSetupResult !== 'SET') {
                res.status(409).json({ success: false, error: { code: 'ALREADY_SET', message: 'Password already set or account is no longer eligible' } });
                return;
            }
            invalidateUserCache(user.id);
            disconnectPersonnelSockets(user.companyId, [user.id], 'onboarding-completed');

            logger.info('Password set, user approved', { userId: user.id });
            res.json({ success: true, message: 'Password set. You can now log in.' });
        } catch (error: unknown) {
            logger.error('Set password error', {
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            authorizationMutationError(
                res,
                error,
                'SET_PASSWORD_FAILED',
                'Failed to set password',
            );
        }
    }
);

// ============================================
// FORGOT PASSWORD — sends reset email
// ============================================
router.post('/forgot-password',
    body('email').isEmail().normalizeEmail(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid email' });
                return;
            }

            const { email } = req.body;

            // Always respond success to prevent user enumeration
            const successMsg = 'If an account exists with this email, a password reset link has been sent.';

            // Mark the start of the request so every valid request returns in the
            // same bounded public window, including DB latency above the old floor.
            const startedAt = Date.now();
            const RESPONSE_WINDOW_MS = 1_000;
            const WORK_BUDGET_MS = 650;
            let workBudgetClosed = false;
            let budgetTimer: ReturnType<typeof setTimeout>;
            const budget = new Promise<'budget-exhausted'>((resolve) => {
                budgetTimer = setTimeout(() => {
                    workBudgetClosed = true;
                    resolve('budget-exhausted');
                }, WORK_BUDGET_MS);
            });
            const userLookup = req.tenantId
                ? prisma.user.findUnique({ where: { email_companyId: { email, companyId: req.tenantId } } })
                : config.nodeEnv === 'development'
                    ? prisma.user.findFirst({ where: { email } })
                    : Promise.resolve(null);
            const lookupOutcome = await Promise.race([
                userLookup.then((user) => ({ kind: 'lookup-complete' as const, user })),
                budget,
            ]);
            const work: Promise<void> = Promise.resolve();
            if (lookupOutcome !== 'budget-exhausted' && lookupOutcome.user?.isActive && !workBudgetClosed) {
                const user = lookupOutcome.user;
                const db = getTenantPrisma(user.companyId);
                try {
                    const remainingWorkBudgetMs = Math.max(1, WORK_BUDGET_MS - (Date.now() - startedAt));
                    const resetQueued = await db.$transaction(async (tx: any) => {
                    await tx.$queryRaw(Prisma.sql`
                        SELECT "id"
                        FROM "users"
                        WHERE "companyId" = ${user.companyId}
                          AND "id" = ${user.id}
                        FOR UPDATE
                    `);
                    const current = await tx.user.findFirst({
                        where: { id: user.id, _includeDeleted: true },
                        select: {
                            email: true,
                            name: true,
                            isActive: true,
                            deletedAt: true,
                            passwordResetToken: true,
                            passwordResetExpires: true,
                            updatedAt: true,
                        },
                    });
                    if (
                        !current
                        || !current.isActive
                        || current.deletedAt
                        || current.email !== email
                        || current.email !== user.email
                        || current.updatedAt.getTime() !== user.updatedAt.getTime()
                    ) return false;

                    // Every request gets a fresh credential. Reusing an existing
                    // token lets an older failed delivery revoke a credential that
                    // a newer request still expects to be valid.
                    const token = crypto.randomBytes(32).toString('hex');
                    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
                    const resetWrite = await tx.user.updateMany({
                        where: {
                            id: user.id,
                            updatedAt: current.updatedAt,
                            passwordResetToken: current.passwordResetToken,
                        },
                        data: {
                            passwordResetToken: token,
                            passwordResetExpires: expiresAt,
                            // Reset-request metadata is not authorization state.
                            updatedAt: current.updatedAt,
                        },
                    });
                    const state = resetWrite.count === 1 ? { token, expiresAt } : null;
                    if (!state) return false;

                    // The credential mutation, audit event and durable delivery
                    // intent commit atomically. SMTP never runs in this request,
                    // so a slow provider cannot become a timing oracle or deliver
                    // after an in-process timeout revoked the link.
                    await tx.notificationOutbox.create({
                        data: {
                            companyId: user.companyId,
                            domainEventId: crypto.randomUUID(),
                            eventType: 'PASSWORD_RESET',
                            recipientId: user.id,
                            recipientNameSnapshot: current.name,
                            recipientEmailSnapshot: current.email,
                            channel: NotificationOutboxChannel.EMAIL,
                            actionUrl: '/reset-password',
                            title: 'Password reset requested',
                            message: 'Use the secure reset link sent to your email address.',
                            payload: {
                                resetTokenDigest: passwordResetTokenDigest(state.token),
                                resetExpiresAt: state.expiresAt.toISOString(),
                            },
                            status: NotificationOutboxStatus.PENDING,
                        },
                    });

                    await tx.activityLog.create({
                        data: {
                            userId: user.id,
                            action: LogAction.UPDATE,
                            entityType: 'User',
                            entityId: user.id,
                            description: 'USER_PASSWORD_RESET_REQUESTED',
                            companyId: user.companyId,
                            ipAddress: req.ip,
                            eventCode: 'USER_PASSWORD_RESET_REQUESTED',
                            category: 'USER_SESSION',
                            requestId: req.requestId,
                            outcome: 'SUCCESS',
                            metadata: { securityEvent: true, tokenRotated: true, delivery: 'durable-outbox' },
                        },
                    });
                    return true;
                    }, {
                        maxWait: Math.min(200, remainingWorkBudgetMs),
                        timeout: remainingWorkBudgetMs,
                    });
                    if (resetQueued) logger.info('Password reset requested', { userId: user.id });
                } catch (error) {
                    // Preserve the indistinguishable public response. An audit or
                    // token-write failure commits neither state nor email side effect.
                    logger.error('Password reset request state was not committed', { error });
                }
            }

            // A fixed public response window hides both fast branches and DB
            // latency tails. Work that has not started its transaction by the
            // budget is abandoned; a transaction already in flight has its own
            // bounded Prisma timeout and may commit its durable delivery intent.
            const outcome = await Promise.race([work.then(() => 'completed' as const), budget]);
            if (outcome === 'completed') clearTimeout(budgetTimer!);
            const remaining = RESPONSE_WINDOW_MS - (Date.now() - startedAt);
            if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
            workBudgetClosed = true;
            res.json({ success: true, message: successMsg });
        } catch (error) {
            // Validation errors are handled above. Operational failures are
            // intentionally indistinguishable from a missing account.
            logger.error('Forgot password error', { error });
            res.json({
                success: true,
                message: 'If an account exists with this email, a password reset link has been sent.',
            });
        }
    }
);

// ============================================
// RESET PASSWORD — validates token and sets new password
// ============================================
router.post('/reset-password',
    body('token').isLength({ min: 10 }),
    body('newPassword').matches(PASSWORD_POLICY_PATTERN).withMessage(PASSWORD_POLICY_MESSAGE),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }

            const { token, newPassword } = req.body;

            // Enforce strong password: min 8 chars, at least 1 uppercase, 1 lowercase, 1 digit
            if (!satisfiesPasswordPolicy(newPassword)) {
                res.status(400).json({ success: false, error: PASSWORD_POLICY_MESSAGE });
                return;
            }

            // Scope to tenant if available for cross-tenant isolation
            const whereClause: any = {
                passwordResetToken: token,
                passwordResetExpires: { gt: new Date() }
            };
            if (req.tenantId) {
                whereClause.companyId = req.tenantId;
            }

            const user = await prisma.user.findFirst({
                where: whereClause
            });

            if (!user) {
                res.status(400).json({ success: false, error: 'Invalid or expired reset token' });
                return;
            }

            const passwordHash = await bcrypt.hash(newPassword, 12);

            const db = getTenantPrisma(user.companyId);
            const passwordWasReset = await runUserAuthorizationMutation(db, user.companyId, user.id, async (tx, beginBarrier) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${user.companyId}
                      AND "id" = ${user.id}
                    FOR UPDATE
                `);
                const current = await tx.user.findFirst({
                    where: { id: user.id, _includeDeleted: true },
                    select: {
                        passwordResetToken: true,
                        passwordResetExpires: true,
                        isActive: true,
                        deletedAt: true,
                    },
                });
                if (
                    !current
                    || !current.isActive
                    || current.deletedAt
                    || current.passwordResetToken !== token
                    || !current.passwordResetExpires
                    || current.passwordResetExpires <= new Date()
                ) return { changed: false, value: false };

                await beginBarrier();
                await tx.user.update({
                    where: { id: user.id },
                    data: {
                        passwordHash,
                        passwordResetToken: null,
                        passwordResetExpires: null,
                    },
                });
                await tx.refreshToken.updateMany({
                    where: { userId: user.id, companyId: user.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                await tx.deviceSession.updateMany({
                    where: { userId: user.id, companyId: user.companyId, isActive: true },
                    data: { isActive: false },
                });
                await tx.activityLog.create({
                    data: {
                        userId: user.id,
                        action: LogAction.UPDATE,
                        entityType: 'User',
                        entityId: user.id,
                        description: 'USER_PASSWORD_RESET_COMPLETED',
                        companyId: user.companyId,
                        ipAddress: req.ip,
                        eventCode: 'USER_PASSWORD_RESET_COMPLETED',
                        category: 'USER_SESSION',
                        requestId: req.requestId,
                        outcome: 'SUCCESS',
                        metadata: { securityEvent: true, sessionsRevoked: true },
                    },
                });
                return { changed: true, value: true };
            });
            if (!passwordWasReset) {
                res.status(400).json({ success: false, error: 'Invalid or expired reset token' });
                return;
            }
            invalidateUserCache(user.id);
            disconnectPersonnelSockets(user.companyId, [user.id], 'password-reset');

            logger.info('Password reset completed', { userId: user.id });
            res.json({ success: true, message: 'Password reset successfully. Please login with your new password.' });
        } catch (error: unknown) {
            logger.error('Reset password error', {
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            authorizationMutationError(
                res,
                error,
                'RESET_PASSWORD_FAILED',
                'Failed to reset password',
            );
        }
    }
);

export default router;
