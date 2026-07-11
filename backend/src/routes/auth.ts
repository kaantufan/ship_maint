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
import { MaintenanceStatus, UserRole, UserStatus } from '@prisma/client';
import { authService } from '../services/authService';
import { parseUserAgent, isSameDevice } from '../utils/deviceParser';
import { sendNewDeviceAlert, sendPasswordResetEmail } from '../services/emailService';
import { generateSecret, generateURI, verifySync } from 'otplib';
import QRCode from 'qrcode';
import { verifyTurnstile } from '../services/turnstileService';
import logger from '../config/logger';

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
            const companySelect = { id: true, name: true, isActive: true, logoUrl: true, terminology: true };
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

            if (!user.company.isActive) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                res.status(401).json({ success: false, error: 'Company account is inactive' });
                return;
            }

            // Check user status - block PENDING and REJECTED users
            if (user.status === UserStatus.PENDING) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                res.status(401).json({ success: false, error: 'Account pending approval. Please verify your email first.', code: 'ACCOUNT_PENDING' });
                return;
            }

            if (user.status === UserStatus.REJECTED) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                res.status(401).json({ success: false, error: 'Account has been rejected. Contact your administrator.', code: 'ACCOUNT_REJECTED' });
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

            // --- Device session management ---
            const deviceInfo = parseUserAgent(userAgent);
            const maxDevices = user.role === UserRole.ADMIN ? 5 : 3;

            // Check for existing matching device session
            const existingSessions = await prisma.deviceSession.findMany({
                where: { userId: user.id, isActive: true },
                select: {
                    id: true,
                    userAgent: true,
                    lastActiveAt: true,
                    ipAddress: true,
                    lastIpAddress: true,
                    isActive: true,
                    refreshTokenId: true},
                orderBy: { lastActiveAt: 'desc' }
            });

            let deviceSession = existingSessions.find(s => isSameDevice(s.userAgent, userAgent));
            let isNewDevice = false;

            if (deviceSession) {
                // Update existing session
                await prisma.deviceSession.update({
                    where: { id: deviceSession.id },
                    data: { lastActiveAt: new Date(), lastIpAddress: ipAddress, ipAddress }
                });
            } else {
                // New device — check limit
                if (existingSessions.length >= maxDevices) {
                    // Evict the oldest session
                    const oldest = existingSessions[existingSessions.length - 1];
                    if (oldest.refreshTokenId) {
                        await prisma.refreshToken.updateMany({
                            where: { id: oldest.refreshTokenId, revokedAt: null },
                            data: { revokedAt: new Date() }
                        });
                    }
                    await prisma.deviceSession.update({
                        where: { id: oldest.id },
                        data: { isActive: false }
                    });
                }
                isNewDevice = true;
            }

            // Generate token pair
            const tokens = await authService.generateTokenPair(
                user.id, user.email, user.role, user.companyId, req
            );

            // Find the newly created refresh token to link to device session
            const refreshTokenHash = crypto.createHash('sha256').update(tokens.refreshToken).digest('hex');
            const newRefreshToken = await prisma.refreshToken.findUnique({
                where: { token: refreshTokenHash }
            });

            if (isNewDevice && newRefreshToken) {
                // Create new device session linked to refresh token
                deviceSession = await prisma.deviceSession.create({
                    data: {
                        userId: user.id,
                        companyId: user.companyId,
                        deviceName: deviceInfo.deviceName,
                        deviceType: deviceInfo.deviceType,
                        browser: deviceInfo.browser,
                        os: deviceInfo.os,
                        ipAddress,
                        lastIpAddress: ipAddress,
                        userAgent,
                        refreshTokenId: newRefreshToken.id
                    }
                });

                // Send new device alert email (non-blocking)
                sendNewDeviceAlert(user.email, deviceInfo, ipAddress, user.name).catch((err) => logger.warn('Failed to send device alert', { error: err }));
            } else if (deviceSession && newRefreshToken) {
                // Link existing session to new refresh token
                await prisma.deviceSession.update({
                    where: { id: deviceSession.id },
                    data: { refreshTokenId: newRefreshToken.id }
                });
            }

            // Record successful login
            await authService.recordLoginAttempt(identifier, ipAddress, true, user.companyId, userAgent);

            // Set httpOnly cookies
            setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

            logger.info('User logged in', { userId: user.id, tenantId: user.companyId, isNewDevice });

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
                        id: user.id,
                        email: user.email,
                        username: user.username,
                        name: user.name,
                        role: user.role,
                        rankId: user.rankId,
                        rank: user.rank,
                        companyId: user.companyId,
                        companyName: user.company.name,
                        terminology: user.company.terminology || {},
                        emailVerified: user.emailVerified
                    }
                }
            });
        } catch (error) {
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
            authService.revokeAccessToken(accessToken);

            // Also clear the in-memory user cache and publish to other instances (R3).
            // Decode without verifying — we only need the userId for cache key, and
            // the token is about to be revoked anyway. Errors are silently ignored
            // (corrupt token → no cache entry to clear, which is fine).
            try {
                const decoded = jwt.decode(accessToken) as { userId?: string } | null;
                if (decoded?.userId) {
                    invalidateUserCache(decoded.userId);
                }
            } catch {
                // Ignore — cache invalidation is best-effort on logout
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
        await authService.revokeAllUserTokens(req.user!.id);
        // Clear cache on all instances (R3 hardening, V7.2)
        invalidateUserCache(req.user!.id);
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
        const user = await prisma.user.findUnique({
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

        res.json({ success: true, data: user });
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
        const { page = 1, limit = 20, status } = req.query;

        const where: any = {
            companyId: user.companyId,
            performedById: user.id
        };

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
            prisma.maintenanceRecord.findMany({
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
            prisma.maintenanceRecord.count({ where })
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
    body('newPassword').isLength({ min: 8 }).matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/).withMessage('Password must contain uppercase, lowercase, and a number'),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }

            const { currentPassword, newPassword } = req.body;

            const user = await prisma.user.findUnique({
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

            await prisma.user.update({
                where: { id: user.id },
                data: { passwordHash: newPasswordHash }
            });

            // Revoke all existing refresh tokens after password change
            await authService.revokeAllUserTokens(user.id);

            res.json({ success: true, message: 'Password changed successfully' });
        } catch {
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
// VERIFY EMAIL — verifies token, generates password, emails credentials, sets APPROVED status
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
                include: {
                    company: { select: { name: true } },
                    invitedBy: { select: { name: true } }
                }
            });

            if (!user) {
                res.status(400).json({ success: false, error: 'Invalid or expired verification token' });
                return;
            }

            // P0-3 fix: do NOT generate password and email it. Mark email verified
            // and return a short-lived setup token; user picks own password via /set-password.
            await prisma.user.update({
                where: { id: user.id },
                data: {
                    emailVerified: true,
                    emailVerificationToken: null,
                    emailVerificationExpires: null
                    // status remains PENDING until /set-password completes
                }
            });

            // Setup token — JWT scope=set-password, 30 min TTL
            const setupToken = jwt.sign(
                { userId: user.id, scope: 'set-password' },
                config.jwtSecret,
                { expiresIn: '30m' }
            );

            logger.info('Email verified, setup token issued', { userId: user.id });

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
    body('password').isLength({ min: 8 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'setupToken and password (min 8 chars) required' } });
                return;
            }
            const { setupToken, password } = req.body;

            let payload: any;
            try {
                payload = jwt.verify(setupToken, config.jwtSecret);
            } catch {
                res.status(401).json({ success: false, error: { code: 'INVALID_TOKEN', message: 'Setup token is invalid or expired' } });
                return;
            }
            if (!payload || payload.scope !== 'set-password' || !payload.userId) {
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
            await prisma.user.update({
                where: { id: user.id },
                data: { status: UserStatus.APPROVED, passwordHash }
            });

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

            // Generate reset token
            const resetToken = crypto.randomBytes(32).toString('hex');
            const resetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

            await prisma.user.update({
                where: { id: user.id },
                data: {
                    passwordResetToken: resetToken,
                    passwordResetExpires: resetExpires
                }
            });

            // Send reset email (non-blocking)
            sendPasswordResetEmail(user.email, resetToken, user.name).catch((err) => logger.warn('Failed to send password reset email', { error: err }));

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
    body('newPassword').isLength({ min: 8 }).matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/).withMessage('Password must contain uppercase, lowercase, and a number'),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }

            const { token, newPassword } = req.body;

            // Enforce strong password: min 8 chars, at least 1 uppercase, 1 lowercase, 1 digit
            if (newPassword.length < 8 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/\d/.test(newPassword)) {
                res.status(400).json({ success: false, error: 'Password must be at least 8 characters with uppercase, lowercase, and a number' });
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

            await prisma.user.update({
                where: { id: user.id },
                data: {
                    passwordHash,
                    passwordResetToken: null,
                    passwordResetExpires: null
                }
            });

            // Revoke all existing sessions
            await authService.revokeAllUserTokens(user.id);

            // Deactivate all device sessions
            await prisma.deviceSession.updateMany({
                where: { userId: user.id, isActive: true },
                data: { isActive: false }
            });

            logger.info('Password reset completed', { userId: user.id });
            res.json({ success: true, message: 'Password reset successfully. Please login with your new password.' });
        } catch (error) {
            logger.error('Reset password error', { error });
            res.status(500).json({ success: false, error: 'Failed to reset password' });
        }
    }
);

export default router;
