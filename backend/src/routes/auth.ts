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
import { verifyTurnstile } from '../services/turnstileService';
import logger from '../config/logger';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { RevocationStoreUnavailableError } from '../services/cacheInvalidator';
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
    isBcryptCompatiblePassword,
    PASSWORD_POLICY_MESSAGE,
    PASSWORD_POLICY_PATTERN,
    satisfiesPasswordPolicy,
} from '../utils/passwordPolicy';
import { buildErrorResponse } from '../utils/errors';
import { ActivityActor, ActivityOutcome, buildActivityEventData, setActivityContext, writeActivityEvent } from '../services/activityEventService';
import { parseOrganizationCode } from '../utils/organizationCode';
import { canonicalizeEmail } from '../utils/emailCanonicalization';
import { FORGOT_PASSWORD_GENERIC_MESSAGE } from '../middleware/rateLimitHelpers';
import { checkEmailDeliverability } from '../utils/emailDeliverability';
import { workspaceLoginService } from '../services/workspaceLoginService';
import {
    confirmInvitationInTransaction,
    digestInvitationToken,
    invitationTokenMatches,
    isSelfRegistrationLifecycleUser,
    verifyInvitationRoutingToken,
} from '../services/tenantAccessInvitationDelivery';
import {
    buildSecurityActionToken,
    confirmSecurityEventInTransaction,
    digestSecurityActionToken,
    expireSecurityEventIntentsInTransaction,
    prepareSecurityAction,
    queueEmailChangeSecurityEvents,
    queuePasswordChangedSecurityEvent,
    queuePasswordResetSecurityEvent,
    SECURITY_PASSWORD_RESET,
    SECURITY_EMAIL_CHANGE_NEW,
    SECURITY_EMAIL_CHANGE_OLD,
    verifySecurityActionToken,
} from '../services/securityEventOutboxService';

const router = Router();
const REFRESH_COOKIE_PATH = '/api';
const LEGACY_REFRESH_COOKIE_PATH = '/api/auth';
const WORKSPACE_LOGIN_NONCE_COOKIE = 'workspace_login_nonce';
const WORKSPACE_LOGIN_NONCE_TTL_MS = 5 * 60 * 1000;

type TenantIdentityClient = ReturnType<typeof getTenantPrisma>;

export interface IdentityTransaction {
    $queryRaw: TenantIdentityClient['$queryRaw'];
    user: Pick<TenantIdentityClient['user'], 'findFirst' | 'update'>;
    refreshToken: Pick<TenantIdentityClient['refreshToken'], 'updateMany'>;
    deviceSession: Pick<TenantIdentityClient['deviceSession'], 'updateMany'>;
    notificationOutbox: Pick<TenantIdentityClient['notificationOutbox'], 'create' | 'updateMany'>;
}

function hasErrorCode(error: unknown, code: string): boolean {
    return typeof error === 'object' && error !== null
        && 'code' in error && error.code === code;
}

function includeDeletedUserWhere<T extends Prisma.UserWhereInput>(
    where: T,
): T & { _includeDeleted: true } {
    return { ...where, _includeDeleted: true };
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

// Lockout identifier for password re-authentication (change-password / change-email).
// Derived from the authenticated user id, so no unauthenticated request can write it.
const REAUTH_LOCK_PREFIX = 'reauth:';
const reauthLockKey = (userId: string): string => `${REAUTH_LOCK_PREFIX}${userId}`;

// REV-S-02: 8 password compares (MAX_PASSWORD_COMPARISONS) x ~220 ms (bcrypt cost 12,
// main thread) = ~1760 ms worst case, plus ~25% headroom for queries and event-loop jitter.
const SHARED_LOGIN_FAILURE_FLOOR_MS = 2200;

async function resolveAuthenticationCompanyId(
    req: Request,
    organizationValue: unknown,
): Promise<string | null> {
    const organizationWasProvided = typeof organizationValue === 'string' && organizationValue.trim().length > 0;
    const organization = parseOrganizationCode(organizationValue);

    if (req.tenantId) {
        if (organizationWasProvided && (
            !organization
            || !req.tenantSubdomain
            || organization !== req.tenantSubdomain.toLowerCase()
        )) return null;
        return req.tenantId;
    }

    if (!organization) return null;
    const company = await prisma.company.findUnique({
        where: { subdomain: organization },
        select: {
            id: true,
            isActive: true,
            status: true,
            subscriptionEndDate: true,
            trialEndsAt: true,
        },
    });
    return company && isCompanyAuthenticationEligible(company) ? company.id : null;
}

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

function setWorkspaceLoginNonceCookie(res: Response, nonce: string) {
    res.cookie(WORKSPACE_LOGIN_NONCE_COOKIE, nonce, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict' as const,
        maxAge: WORKSPACE_LOGIN_NONCE_TTL_MS,
        path: REFRESH_COOKIE_PATH,
    });
}

function clearWorkspaceLoginNonceCookie(res: Response) {
    res.clearCookie(WORKSPACE_LOGIN_NONCE_COOKIE, {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict' as const,
        path: REFRESH_COOKIE_PATH,
    });
}

/**
 * Security event for the tenant activity log, written for an explicit actor
 * because most of these routes run before `req.user` exists. Fire-and-forget:
 * writeActivityEvent logs its own failure and never throws.
 */
function recordAuthActivity(
    req: Request,
    eventCode: 'USER_LOGIN' | 'USER_LOGOUT' | 'SESSION_REVOKED' | 'PASSWORD_CHANGED' | 'PASSWORD_RESET',
    actor: ActivityActor,
    outcome: ActivityOutcome = 'SUCCESS',
    safeMetadata?: Record<string, unknown>,
) {
    setActivityContext(req, { eventCode, category: 'USER_SESSION', entityType: 'User', entityId: actor.id, safeMetadata });
    void writeActivityEvent(req, outcome, actor);
}

function sendAuthenticatedLoginResponse(
    req: Request,
    res: Response,
    tokens: Awaited<ReturnType<typeof authService.generateLoginSession>>,
) {
    if (!tokens) return;
    const { isNewDevice, user: currentUser } = tokens;
    recordAuthActivity(req, 'USER_LOGIN', currentUser, 'SUCCESS', { isNewDevice });
    if (tokens.staleDeviceAccessRevoked) {
        // Same follow-up as an explicit device removal (routes/devices.ts): the login bumped the user's authorization.
        invalidateUserCache(currentUser.id);
        disconnectPersonnelSockets(currentUser.companyId, [currentUser.id], 'device-session-removed');
    }
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);
    logger.info('User logged in', {
        userId: currentUser.id,
        tenantId: currentUser.companyId,
        isNewDevice,
    });
    res.json({
        success: true,
        data: {
            status: 'authenticated',
            accessToken: tokens.accessToken,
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
            },
        },
    });
}

// ============================================
// LOGIN (tenant-scoped) — supports email or username
// ============================================
router.post('/login',
    body('identifier').trim().isLength({ min: 2 }).withMessage('Email or username is required'),
    body('password').isLength({ min: 8, max: 128 }).custom(isBcryptCompatiblePassword),
    body('organization').optional().isString(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Invalid input'));
                return;
            }

            const { password, turnstileToken, organization } = req.body;
            if (!isBcryptCompatiblePassword(password)) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Invalid input'));
                return;
            }
            const identifierInput = req.body.identifier.trim();
            const isEmail = identifierInput.includes('@');
            const identifier = isEmail
                ? canonicalizeEmail(identifierInput) ?? ''
                : identifierInput.toLowerCase();
            const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
            const userAgent = req.headers['user-agent'] || '';
            const requestStartedAt = Date.now();

            // Cloudflare Turnstile bot protection (active when TURNSTILE_SECRET_KEY set)
            const turnstileResult = await verifyTurnstile(turnstileToken, ipAddress, 'user-login');
            if (!turnstileResult.success) {
                logger.warn('[Login] Turnstile verification failed', {
                    identifier,
                    ipAddress,
                    reason: turnstileResult.reason});
                res.status(400).json(buildErrorResponse(
                    'TURNSTILE_FAILED',
                    'Bot verification failed. Refresh the page and try again.',
                ));
                return;
            }

            // The shared host is the sole pre-tenant authentication surface.
            // It accepts email only and delegates duplicate-email handling to a
            // durable, one-use workspace challenge. Tenant hosts retain the
            // existing username/email and optional matching organization rules.
            if (!req.tenantId) {
                // Every failed response (wrong password, locked, malformed) leaves at the
                // same fixed floor from request start, so timing reveals neither the lock
                // state nor the number of workspaces behind the e-mail (REV-S-02).
                const rejectSharedLogin = async (
                    code: 'INVALID_CREDENTIALS' | 'COMPANY_INACTIVE' = 'INVALID_CREDENTIALS',
                ) => {
                    const remainingMs = SHARED_LOGIN_FAILURE_FLOOR_MS - (Date.now() - requestStartedAt);
                    if (remainingMs > 0) await new Promise((resolve) => setTimeout(resolve, remainingMs));
                    res.status(401).json(code === 'COMPANY_INACTIVE'
                        ? buildErrorResponse('COMPANY_INACTIVE', 'Company account is inactive')
                        : buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                };
                if (!isEmail || !identifier || (typeof organization === 'string' && organization.trim().length > 0)) {
                    await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                    await rejectSharedLogin();
                    return;
                }
                // No company is known before the password verifies, so failures
                // are counted per email in a `shared:` namespace (companyId null)
                // with the same per-network + account-wide policy as tenant hosts.
                // A locked identity gets the same generic 401 as a wrong password
                // (no lockout oracle) after one dummy compare for timing parity.
                const sharedKey = `shared:${identifier}`;
                const sharedLock = await authService.checkAccountLock(sharedKey, null, ipAddress);
                if (sharedLock.locked) {
                    await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                    await rejectSharedLogin();
                    return;
                }
                const workspaceNonce = crypto.randomBytes(32).toString('base64url');
                const workspaceLogin = await workspaceLoginService.prepare(identifier, password, workspaceNonce);
                if (!workspaceLogin || workspaceLogin.kind === 'invalid' || workspaceLogin.kind === 'company_inactive') {
                    // Same attempt record and floor either way; only a password holder can get the
                    // company code, and a locked key was already answered above.
                    await authService.recordLoginAttempt(sharedKey, ipAddress, false, null, userAgent);
                    await rejectSharedLogin(workspaceLogin?.kind === 'company_inactive' ? 'COMPANY_INACTIVE' : 'INVALID_CREDENTIALS');
                    return;
                }
                if (workspaceLogin.kind === 'selection_required') {
                    await authService.recordLoginAttempt(sharedKey, ipAddress, true, null, userAgent);
                    setWorkspaceLoginNonceCookie(res, workspaceNonce);
                    res.json({
                        success: true,
                        data: {
                            status: 'workspace_selection_required',
                            workspaceSelectionToken: workspaceLogin.workspaceSelectionToken,
                            workspaces: workspaceLogin.workspaces,
                            expiresInSeconds: workspaceLogin.expiresInSeconds,
                        },
                    });
                    return;
                }
                clearWorkspaceLoginNonceCookie(res);
                const directLock = await authService.checkAccountLock(
                    workspaceLogin.candidate.email,
                    workspaceLogin.candidate.companyId,
                    ipAddress,
                );
                if (directLock.locked) {
                    await rejectSharedLogin();
                    return;
                }
                const tokens = await authService.generateWorkspaceSelectionLoginSession(
                    workspaceLogin.candidate.userId,
                    workspaceLogin.candidate.companyId,
                    workspaceLogin.candidate.passwordHashDigest,
                    req,
                );
                if (!tokens) {
                    await rejectSharedLogin();
                    return;
                }
                await authService.recordLoginAttempt(sharedKey, ipAddress, true, null, userAgent);
                await authService.recordLoginAttempt(identifier, ipAddress, true, tokens.user.companyId, userAgent);
                sendAuthenticatedLoginResponse(req, res, tokens);
                return;
            }

            // The re-authentication lockout namespace must stay unwritable from this
            // unauthenticated endpoint (failures are recorded under the raw identifier).
            if (identifier.startsWith(REAUTH_LOCK_PREFIX)) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }

            const authenticationCompanyId = await resolveAuthenticationCompanyId(req, organization);
            if (!authenticationCompanyId) {
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }

            // Account lockout is tenant-scoped and counted per (account,
            // client network) plus a higher account-wide ceiling, so failures
            // from one network cannot lock the real user out everywhere. The
            // separate route limiter remains IP-scoped and covers invalid or
            // missing organizations.
            const lockCheck = await authService.checkAccountLock(identifier, authenticationCompanyId, ipAddress);
            if (lockCheck.locked) {
                const retryMinutes = Math.max(1, Math.ceil((lockCheck.retryAfterMs || 0) / 60000));
                logger.warn('Account locked due to too many failed attempts', {
                    identifier,
                    companyId: authenticationCompanyId,
                    ipAddress,
                    lockScope: lockCheck.scope,
                });
                res.status(429).json(buildErrorResponse(
                    'ACCOUNT_LOCKED',
                    `Account temporarily locked. Try again in ${retryMinutes} minutes.`,
                ));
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
            const db = getTenantPrisma(authenticationCompanyId);
            const user = isEmail
                ? await db.user.findUnique({
                    where: { email_companyId: { email: identifier, companyId: authenticationCompanyId } },
                    include: userInclude,
                })
                : await db.user.findUnique({
                    where: {
                        username_companyId: {
                            username: identifier.toLowerCase(),
                            companyId: authenticationCompanyId,
                        },
                    },
                    include: userInclude,
                });

            if (!user || !user.isActive) {
                // Constant-time guard: burn the same bcrypt CPU we'd spend on a
                // real user so the attacker cannot tell "no such user" from
                // "user exists, wrong password" via response timing.
                await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
                await authService.recordLoginAttempt(
                    identifier,
                    ipAddress,
                    false,
                    authenticationCompanyId,
                    userAgent,
                );
                trackError({
                    type: 'LOGIN_FAILED',
                    severity: 'warning',
                    message: 'User not found or inactive',
                    endpoint: '/api/auth/login',
                    method: 'POST',
                    statusCode: 401,
                    companyId: authenticationCompanyId,
                    ipAddress,
                    userAgent,
                    metadata: { attemptedEmail: identifier, reason: 'USER_NOT_FOUND' }
                });
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }

            const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
            if (!isPasswordValid) {
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                recordAuthActivity(req, 'USER_LOGIN', user, 'FAILURE', { reason: 'INVALID_PASSWORD' });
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
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }

            if (!isCompanyAuthenticationEligible(user.company)) {
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                recordAuthActivity(req, 'USER_LOGIN', user, 'FAILURE', { reason: 'COMPANY_INACTIVE' });
                res.status(401).json(buildErrorResponse('COMPANY_INACTIVE', 'Company account is inactive'));
                return;
            }

            // Account state is disclosed only after the password verified, so
            // COMPANY_INACTIVE / ACCOUNT_REJECTED / ACCOUNT_PENDING cannot be
            // used to enumerate accounts. The compare above is the one real
            // bcrypt run for every existing, active user (timing parity).
            // Authentication eligibility must be resolved before any device
            // session is updated or evicted. Token issuance applies the same
            // policy as a final TOCTOU guard; keeping the route check generic
            // prevents APPROVED-but-unverified users from reaching that guard
            // as a 500 after mutating device state.
            if (user.status === UserStatus.REJECTED) {
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                recordAuthActivity(req, 'USER_LOGIN', user, 'FAILURE', { reason: 'ACCOUNT_REJECTED' });
                res.status(401).json(buildErrorResponse(
                    'ACCOUNT_REJECTED',
                    'Account has been rejected. Contact your administrator.',
                ));
                return;
            }

            if (!isUserAuthenticationEligible(user)) {
                await authService.recordLoginAttempt(identifier, ipAddress, false, user.companyId, userAgent);
                recordAuthActivity(req, 'USER_LOGIN', user, 'FAILURE', { reason: 'ACCOUNT_PENDING' });
                res.status(401).json(buildErrorResponse(
                    'ACCOUNT_PENDING',
                    'Account pending approval. Please verify your email first.',
                ));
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
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }
            // Record successful login
            await authService.recordLoginAttempt(identifier, ipAddress, true, user.companyId, userAgent);
            sendAuthenticatedLoginResponse(req, res, tokens);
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
            res.status(500).json(buildErrorResponse('LOGIN_FAILED', 'Login failed'));
        }
    }
);

router.post('/select-workspace',
    body('workspaceSelectionToken').isString().isLength({ min: 32, max: 256 }),
    body('workspaceOpaqueId').isString().isLength({ min: 16, max: 128 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }
            const { workspaceSelectionToken, workspaceOpaqueId } = req.body;
            const workspaceNonce = req.cookies?.[WORKSPACE_LOGIN_NONCE_COOKIE];
            const candidate = typeof workspaceNonce === 'string'
                ? await workspaceLoginService.consume(workspaceSelectionToken, workspaceOpaqueId, workspaceNonce)
                : null;
            if (!candidate) {
                clearWorkspaceLoginNonceCookie(res);
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }
            const ipAddress = req.ip || req.socket.remoteAddress || 'unknown';
            const userAgent = req.headers['user-agent'] || '';
            const selectionLock = await authService.checkAccountLock(candidate.email, candidate.companyId, ipAddress);
            if (selectionLock.locked) {
                clearWorkspaceLoginNonceCookie(res);
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }
            const tokens = await authService.generateWorkspaceSelectionLoginSession(
                candidate.userId,
                candidate.companyId,
                candidate.passwordHashDigest,
                req,
            );
            if (!tokens) {
                clearWorkspaceLoginNonceCookie(res);
                res.status(401).json(buildErrorResponse('INVALID_CREDENTIALS', 'Invalid credentials'));
                return;
            }
            await authService.recordLoginAttempt(tokens.user.email, ipAddress, true, tokens.user.companyId, userAgent);
            clearWorkspaceLoginNonceCookie(res);
            sendAuthenticatedLoginResponse(req, res, tokens);
        } catch (error) {
            if (error instanceof DeviceLimitReachedError) {
                clearWorkspaceLoginNonceCookie(res);
                res.status(409).json({ error: { code: error.code, message: `Active device limit reached (${error.maxDevices}). Remove a device and try again.` } });
                return;
            }
            logger.error('Workspace selection login error', { error });
            res.status(500).json(buildErrorResponse('LOGIN_FAILED', 'Login failed'));
        }
    },
);

// ============================================
// REFRESH TOKEN
// ============================================
router.post('/refresh', async (req: Request, res: Response) => {
    try {
        // Browser refresh credentials are cookie-only. Accepting a body token
        // would expose the long-lived credential to JavaScript and storage.
        const refreshToken = req.cookies?.refresh_token;

        if (!refreshToken) {
            res.status(401).json({
                error: {
                    code: 'REFRESH_COOKIE_REQUIRED',
                    message: 'Refresh cookie is required',
                },
            });
            return;
        }

        const tokens = await authService.refreshTokens(refreshToken, req);

        if (!tokens) {
            clearAuthCookies(res);
            res.status(401).json({
                error: {
                    code: 'REFRESH_TOKEN_INVALID',
                    message: 'Invalid or expired refresh token',
                },
            });
            return;
        }

        setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

        res.json({
            success: true,
            data: {
                accessToken: tokens.accessToken,
            },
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
        res.status(500).json({
            error: {
                code: 'TOKEN_REFRESH_FAILED',
                message: 'Token refresh failed',
            },
        });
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
            let decoded: {
                userId?: string;
                companyId?: string;
                type?: string;
            } | undefined;
            try {
                decoded = jwt.verify(accessToken, config.jwtSecret, {
                    algorithms: ['HS256'],
                }) as {
                    userId?: string;
                    companyId?: string;
                    type?: string;
                };
            } catch {
                // Ignore malformed/expired tokens. Never use unverified claims
                // to select another user's sockets for disconnection.
                decoded = undefined;
            }
            if (
                decoded
                && (decoded.type === 'user' || decoded.type === 'impersonation')
                && typeof decoded.userId === 'string'
                && typeof decoded.companyId === 'string'
            ) {
                // Infrastructure failures from this point must reach the outer
                // fail-closed handler; they are not malformed-token failures.
                await authService.revokeAccessToken(accessToken);
                if (decoded.type === 'user') {
                    recordAuthActivity(req, 'USER_LOGOUT', { id: decoded.userId, companyId: decoded.companyId });
                    invalidateUserCache(decoded.userId);
                    disconnectPersonnelSockets(
                        decoded.companyId,
                        [decoded.userId],
                        'session-logged-out',
                    );
                }
            }
        }

        clearAuthCookies(res);
        res.json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
        logger.warn('Logout denied because durable credential revocation is unavailable', {
            requestId: req.requestId,
            code: error instanceof RevocationStoreUnavailableError
                ? error.code
                : 'CREDENTIAL_REVOCATION_FAILED',
            errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        res.status(503).json({
            error: {
                code: 'AUTHORIZATION_UNAVAILABLE',
                message: 'Authentication is temporarily unavailable',
            },
        });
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
        setActivityContext(req, {
            eventCode: 'SESSION_REVOKED', category: 'USER_SESSION', entityType: 'User', entityId: req.user!.id,
            safeMetadata: { scope: 'all-sessions' },
        });
        res.json({ success: true, message: 'Logged out from all devices' });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to logout from all devices' });
    }
});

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
    body('currentPassword').isLength({ min: 8, max: 128 }).custom(isBcryptCompatiblePassword),
    body('newPassword').matches(PASSWORD_POLICY_PATTERN).withMessage(PASSWORD_POLICY_MESSAGE),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('INVALID_PASSWORD_POLICY', PASSWORD_POLICY_MESSAGE));
                return;
            }

            const { currentPassword, newPassword } = req.body;
            if (!isBcryptCompatiblePassword(currentPassword) || !satisfiesPasswordPolicy(newPassword)) {
                res.status(400).json(buildErrorResponse('INVALID_PASSWORD_POLICY', PASSWORD_POLICY_MESSAGE));
                return;
            }

            // Re-authentication is throttled in its own lockout namespace (AUTHN-12,
            // REV-S-01): anonymous login failures must not block a signed-in user.
            const ipAddress = req.ip || req.socket?.remoteAddress || 'unknown';
            const reauthLock = await authService.checkAccountLock(reauthLockKey(req.user!.id), req.user!.companyId, ipAddress);
            if (reauthLock.locked) {
                res.status(429).json(buildErrorResponse(
                    'ACCOUNT_LOCKED',
                    'Too many failed password attempts. Try again later.',
                ));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const user = await db.user.findFirst({
                where: { id: req.user!.id }
            });

            if (!user) {
                res.status(404).json(buildErrorResponse('USER_NOT_FOUND', 'User not found'));
                return;
            }

            const isPasswordValid = await bcrypt.compare(currentPassword, user.passwordHash);
            if (!isPasswordValid) {
                await authService.recordLoginAttempt(
                    reauthLockKey(req.user!.id), ipAddress, false, req.user!.companyId, req.headers['user-agent'] || '',
                );
                res.status(401).json(buildErrorResponse(
                    'CURRENT_PASSWORD_INVALID',
                    'Current password is incorrect',
                ));
                return;
            }

            await db.$transaction(async (tx: IdentityTransaction) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${user.companyId}
                      AND "id" = ${user.id}
                    FOR UPDATE
                `);
                const current = await tx.user.findFirst({
                    where: includeDeletedUserWhere({ id: user.id }),
                    select: {
                        passwordHash: true,
                        isActive: true,
                        deletedAt: true,
                        passwordResetToken: true,
                        passwordResetExpires: true,
                        pendingEmail: true,
                        pendingEmailChangeToken: true,
                        pendingEmailChangeExpires: true,
                        pendingEmailChangeIntentId: true,
                    },
                });
                if (
                    !current
                    || !current.isActive
                    || current.deletedAt !== null
                    || !(await bcrypt.compare(currentPassword, current.passwordHash))
                ) throw Object.assign(new Error('Current password is incorrect'), {
                    code: 'CURRENT_PASSWORD_INVALID',
                });

                // bcrypt compares only the first 72 UTF-8 bytes. Comparing
                // against the locked current hash rejects both exact reuse and
                // distinct strings that map to the same effective credential.
                if (await bcrypt.compare(newPassword, current.passwordHash)) {
                    throw Object.assign(new Error('New password matches current password'), {
                        code: 'PASSWORD_REUSE_NOT_ALLOWED',
                    });
                }

                const newPasswordHash = await bcrypt.hash(newPassword, 12);

                await tx.user.update({
                    where: { id: user.id },
                    data: {
                        passwordHash: newPasswordHash,
                        securityVersion: { increment: 1 },
                        passwordResetToken: null,
                        passwordResetExpires: null,
                        pendingEmail: null,
                        pendingEmailChangeToken: null,
                        pendingEmailChangeExpires: null,
                        pendingEmailChangeIntentId: null,
                    },
                });
                if (current.passwordResetToken) {
                    await expireSecurityEventIntentsInTransaction(tx, {
                        companyId: user.companyId,
                        recipientId: user.id,
                        eventTypes: [SECURITY_PASSWORD_RESET],
                        reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
                    });
                }
                if (current.pendingEmailChangeIntentId) {
                    await expireSecurityEventIntentsInTransaction(tx, {
                        companyId: user.companyId,
                        recipientId: user.id,
                        eventTypes: [SECURITY_EMAIL_CHANGE_NEW, SECURITY_EMAIL_CHANGE_OLD],
                        intentId: current.pendingEmailChangeIntentId,
                        reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
                    });
                }
                await tx.refreshToken.updateMany({
                    where: { userId: user.id, companyId: user.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                await tx.deviceSession.updateMany({
                    where: { userId: user.id, companyId: user.companyId, isActive: true },
                    data: { isActive: false },
                });
                await queuePasswordChangedSecurityEvent(tx, {
                    companyId: user.companyId,
                    recipientId: user.id,
                });
            });
            invalidateUserCache(user.id);
            disconnectPersonnelSockets(
                user.companyId,
                [user.id],
                'password-changed',
            );

            setActivityContext(req, { eventCode: 'PASSWORD_CHANGED', category: 'USER_SESSION', entityType: 'User', entityId: user.id });
            res.json({ success: true, message: 'Password changed successfully' });
        } catch (error: unknown) {
            if (hasErrorCode(error, 'CURRENT_PASSWORD_INVALID')) {
                // Raised inside the locked transaction (password changed concurrently).
                await authService.recordLoginAttempt(
                    reauthLockKey(req.user!.id),
                    req.ip || req.socket?.remoteAddress || 'unknown',
                    false,
                    req.user!.companyId,
                    req.headers['user-agent'] || '',
                ).catch(() => undefined);
                res.status(401).json(buildErrorResponse(
                    'CURRENT_PASSWORD_INVALID',
                    'Current password is incorrect',
                ));
                return;
            }
            if (hasErrorCode(error, 'PASSWORD_REUSE_NOT_ALLOWED')) {
                res.status(409).json(buildErrorResponse(
                    'PASSWORD_REUSE_NOT_ALLOWED',
                    'New password must be different from the current password',
                ));
                return;
            }
            res.status(500).json(buildErrorResponse('CHANGE_PASSWORD_FAILED', 'Failed to change password'));
        }
    }
);

// ============================================
// CHANGE EMAIL — password step-up, pending address, two durable intents
// ============================================
router.post('/change-email',
    authenticate,
    body('currentPassword').isLength({ min: 8, max: 128 }).custom(isBcryptCompatiblePassword),
    body('newEmail').isString().isLength({ min: 3, max: 320 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('INVALID_EMAIL_CHANGE', 'A valid password and email are required'));
                return;
            }
            const { currentPassword } = req.body;
            const newEmail = canonicalizeEmail(req.body?.newEmail);
            if (!isBcryptCompatiblePassword(currentPassword) || !newEmail) {
                res.status(400).json(buildErrorResponse('INVALID_EMAIL_CHANGE', 'A valid password and email are required'));
                return;
            }

            // Re-authentication is throttled in its own lockout namespace (AUTHN-12,
            // REV-S-01): anonymous login failures must not block a signed-in user.
            const ipAddress = req.ip || req.socket?.remoteAddress || 'unknown';
            const reauthLock = await authService.checkAccountLock(reauthLockKey(req.user!.id), req.user!.companyId, ipAddress);
            if (reauthLock.locked) {
                res.status(429).json(buildErrorResponse(
                    'ACCOUNT_LOCKED',
                    'Too many failed password attempts. Try again later.',
                ));
                return;
            }

            // After the lockout gate (a locked user triggers no DNS/SMTP work) and before the
            // transaction (no network I/O under the row lock). Answers 400 regardless of the
            // password, so it reveals nothing about it and never counts as a failed attempt.
            const deliverability = await checkEmailDeliverability(newEmail);
            if (!deliverability.ok) {
                res.status(400).json(buildErrorResponse(
                    'EMAIL_UNDELIVERABLE',
                    'This email address cannot receive mail. Check it and try again.',
                    { reason: deliverability.reason },
                ));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const result = await db.$transaction(async (tx: IdentityTransaction) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${req.user!.companyId}
                      AND "id" = ${req.user!.id}
                    FOR UPDATE
                `);
                const current = await tx.user.findFirst({
                    where: includeDeletedUserWhere({ id: req.user!.id, companyId: req.user!.companyId }),
                    select: {
                        id: true,
                        companyId: true,
                        email: true,
                        passwordHash: true,
                        isActive: true,
                        deletedAt: true,
                        updatedAt: true,
                        pendingEmail: true,
                        pendingEmailChangeIntentId: true,
                    },
                });
                if (!current || !current.isActive || current.deletedAt !== null) {
                    throw Object.assign(new Error('Account unavailable'), { code: 'ACCOUNT_UNAVAILABLE' });
                }
                if (!(await bcrypt.compare(currentPassword, current.passwordHash))) {
                    throw Object.assign(new Error('Current password is incorrect'), { code: 'CURRENT_PASSWORD_INVALID' });
                }
                if (newEmail === current.email) {
                    throw Object.assign(new Error('New email must be different'), { code: 'EMAIL_UNCHANGED' });
                }
                const existing = await tx.user.findFirst({
                    where: includeDeletedUserWhere({
                        companyId: current.companyId,
                        email: newEmail,
                        id: { not: current.id },
                    }),
                    select: { id: true },
                });
                if (existing) throw Object.assign(new Error('Email already in use'), { code: 'EMAIL_IN_USE' });

                const now = new Date();
                const intent = prepareSecurityAction({
                    purpose: 'email-change',
                    companyId: current.companyId,
                    userId: current.id,
                    subjectId: current.id,
                    now,
                });
                if (current.pendingEmailChangeIntentId) {
                    await tx.notificationOutbox.updateMany({
                        where: {
                            companyId: current.companyId,
                            recipientId: current.id,
                            eventType: { in: ['SECURITY_EMAIL_CHANGE_NEW', 'SECURITY_EMAIL_CHANGE_OLD'] },
                            invitationId: current.pendingEmailChangeIntentId,
                            status: { in: ['PENDING', 'QUARANTINED'] },
                        },
                        data: {
                            status: 'DEAD_LETTER',
                            deliveryStatus: 'EXPIRED',
                            deliveryStatusAt: now,
                            processedAt: now,
                            lastError: 'SECURITY_ACTION_SUPERSEDED',
                        },
                    });
                }
                await tx.user.update({
                    where: { id: current.id },
                    data: {
                        pendingEmail: newEmail,
                        pendingEmailChangeToken: intent.tokenDigest,
                        pendingEmailChangeExpires: intent.expiresAt,
                        pendingEmailChangeIntentId: intent.intentId,
                    },
                });
                const outbox = await queueEmailChangeSecurityEvents(tx, {
                    companyId: current.companyId,
                    recipientId: current.id,
                    oldEmail: current.email,
                    newEmail,
                    intentId: intent.intentId,
                    expiresAt: intent.expiresAt,
                    now,
                });
                return { intent, outbox };
            });

            res.status(202).json({
                success: true,
                message: 'Confirm the new email address to complete the change.',
                data: {
                    pendingEmail: newEmail,
                    delivery: { status: 'QUEUED', intents: 2, outboxIds: result.outbox },
                },
            });
        } catch (error: unknown) {
            if (hasErrorCode(error, 'CURRENT_PASSWORD_INVALID')) {
                // Recorded after the transaction so the failure survives its rollback.
                await authService.recordLoginAttempt(
                    reauthLockKey(req.user!.id),
                    req.ip || req.socket?.remoteAddress || 'unknown',
                    false,
                    req.user!.companyId,
                    req.headers['user-agent'] || '',
                ).catch(() => undefined);
                res.status(401).json(buildErrorResponse('CURRENT_PASSWORD_INVALID', 'Current password is incorrect'));
                return;
            }
            if (hasErrorCode(error, 'EMAIL_IN_USE')) {
                res.status(409).json(buildErrorResponse('EMAIL_IN_USE', 'That email is already in use'));
                return;
            }
            if (hasErrorCode(error, 'EMAIL_UNCHANGED')) {
                res.status(409).json(buildErrorResponse('EMAIL_UNCHANGED', 'New email must be different'));
                return;
            }
            res.status(500).json(buildErrorResponse('CHANGE_EMAIL_FAILED', 'Failed to start email change'));
        }
    },
);

// POST-only confirmation: opening a GET link never mutates identity state.
router.post('/change-email/confirm',
    body('token').isLength({ min: 32, max: 4096 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('EMAIL_CHANGE_TOKEN_INVALID', 'Invalid or expired email change token'));
                return;
            }
            const token = req.body?.token;
            const claims = verifySecurityActionToken(token, 'email-change');
            if (!claims || (req.tenantId && req.tenantId !== claims.companyId)) {
                res.status(400).json(buildErrorResponse('EMAIL_CHANGE_TOKEN_INVALID', 'Invalid or expired email change token'));
                return;
            }
            const db = getTenantPrisma(claims.companyId);
            const confirmed = await db.$transaction(async (tx: IdentityTransaction) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${claims.companyId}
                      AND "id" = ${claims.userId}
                    FOR UPDATE
                `);
                const current = await tx.user.findFirst({
                    where: includeDeletedUserWhere({ id: claims.userId, companyId: claims.companyId }),
                    select: {
                        id: true,
                        companyId: true,
                        email: true,
                        isActive: true,
                        deletedAt: true,
                        pendingEmail: true,
                        pendingEmailChangeToken: true,
                        pendingEmailChangeExpires: true,
                        pendingEmailChangeIntentId: true,
                        passwordResetToken: true,
                        passwordResetExpires: true,
                    },
                });
                if (
                    !current
                    || !current.isActive
                    || current.deletedAt !== null
                    || !current.pendingEmail
                    || current.pendingEmailChangeIntentId !== claims.intentId
                    || current.pendingEmailChangeToken !== digestSecurityActionToken(token)
                    || !current.pendingEmailChangeExpires
                    || current.pendingEmailChangeExpires.getTime() !== claims.expiresAt
                    || current.pendingEmailChangeExpires <= new Date()
                ) return false;
                const duplicate = await tx.user.findFirst({
                    where: includeDeletedUserWhere({
                        companyId: current.companyId,
                        email: current.pendingEmail,
                        id: { not: current.id },
                    }),
                    select: { id: true },
                });
                if (duplicate) return false;
                await tx.user.update({
                    where: { id: current.id },
                    data: {
                        email: current.pendingEmail,
                        emailVerified: true,
                        pendingEmail: null,
                        pendingEmailChangeToken: null,
                        pendingEmailChangeExpires: null,
                        pendingEmailChangeIntentId: null,
                        passwordResetToken: null,
                        passwordResetExpires: null,
                        securityVersion: { increment: 1 },
                    },
                });
                if (current.passwordResetToken) {
                    await expireSecurityEventIntentsInTransaction(tx, {
                        companyId: current.companyId,
                        recipientId: current.id,
                        eventTypes: [SECURITY_PASSWORD_RESET],
                        reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
                    });
                }
                await tx.refreshToken.updateMany({
                    where: { userId: current.id, companyId: current.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                await tx.deviceSession.updateMany({
                    where: { userId: current.id, companyId: current.companyId, isActive: true },
                    data: { isActive: false },
                });
                await confirmSecurityEventInTransaction(tx, {
                    companyId: current.companyId,
                    recipientId: current.id,
                    eventType: SECURITY_EMAIL_CHANGE_NEW,
                    intentId: claims.intentId,
                });
                return true;
            });
            if (!confirmed) {
                res.status(400).json(buildErrorResponse('EMAIL_CHANGE_TOKEN_INVALID', 'Invalid or expired email change token'));
                return;
            }
            invalidateUserCache(claims.userId);
            disconnectPersonnelSockets(claims.companyId, [claims.userId], 'email-changed');
            res.json({ success: true, message: 'Email address changed successfully. Please sign in again.' });
        } catch (error) {
            logger.error('Email change confirmation error', { error });
            res.status(500).json(buildErrorResponse('CHANGE_EMAIL_FAILED', 'Failed to confirm email change'));
        }
    },
);

// ============================================
// VERIFY EMAIL (GET) — Redirect to frontend SPA for token handling
// If a user clicks the email link and it hits the API instead of frontend,
// redirect them to the correct frontend URL
// ============================================
router.get('/verify-email', (req: Request, res: Response) => {
    const token = req.query.token as string;
    const purpose = req.query.purpose === 'email-change' ? '&purpose=email-change' : '';
    const frontendUrl = process.env.APP_URL || 'http://localhost:5173';
    if (token) {
        res.redirect(`${frontendUrl}/verify-email?token=${encodeURIComponent(token)}${purpose}`);
    } else {
        res.redirect(`${frontendUrl}/login`);
    }
});

function sendInvalidVerificationToken(res: Response): void {
    res.status(400).json(buildErrorResponse(
        'VERIFICATION_TOKEN_INVALID_OR_EXPIRED',
        'Invalid or expired verification token',
    ));
}

// ============================================
// VERIFY EMAIL — atomically consumes the email token and issues a bound setup challenge
// ============================================
router.post('/verify-email',
    body('token').isString().isLength({ min: 10 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            const token: unknown = req.body?.token;
            // Malformed, unknown, consumed and expired tokens share one
            // response so the endpoint cannot be used to probe token state.
            if (!errors.isEmpty() || typeof token !== 'string') {
                sendInvalidVerificationToken(res);
                return;
            }

            const now = new Date();
            const signedRouting = verifyInvitationRoutingToken(token, now);
            // Pre-tenant discovery is metadata-minimal and keyed by a digest;
            // the stored value can never be replayed as the bearer token.
            const user = signedRouting
                ? { id: signedRouting.userId, companyId: signedRouting.companyId }
                : token.split('.').length === 3
                    ? null
                    : await prisma.user.findFirst({
                        where: {
                            emailVerificationToken: digestInvitationToken(token),
                            emailVerificationExpires: { gt: now },
                            status: UserStatus.PENDING,
                            emailVerified: false,
                        },
                        select: { id: true, companyId: true },
                    });

            if (!user) {
                sendInvalidVerificationToken(res);
                return;
            }

            // AUTHN-16: whoever signed up need not own the mailbox, so a self-registered
            // owner's sign-up password is replaced by an unknowable one when the mailbox
            // owner verifies; the owner then chooses the credential via /set-password.
            // Hashed before the row lock; costs the same as a real hash at login.
            const unusablePasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 12);
            const db = getTenantPrisma(user.companyId);
            const verifiedState = await db.$transaction(async (tx: any) => {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "users"
                    WHERE "companyId" = ${user.companyId}
                      AND "id" = ${user.id}
                    FOR UPDATE
                `);
                const lockedAt = new Date();
                const lockedSignedRouting = signedRouting
                    ? verifyInvitationRoutingToken(token, lockedAt)
                    : null;
                if (
                    signedRouting
                    && (
                        !lockedSignedRouting
                        || lockedSignedRouting.companyId !== signedRouting.companyId
                        || lockedSignedRouting.userId !== signedRouting.userId
                        || lockedSignedRouting.invitationId !== signedRouting.invitationId
                        || lockedSignedRouting.purpose !== signedRouting.purpose
                    )
                ) return null;
                const current = await tx.user.findFirst({
                    where: { id: user.id, _includeDeleted: true },
                    select: {
                        ...USER_AUTHORIZATION_STATE_SELECT,
                        emailVerificationToken: true,
                        emailVerificationExpires: true,
                        emailVerificationInvitationId: true,
                        emailVerificationResendAvailableAt: true,
                    },
                });
                if (
                    !current
                    || current.companyId !== user.companyId
                    || current.deletedAt !== null
                    || (!current.isActive && !isSelfRegistrationLifecycleUser(current))
                    || current.status !== UserStatus.PENDING
                    || current.emailVerified
                    || !invitationTokenMatches(current.emailVerificationToken, token)
                    || !current.emailVerificationExpires
                    || current.emailVerificationExpires <= lockedAt
                    || (lockedSignedRouting && current.emailVerificationInvitationId !== lockedSignedRouting.invitationId)
                ) return null;

                if (!(await confirmInvitationInTransaction(tx, current as any, token, lockedAt))) return null;
                if (isSelfRegistrationLifecycleUser(current)) {
                    await tx.user.update({
                        where: { id: current.id },
                        data: { passwordHash: unusablePasswordHash },
                    });
                }

                return tx.user.findFirst({
                    where: { id: current.id, _includeDeleted: true },
                    select: USER_AUTHORIZATION_STATE_SELECT,
                });
            });
            if (!verifiedState) {
                sendInvalidVerificationToken(res);
                return;
            }
            invalidateUserCache(verifiedState.id);

            const isSelfRegistration = isSelfRegistrationLifecycleUser(verifiedState);
            if (!isSelfRegistration && verifiedState.status === UserStatus.APPROVED) {
                logger.info('Email verified, account activated', { userId: verifiedState.id });
                res.json({
                    success: true,
                    message: 'Email verified. Your account is now active; please sign in.',
                    active: true,
                });
                return;
            }

            const setupToken = jwt.sign(
                {
                    userId: verifiedState.id,
                    companyId: verifiedState.companyId,
                    scope: 'set-password',
                    authzVersion: buildUserAuthorizationVersion(verifiedState as any),
                    // Only this claim lets /set-password overwrite the (unusable) hash of an owner without an inviter.
                    ...(isSelfRegistration ? { flow: 'self-registration' } : {}),
                },
                config.jwtSecret,
                { algorithm: 'HS256', expiresIn: '30m' }
            );

            logger.info('Email verified, setup token issued', { userId: verifiedState.id });

            if (isSelfRegistration && verifiedState.status === UserStatus.PENDING) {
                res.json({
                    success: true,
                    active: false,
                    status: 'PENDING_ADMIN_APPROVAL',
                    // Self-registered evaluation owner: approval is still pending, and the
                    // owner sets the password now with the setup token. Absent for invited users.
                    registrationOutcome: 'PENDING_ADMIN_APPROVAL',
                    message: 'Email verified. Your 30-day evaluation request is awaiting administrator approval.',
                    setupToken,
                    expiresIn: 1800,
                });
                return;
            }

            res.json({
                success: true,
                message: 'Email verified. Please set your password to complete registration.',
                setupToken,
                expiresIn: 1800
            });
        } catch (error) {
            logger.error('Email verification error', { error });
            res.status(500).json(buildErrorResponse(
                'EMAIL_VERIFICATION_FAILED',
                'Email verification failed',
            ));
        }
    }
);

// ============================================
// SET PASSWORD — completes registration after /verify-email (P0-3)
// ============================================
router.post('/set-password',
    body('setupToken').isString().isLength({ min: 20 }),
    body('password').isString().notEmpty(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            const setupToken: unknown = req.body?.setupToken;
            const password: unknown = req.body?.password;
            // A malformed request (missing/non-string fields, truncated setup
            // token) gets a generic message; the password policy is only
            // described once a well-formed request carries a weak password.
            if (!errors.isEmpty() || typeof setupToken !== 'string' || typeof password !== 'string') {
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Invalid request' } });
                return;
            }
            if (!satisfiesPasswordPolicy(password)) {
                res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: PASSWORD_POLICY_MESSAGE } });
                return;
            }

            let payload: any;
            try {
                payload = jwt.verify(setupToken, config.jwtSecret, {
                    algorithms: ['HS256'],
                });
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

            const selfRegistrationFlow = payload.flow === 'self-registration';
            const isSelfRegistrationSetup = (candidate: Parameters<typeof isSelfRegistrationLifecycleUser>[0]) => (
                selfRegistrationFlow && isSelfRegistrationLifecycleUser(candidate)
            );
            const user = await prisma.user.findUnique({ where: { id: payload.userId } });
            if (!user || !user.emailVerified) {
                res.status(400).json({ success: false, error: { code: 'NOT_VERIFIED', message: 'User not found or email not verified' } });
                return;
            }
            // A self-registered owner holds an unusable hash from verification; the
            // setup token's authzVersion (which covers the hash) makes it single-use.
            if (user.status === UserStatus.APPROVED && user.passwordHash && !isSelfRegistrationSetup(user)) {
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
                    || (!current.isActive && !isSelfRegistrationSetup(current))
                    || current.deletedAt
                ) {
                    return 'INELIGIBLE' as const;
                }
                if (buildUserAuthorizationVersion(current as any) !== payload.authzVersion) {
                    return 'STALE' as const;
                }
                const selfRegistrationOwner = isSelfRegistrationSetup(current);
                if (current.status === UserStatus.APPROVED && current.passwordHash && !selfRegistrationOwner) {
                    return 'ALREADY_SET' as const;
                }
                await tx.user.update({
                    where: { id: user.id },
                    // A self-registered owner's activation stays with the evaluation/free lifecycle.
                    data: selfRegistrationOwner ? { passwordHash } : { status: UserStatus.APPROVED, passwordHash },
                });
                await tx.refreshToken.updateMany({
                    where: { userId: user.id, companyId: user.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                await tx.deviceSession.updateMany({
                    where: { userId: user.id, companyId: user.companyId, isActive: true },
                    data: { isActive: false },
                });
                // Proof that the mailbox owner chose this password (ownerPasswordChoiceProof): committed with
                // the hash or not at all, so a lost row cannot let approval retire a password the owner set.
                setActivityContext(req, {
                    eventCode: 'PASSWORD_CHANGED', category: 'USER_SESSION', entityType: 'User', entityId: user.id,
                    safeMetadata: { flow: 'initial-setup' },
                });
                await tx.activityLog.create({ data: buildActivityEventData(req, 'SUCCESS', user) });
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
            if (passwordSetupResult === 'INELIGIBLE') {
                // Not "already set": the account was disabled or removed, so the page must not report success.
                res.status(409).json({ success: false, error: { code: 'SETUP_NOT_AVAILABLE', message: 'This setup link can no longer be used' } });
                return;
            }
            if (passwordSetupResult !== 'SET') {
                res.status(409).json({ success: false, error: { code: 'ALREADY_SET', message: 'Password already set; use /reset-password to change it' } });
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
    body('email')
        .custom((value) => canonicalizeEmail(value) !== null)
        .customSanitizer((value) => canonicalizeEmail(value) ?? value),
    body('organization').optional().isString(),
    async (req: Request, res: Response) => {
        const successMsg = FORGOT_PASSWORD_GENERIC_MESSAGE;
        const startedAt = Date.now();
        const TARGET_MS = 800;
        const finalize = async () => {
            const elapsed = Date.now() - startedAt;
            if (elapsed < TARGET_MS) await new Promise(r => setTimeout(r, TARGET_MS - elapsed));
            res.json({ success: true, message: successMsg });
        };
        try {
            const errors = validationResult(req);
            const email = canonicalizeEmail(req.body?.email) ?? '';
            if (!errors.isEmpty()) {
                await finalize();
                return;
            }

            const companyId = await resolveAuthenticationCompanyId(req, req.body?.organization);
            if (!companyId) {
                await finalize();
                return;
            }
            const user = await getTenantPrisma(companyId).user.findFirst({
                where: { email, companyId },
            });
            if (!user || !user.isActive || user.deletedAt) {
                await finalize();
                return;
            }

            const db = getTenantPrisma(user.companyId);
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
                    select: {
                        isActive: true,
                        deletedAt: true,
                        passwordResetToken: true,
                        passwordResetExpires: true,
                        emailDeliveryComplaintAt: true,
                        updatedAt: true,
                    },
                });
                if (!current || !current.isActive || current.deletedAt || current.emailDeliveryComplaintAt) return;

                if (
                    current.passwordResetToken
                    && current.passwordResetExpires
                    && current.passwordResetExpires > new Date()
                ) {
                    const existing = await tx.notificationOutbox.findFirst({
                        where: {
                            companyId: user.companyId,
                            recipientId: user.id,
                            eventType: SECURITY_PASSWORD_RESET,
                            invitationExpiresAt: current.passwordResetExpires,
                            status: { in: [
                                'PENDING',
                                'PROCESSING',
                                'QUARANTINED',
                                'SENT',
                            ] },
                        },
                        select: { invitationId: true },
                        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                    });
                    if (existing?.invitationId) {
                        const existingToken = buildSecurityActionToken({
                            purpose: 'password-reset',
                            companyId: user.companyId,
                            userId: user.id,
                            subjectId: user.id,
                            intentId: existing.invitationId,
                            expiresAt: current.passwordResetExpires,
                        });
                        if (digestSecurityActionToken(existingToken) === current.passwordResetToken) return;
                    }
                }

                const now = new Date();
                const reset = prepareSecurityAction({
                    purpose: 'password-reset',
                    companyId: user.companyId,
                    userId: user.id,
                    subjectId: user.id,
                    now,
                });
                const resetWrite = await tx.user.updateMany({
                    where: {
                        id: user.id,
                        updatedAt: current.updatedAt,
                        passwordResetToken: current.passwordResetToken,
                    },
                    data: {
                        passwordResetToken: reset.tokenDigest,
                        passwordResetExpires: reset.expiresAt,
                        // Reset-request metadata is not authorization state.
                        updatedAt: current.updatedAt,
                    },
                });
                if (resetWrite.count !== 1) throw new Error('PASSWORD_RESET_STATE_CHANGED');
                await tx.notificationOutbox.updateMany({
                    where: {
                        companyId: user.companyId,
                        recipientId: user.id,
                        eventType: SECURITY_PASSWORD_RESET,
                        status: { in: ['PENDING', 'QUARANTINED'] },
                    },
                    data: {
                        status: 'DEAD_LETTER',
                        deliveryStatus: 'EXPIRED',
                        deliveryStatusAt: now,
                        processedAt: now,
                        lastError: 'SECURITY_ACTION_SUPERSEDED',
                    },
                });
                await queuePasswordResetSecurityEvent(tx, {
                    companyId: user.companyId,
                    recipientId: user.id,
                    intentId: reset.intentId,
                    expiresAt: reset.expiresAt,
                    now,
                });
            });

            logger.info('Password reset requested', { userId: user.id });
            await finalize();
        } catch (error) {
            // The public response is deliberately identical for a missing,
            // suppressed, stale, or temporarily failed account path.
            logger.error('Forgot password request could not be queued', {
                errorType: error instanceof Error ? error.name : typeof error,
            });
            await finalize();
        }
    }
);

// ============================================
// RESET PASSWORD — validates token and sets new password
// ============================================
router.post('/reset-password',
    body('token').isLength({ min: 10 }),
    body('newPassword').isString(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Invalid input'));
                return;
            }

            const { token, newPassword } = req.body;

            // Enforce strong password: min 8 chars, at least 1 uppercase, 1 lowercase, 1 digit
            if (!satisfiesPasswordPolicy(newPassword)) {
                res.status(400).json(buildErrorResponse(
                    'INVALID_PASSWORD_POLICY',
                    PASSWORD_POLICY_MESSAGE,
                ));
                return;
            }

            const claims = verifySecurityActionToken(token, 'password-reset');
            const user = claims
                ? await getTenantPrisma(claims.companyId).user.findFirst({
                    where: {
                        id: claims.userId,
                        companyId: claims.companyId,
                        ...(req.tenantId ? { companyId: req.tenantId } : {}),
                    },
                })
                : await prisma.user.findFirst({
                    where: {
                        passwordResetToken: digestSecurityActionToken(token),
                        passwordResetExpires: { gt: new Date() },
                        ...(req.tenantId ? { companyId: req.tenantId } : {}),
                    },
                });

            if (!user) {
                res.status(400).json(buildErrorResponse(
                    'RESET_TOKEN_INVALID_OR_EXPIRED',
                    'This password reset link is invalid, expired, or has already been used',
                ));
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
                        pendingEmail: true,
                        pendingEmailChangeToken: true,
                        pendingEmailChangeExpires: true,
                        pendingEmailChangeIntentId: true,
                    },
                });
                if (
                    !current
                    || !current.isActive
                    || current.deletedAt
                    || current.passwordResetToken !== digestSecurityActionToken(token)
                    || !current.passwordResetExpires
                    || current.passwordResetExpires <= new Date()
                    || (claims && (
                        claims.companyId !== user.companyId
                        || claims.userId !== user.id
                        || claims.subjectId !== user.id
                        || claims.expiresAt !== current.passwordResetExpires.getTime()
                    ))
                ) return false;

                await tx.user.update({
                    where: { id: user.id },
                    data: {
                        passwordHash,
                        passwordResetToken: null,
                        passwordResetExpires: null,
                        pendingEmail: null,
                        pendingEmailChangeToken: null,
                        pendingEmailChangeExpires: null,
                        pendingEmailChangeIntentId: null,
                    },
                });
                if (current.pendingEmailChangeIntentId) {
                    await expireSecurityEventIntentsInTransaction(tx, {
                        companyId: user.companyId,
                        recipientId: user.id,
                        eventTypes: [SECURITY_EMAIL_CHANGE_NEW, SECURITY_EMAIL_CHANGE_OLD],
                        intentId: current.pendingEmailChangeIntentId,
                        reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
                    });
                }
                await tx.refreshToken.updateMany({
                    where: { userId: user.id, companyId: user.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                await tx.deviceSession.updateMany({
                    where: { userId: user.id, companyId: user.companyId, isActive: true },
                    data: { isActive: false },
                });
                if (claims) {
                    await confirmSecurityEventInTransaction(tx, {
                        companyId: user.companyId,
                        recipientId: user.id,
                        eventType: SECURITY_PASSWORD_RESET,
                        intentId: claims.intentId,
                    });
                }
                return true;
            });
            if (!passwordWasReset) {
                res.status(400).json(buildErrorResponse(
                    'RESET_TOKEN_INVALID_OR_EXPIRED',
                    'This password reset link is invalid, expired, or has already been used',
                ));
                return;
            }
            invalidateUserCache(user.id);
            disconnectPersonnelSockets(user.companyId, [user.id], 'password-reset');

            logger.info('Password reset completed', { userId: user.id });
            recordAuthActivity(req, 'PASSWORD_RESET', user);
            res.json({ success: true, message: 'Password reset successfully. Please login with your new password.' });
        } catch (error) {
            logger.error('Reset password error', { error });
            res.status(500).json(buildErrorResponse('RESET_PASSWORD_FAILED', 'Failed to reset password'));
        }
    }
);

export default router;
