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
import { MaintenanceStatus, Prisma, UserStatus } from '@prisma/client';
import { getRoleCapabilities } from '../config/rbac';
import { getActorCapabilities } from '../services/capabilityService';
import {
    authService,
    DeviceLimitReachedError,
    RefreshAlreadyRotatedError,
} from '../services/authService';
import { sendNewDeviceAlert, sendPasswordResetEmail } from '../services/emailService';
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

const router = Router();
const REFRESH_COOKIE_PATH = '/api';
const LEGACY_REFRESH_COOKIE_PATH = '/api/auth';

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

/**
 * Helper: set auth cookies on response.
 */
function setAuthCookies(res: Response, accessToken: string, refreshToken: string) {
    const baseOpts = {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict' as const,
        domain: config.cookieDomain || undefined,
    };

    // Migrate browsers that still hold the pre-v1 cookie. Leaving both path
    // variants behind makes cookie selection ambiguous on /api/auth/*.
    res.clearCookie('refresh_token', { ...baseOpts, path: LEGACY_REFRESH_COOKIE_PATH });

    // Access token cookie — short-lived, sent on all /api requests
    res.cookie('access_token', accessToken, {
        ...baseOpts,
        maxAge: 15 * 60 * 1000, // 15 minutes
        path: '/'});

    // Refresh token cookie — long-lived and shared by legacy /api/auth and
    // canonical /api/v1/auth routes.
    res.cookie('refresh_token', refreshToken, {
        ...baseOpts,
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
        path: REFRESH_COOKIE_PATH});
}

/**
 * Helper: clear auth cookies.
 *
 * IMPORTANT: clearCookie attributes (domain, sameSite, secure, path) MUST match
 * how the cookie was originally set. Browsers silently ignore clearCookie when
 * scope differs — this is a common source of "logout doesn't actually log out"
 * bugs. See setAuthCookies above for matching attributes.
 */
function clearAuthCookies(res: Response) {
    const baseOpts = {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict' as const,
        domain: config.cookieDomain || undefined};
    res.clearCookie('access_token', { ...baseOpts, path: '/' });
    res.clearCookie('refresh_token', { ...baseOpts, path: REFRESH_COOKIE_PATH });
    res.clearCookie('refresh_token', { ...baseOpts, path: LEGACY_REFRESH_COOKIE_PATH });
}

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
                res.status(400).json({ success: false, error: 'Invalid input', details: errors.array() });
                return;
            }

            const { identifier, password, turnstileToken } = req.body;
            const isEmail = identifier.includes('@');
            const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
            const userAgent = req.headers['user-agent'] || '';

            // Cloudflare Turnstile bot protection (active when TURNSTILE_SECRET_KEY set)
            const turnstileResult = await verifyTurnstile(turnstileToken, ipAddress);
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
            setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

            logger.info('User logged in', {
                userId: currentUser.id,
                tenantId: currentUser.companyId,
                isNewDevice,
            });

            res.json({
                success: true,
                data: {
                    // Tokens still returned in body so the SPA can populate
                    // the in-memory authStore (kept for the Bearer fallback
                    // path in services/client.ts). They are also delivered as
                    // httpOnly cookies — frontend never persists them to
                    // localStorage. To fully drop body-tokens the SPA would
                    // need to be refactored to be 100% cookie-driven.
                    accessToken: tokens.accessToken,
                    refreshToken: tokens.refreshToken,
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
                        emailVerified: currentUser.emailVerified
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
router.post('/refresh', async (req: Request, res: Response) => {
    try {
        // Read refresh token from cookie first, then body
        const refreshToken = req.cookies?.refresh_token || req.body?.refreshToken;

        if (!refreshToken) {
            res.status(401).json({ success: false, error: 'No refresh token provided' });
            return;
        }

        const tokens = await authService.refreshTokens(refreshToken, req);

        if (!tokens) {
            clearAuthCookies(res);
            res.status(401).json({ success: false, error: 'Invalid or expired refresh token' });
            return;
        }

        setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

        res.json({
            success: true,
            data: {
                accessToken: tokens.accessToken,
                refreshToken: tokens.refreshToken}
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
});

// ============================================
// LOGOUT (server-side session invalidation)
// ============================================
router.post('/logout', async (req: Request, res: Response) => {
    try {
        const refreshToken = req.cookies?.refresh_token || req.body?.refreshToken;

        // Read access token from cookie OR Authorization header (API clients)
        let accessToken: string | undefined = req.cookies?.access_token;
        if (!accessToken) {
            const authHeader = req.headers.authorization;
            if (authHeader && authHeader.startsWith('Bearer ')) {
                accessToken = authHeader.substring(7);
            }
        }

        if (refreshToken) {
            await authService.revokeToken(refreshToken);
        }

        // Revoke the access token for its remaining lifetime so a leaked / cached
        // copy can no longer hit /api/auth/me or any authenticated endpoint.
        if (accessToken) {
            // Also clear auth state and disconnect open sockets on every instance.
            // Claims are signature-verified before selecting a tenant/user; using
            // jwt.decode here would permit a forged logout request to kick a victim.
            try {
                const decoded = jwt.verify(accessToken, config.jwtSecret) as {
                    userId?: string;
                    companyId?: string;
                    type?: string;
                };
                if (
                    (decoded.type === 'user' || decoded.type === 'impersonation')
                    && typeof decoded.userId === 'string'
                    && typeof decoded.companyId === 'string'
                ) {
                    authService.revokeAccessToken(accessToken);
                    if (decoded.type === 'user') {
                        invalidateUserCache(decoded.userId);
                        disconnectPersonnelSockets(
                            decoded.companyId,
                            [decoded.userId],
                            'session-logged-out',
                        );
                    }
                }
            } catch {
                // Ignore malformed/expired tokens. Never use unverified claims
                // to select another user's sockets for disconnection.
            }
        }

        clearAuthCookies(res);
        res.json({ success: true, message: 'Logged out successfully' });
    } catch {
        clearAuthCookies(res);
        res.json({ success: true, message: 'Logged out' });
    }
});

// ============================================
// LOGOUT ALL DEVICES
// ============================================
router.post('/logout-all', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        await db.$transaction(async (tx: any) => {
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
        });
        // Clear cache on all instances (R3 hardening, V7.2)
        invalidateUserCache(req.user!.id);
        disconnectPersonnelSockets(
            req.user!.companyId,
            [req.user!.id],
            'all-sessions-logged-out',
        );
        clearAuthCookies(res);
        logger.info('User logged out from all devices', { userId: req.user!.id });
        res.json({ success: true, message: 'Logged out from all devices' });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to logout from all devices' });
    }
});

// ============================================
// PLATFORM ADMIN LOGIN
// ============================================
router.post('/admin/login',
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 6 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input', details: errors.array() });
                return;
            }

            if (config.nodeEnv === 'production' && !req.isAdminDomain) {
                res.status(403).json({ success: false, error: 'Admin login only allowed from admin domain' });
                return;
            }

            const { email, password, totpCode, turnstileToken } = req.body;
            const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
            const userAgent = req.headers['user-agent'] as string | undefined;

            // #14 — Cloudflare Turnstile bot protection, matching the user login. Active
            // only when TURNSTILE_SECRET_KEY is set; otherwise verifyTurnstile is a no-op.
            const turnstileResult = await verifyTurnstile(turnstileToken, ipAddress);
            if (!turnstileResult.success) {
                logger.warn('[Admin Login] Turnstile verification failed', { email, ipAddress, reason: turnstileResult.reason });
                res.status(400).json({
                    success: false,
                    error: 'Bot doğrulaması başarısız. Lütfen sayfayı yenileyin ve tekrar deneyin.',
                    code: 'TURNSTILE_FAILED'});
                return;
            }

            // P0-4: brute-force lockout (uses LoginAttempt table, same as user login)
            const lockCheck = await authService.checkAccountLock(email, ipAddress);
            if (lockCheck.locked) {
                res.status(429).json({
                    success: false,
                    error: 'Account temporarily locked due to repeated failed attempts',
                    retryAfterMs: lockCheck.retryAfterMs
                });
                return;
            }

            const adminUser = await prisma.adminUser.findUnique({ where: { email } });
            if (!adminUser || !adminUser.isActive) {
                await authService.recordLoginAttempt(email, ipAddress, false, undefined, userAgent);
                await prisma.adminAuditLog.create({
                    data: {
                        adminUserId: adminUser?.id || 'unknown',
                        action: 'ADMIN_LOGIN_FAIL',
                        description: `Failed admin login (no user / inactive): ${email}`,
                        ipAddress
                    }
                }).catch(() => undefined);
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            const isPasswordValid = await bcrypt.compare(password, adminUser.passwordHash);
            if (!isPasswordValid) {
                await authService.recordLoginAttempt(email, ipAddress, false, undefined, userAgent);
                await prisma.adminAuditLog.create({
                    data: {
                        adminUserId: adminUser.id,
                        action: 'ADMIN_LOGIN_FAIL',
                        description: `Failed admin login (bad password): ${adminUser.email}`,
                        ipAddress
                    }
                });
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            // P0-4: TOTP 2FA (if enabled for this admin)
            if (adminUser.totpEnabled && adminUser.totpSecret) {
                if (!totpCode || typeof totpCode !== 'string') {
                    res.status(401).json({ success: false, error: 'TOTP code required', requires2FA: true });
                    return;
                }
                const totpValid = verifySync({ token: totpCode, secret: adminUser.totpSecret, strategy: 'totp' }).valid;
                if (!totpValid) {
                    await authService.recordLoginAttempt(email, ipAddress, false, undefined, userAgent);
                    await prisma.adminAuditLog.create({
                        data: {
                            adminUserId: adminUser.id,
                            action: 'ADMIN_LOGIN_FAIL_TOTP',
                            description: `Failed admin login (bad TOTP): ${adminUser.email}`,
                            ipAddress
                        }
                    });
                    res.status(401).json({ success: false, error: 'Invalid TOTP code' });
                    return;
                }
            }

            await authService.recordLoginAttempt(email, ipAddress, true, undefined, userAgent);
            await prisma.adminUser.update({
                where: { id: adminUser.id },
                data: { lastLoginAt: new Date() }
            });

            const token = jwt.sign(
                {
                    adminId: adminUser.id,
                    email: adminUser.email,
                    role: adminUser.role,
                    type: 'admin'
                },
                config.jwtSecret,
                { expiresIn: '12h' }
            );

            await prisma.adminAuditLog.create({
                data: {
                    adminUserId: adminUser.id,
                    action: 'ADMIN_LOGIN',
                    description: `Platform admin logged in: ${adminUser.email}`,
                    ipAddress
                }
            });

            res.json({
                success: true,
                data: {
                    token,
                    user: {
                        id: adminUser.id,
                        email: adminUser.email,
                        name: adminUser.name,
                        role: adminUser.role,
                        type: 'admin'
                    }
                }
            });
        } catch (error) {
            logger.error('Admin login error', { error });
            res.status(500).json({ success: false, error: 'Admin login failed' });
        }
    }
);

// ============================================
// ADMIN 2FA TOTP — setup, verify-and-enable, disable (P0-4)
// ============================================
import { authenticateAdmin } from '../middleware/auth';

router.post('/admin/2fa/setup', authenticateAdmin, async (req: Request, res: Response) => {
    try {
        const adminId = (req as any).adminUser?.id;
        if (!adminId) { res.status(401).json({ success: false, error: 'Not authenticated' }); return; }
        const adminUser = await prisma.adminUser.findUnique({ where: { id: adminId } });
        if (!adminUser) { res.status(404).json({ success: false, error: 'Admin not found' }); return; }
        if (adminUser.totpEnabled) { res.status(409).json({ success: false, error: '2FA already enabled' }); return; }

        const secret = generateSecret();
        await prisma.adminUser.update({ where: { id: adminId }, data: { totpSecret: secret, totpEnabled: false } });
        const otpauthUrl = generateURI({ label: adminUser.email, issuer: 'Neryth Admin', secret });
        const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

        res.json({ success: true, data: { secret, otpauthUrl, qrDataUrl } });
    } catch (error) {
        logger.error('Admin 2FA setup error', { error });
        res.status(500).json({ success: false, error: 'Failed to start 2FA setup' });
    }
});

router.post('/admin/2fa/verify',
    authenticateAdmin,
    body('totpCode').isLength({ min: 6, max: 8 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) { res.status(400).json({ success: false, error: 'Invalid totpCode' }); return; }
            const adminId = (req as any).adminUser?.id;
            const { totpCode } = req.body;
            const adminUser = await prisma.adminUser.findUnique({ where: { id: adminId } });
            if (!adminUser || !adminUser.totpSecret) { res.status(400).json({ success: false, error: 'No 2FA setup in progress' }); return; }
            const valid = verifySync({ token: totpCode, secret: adminUser.totpSecret, strategy: 'totp' }).valid;
            if (!valid) { res.status(401).json({ success: false, error: 'Invalid TOTP code' }); return; }

            await prisma.adminUser.update({ where: { id: adminId }, data: { totpEnabled: true } });
            await prisma.adminAuditLog.create({
                data: {
                    adminUserId: adminId,
                    action: 'ADMIN_2FA_ENABLED',
                    description: `Admin enabled 2FA: ${adminUser.email}`,
                    ipAddress: req.ip || 'unknown'
                }
            });
            res.json({ success: true, message: '2FA enabled' });
        } catch (error) {
            logger.error('Admin 2FA verify error', { error });
            res.status(500).json({ success: false, error: 'Failed to verify 2FA' });
        }
    }
);

router.post('/admin/2fa/disable',
    authenticateAdmin,
    body('totpCode').isLength({ min: 6, max: 8 }),
    async (req: Request, res: Response) => {
        try {
            const adminId = (req as any).adminUser?.id;
            const { totpCode } = req.body;
            const adminUser = await prisma.adminUser.findUnique({ where: { id: adminId } });
            if (!adminUser || !adminUser.totpEnabled || !adminUser.totpSecret) {
                res.status(400).json({ success: false, error: '2FA is not enabled' }); return;
            }
            const valid = verifySync({ token: totpCode, secret: adminUser.totpSecret, strategy: 'totp' }).valid;
            if (!valid) { res.status(401).json({ success: false, error: 'Invalid TOTP code' }); return; }

            await prisma.adminUser.update({ where: { id: adminId }, data: { totpEnabled: false, totpSecret: null } });
            await prisma.adminAuditLog.create({
                data: {
                    adminUserId: adminId,
                    action: 'ADMIN_2FA_DISABLED',
                    description: `Admin disabled 2FA: ${adminUser.email}`,
                    ipAddress: req.ip || 'unknown'
                }
            });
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
                res.status(400).json({ success: false, error: 'Invalid input', details: errors.array() });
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

            const company = await prisma.company.update({
                where: { id: req.user!.companyId },
                data: { terminology },
                select: { terminology: true }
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

            await db.$transaction(async (tx: any) => {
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
                ) throw Object.assign(new Error('Current password is incorrect'), {
                    code: 'CURRENT_PASSWORD_INVALID',
                });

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
            });
            invalidateUserCache(user.id);
            disconnectPersonnelSockets(
                user.companyId,
                [user.id],
                'password-changed',
            );

            res.json({ success: true, message: 'Password changed successfully' });
        } catch (error: any) {
            if (error?.code === 'CURRENT_PASSWORD_INVALID') {
                res.status(401).json({ success: false, error: 'Current password is incorrect' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to change password' });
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
            const verifiedState = await db.$transaction(async (tx: any) => {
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
                ) return null;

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
                if (consumed.count !== 1) return null;

                return tx.user.findFirst({
                    where: { id: current.id, _includeDeleted: true },
                    select: USER_AUTHORIZATION_STATE_SELECT,
                });
            });
            if (!verifiedState) {
                res.status(400).json({ success: false, error: 'Invalid or expired verification token' });
                return;
            }
            invalidateUserCache(verifiedState.id);

            const setupToken = jwt.sign(
                {
                    userId: verifiedState.id,
                    companyId: verifiedState.companyId,
                    scope: 'set-password',
                    authzVersion: buildUserAuthorizationVersion(verifiedState as any),
                },
                config.jwtSecret,
                { expiresIn: '30m' }
            );

            logger.info('Email verified, setup token issued', { userId: verifiedState.id });

            res.json({
                success: true,
                message: 'Email verified. Please set your password to complete registration.',
                setupToken,
                expiresIn: 1800
            });
        } catch (error) {
            logger.error('Email verification error', { error });
            res.status(500).json({ success: false, error: 'Email verification failed' });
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
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: PASSWORD_POLICY_MESSAGE } });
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
            const passwordSetupResult = await db.$transaction(async (tx: any) => {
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
                    return 'INELIGIBLE' as const;
                }
                if (buildUserAuthorizationVersion(current as any) !== payload.authzVersion) {
                    return 'STALE' as const;
                }
                if (current.status === UserStatus.APPROVED && current.passwordHash) {
                    return 'ALREADY_SET' as const;
                }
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
                return 'SET' as const;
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
        } catch (error) {
            logger.error('Set password error', { error });
            res.status(500).json({ success: false, error: { code: 'INTERNAL', message: 'Failed to set password' } });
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

            // Mark the start of the request so we can pad the response to a constant
            // wall-clock duration regardless of which branch we take. Without this,
            // an attacker can distinguish "user exists" (DB write + email send,
            // ~200–800 ms) from "user does not exist" (early return, <50 ms).
            const startedAt = Date.now();
            const TARGET_MS = 800;

            // Find user (in tenant context or dev mode)
            let user;
            if (req.tenantId) {
                user = await prisma.user.findUnique({
                    where: { email_companyId: { email, companyId: req.tenantId } }
                });
            } else if (config.nodeEnv === 'development') {
                user = await prisma.user.findFirst({ where: { email } });
            }

            const finalize = async () => {
                const elapsed = Date.now() - startedAt;
                if (elapsed < TARGET_MS) {
                    await new Promise(r => setTimeout(r, TARGET_MS - elapsed));
                }
                res.json({ success: true, message: successMsg });
            };

            if (!user || !user.isActive) {
                await finalize();
                return;
            }

            const db = getTenantPrisma(user.companyId);
            const resetState = await db.$transaction(async (tx: any) => {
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
                        isActive: true,
                        deletedAt: true,
                        passwordResetToken: true,
                        passwordResetExpires: true,
                        updatedAt: true,
                    },
                });
                if (!current || !current.isActive || current.deletedAt) return null;

                if (
                    current.passwordResetToken
                    && current.passwordResetExpires
                    && current.passwordResetExpires > new Date()
                ) {
                    return {
                        token: current.passwordResetToken,
                        expiresAt: current.passwordResetExpires,
                    };
                }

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
                return resetWrite.count === 1 ? { token, expiresAt } : null;
            });
            if (!resetState) {
                await finalize();
                return;
            }

            // Send reset email (non-blocking)
            sendPasswordResetEmail(user.email, resetState.token, user.name).catch((err) => logger.warn('Failed to send password reset email', { error: err }));

            logger.info('Password reset requested', { userId: user.id });
            await finalize();
        } catch (error) {
            logger.error('Forgot password error', { error });
            res.status(500).json({ success: false, error: 'Failed to process request' });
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
            const passwordWasReset = await db.$transaction(async (tx: any) => {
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
                ) return false;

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
                return true;
            });
            if (!passwordWasReset) {
                res.status(400).json({ success: false, error: 'Invalid or expired reset token' });
                return;
            }
            invalidateUserCache(user.id);
            disconnectPersonnelSockets(user.companyId, [user.id], 'password-reset');

            logger.info('Password reset completed', { userId: user.id });
            res.json({ success: true, message: 'Password reset successfully. Please login with your new password.' });
        } catch (error) {
            logger.error('Reset password error', { error });
            res.status(500).json({ success: false, error: 'Failed to reset password' });
        }
    }
);

export default router;
