/**
 * CSRF Protection Middleware — Double-Submit Cookie Pattern
 *
 * 1. On every response, sets a `csrf-token` cookie (NOT httpOnly, so frontend JS can read it)
 * 2. On POST/PUT/PATCH/DELETE, validates `X-CSRF-Token` header matches the cookie
 * 3. Skips CSRF only at the dedicated external API router boundary
 * 4. Skips CSRF for public endpoints and GET/HEAD/OPTIONS
 */
import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { MobileApiError } from '../services/mobileAuthService';
import { mobileErrorBody, resolveMobileAuth, resolveMobileDeviceRecoveryAuth } from './mobileAuth';

const CSRF_COOKIE_NAME = 'csrf-token';
const CSRF_HEADER_NAME = 'x-csrf-token';
const CSRF_TOKEN_LENGTH = 32;

// Public POST endpoints cannot rely on a pre-existing CSRF cookie: users reach
// them from a fresh browser session or directly from an email link. Match the
// method and the complete normalized path so similarly prefixed protected
// routes (for example /api/auth/login-audit) never inherit an exemption.
const CSRF_EXEMPT_ROUTES = new Set([
    'POST /api/auth/login',
    'POST /api/v1/auth/login',
    'POST /api/auth/admin/login',
    'POST /api/v1/auth/admin/login',
    'POST /api/auth/verify-email',
    'POST /api/v1/auth/verify-email',
    'POST /api/auth/set-password',
    'POST /api/v1/auth/set-password',
    'POST /api/auth/forgot-password',
    'POST /api/v1/auth/forgot-password',
    'POST /api/auth/reset-password',
    'POST /api/v1/auth/reset-password',
    'POST /api/register',
    'POST /api/v1/register',
    'POST /api/error-report',
    'POST /api/v1/mobile/auth/workspace',
    'POST /api/v1/mobile/auth/challenge',
    'POST /api/v1/mobile/auth/login',
    'POST /api/v1/mobile/auth/refresh',
    // Inbound integration webhook: called by external systems without cookies;
    // the handler authenticates every request with an HMAC signature.
    'POST /api/integrations/webhook/receive',
    'POST /api/v1/integrations/webhook/receive',
]);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type MobileMutationAuthPolicy = 'STANDARD' | 'DEVICE_RECOVERY';
type MobileMutationAuthorizer = (
    req: Request,
    policy: MobileMutationAuthPolicy,
) => ReturnType<typeof resolveMobileAuth>;

const defaultMobileMutationAuthorizer: MobileMutationAuthorizer = (req, policy) => (
    policy === 'DEVICE_RECOVERY' ? resolveMobileDeviceRecoveryAuth(req) : resolveMobileAuth(req)
);
let mobileMutationAuthorizer: MobileMutationAuthorizer = defaultMobileMutationAuthorizer;

/** @internal Focused middleware tests only. */
export function _setMobileMutationAuthorizerForTesting(authorizer?: MobileMutationAuthorizer): void {
    mobileMutationAuthorizer = authorizer ?? defaultMobileMutationAuthorizer;
}

// Mobile mutations whose route authenticates with the DEVICE_RECOVERY policy
// (routes/mobile.ts: authenticateMobileDeviceRecovery). The CSRF boundary must
// apply the same policy, otherwise a user whose mobile access was disabled
// could never revoke a device. Matched against the exact method and the
// normalized (lower-cased, trailing-slash-free) path.
const MOBILE_DEVICE_RECOVERY_MUTATIONS: ReadonlyArray<{ method: string; path: RegExp }> = [
    { method: 'DELETE', path: /^\/api\/v1\/mobile\/devices\/[^/]+$/ },
];

export function mobileMutationAuthPolicy(method: string, normalizedPath: string): MobileMutationAuthPolicy {
    const upperMethod = method.toUpperCase();
    return MOBILE_DEVICE_RECOVERY_MUTATIONS.some((entry) => (
        entry.method === upperMethod && entry.path.test(normalizedPath)
    )) ? 'DEVICE_RECOVERY' : 'STANDARD';
}

function normalizePath(value: string): string {
    const normalized = value.toLowerCase().replace(/\/+$/, '');
    return normalized || '/';
}

/**
 * Set CSRF token cookie on every response.
 */
export function csrfTokenSetter(req: Request, res: Response, next: NextFunction): void {
    // Only set the cookie if it doesn't already exist
    if (!req.cookies?.[CSRF_COOKIE_NAME]) {
        const token = crypto.randomBytes(CSRF_TOKEN_LENGTH).toString('hex');
        res.cookie(CSRF_COOKIE_NAME, token, {
            httpOnly: false, // Frontend JS must read this
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict',
            path: '/',
            maxAge: 24 * 60 * 60 * 1000, // 24 hours
        });
    }
    next();
}

/**
 * Validate CSRF token on state-changing requests.
 */
export async function csrfProtection(req: Request, res: Response, next: NextFunction): Promise<void> {
    const method = req.method.toUpperCase();

    // Skip safe methods
    if (SAFE_METHODS.has(method)) {
        return next();
    }

    // Skip exact public method/path pairs. Express accepts a trailing slash by
    // default, so normalize only that suffix without weakening segment checks.
    const routeKey = `${method} ${normalizePath(req.path)}`;
    if (CSRF_EXEMPT_ROUTES.has(routeKey)) {
        return next();
    }

    // Native mutations can never bypass CSRF merely by presenting a bearer
    // shape. Validate mobile token type, current authorization, and the active
    // bound device before skipping browser cookie validation.
    const mobilePath = normalizePath(req.path);
    if (mobilePath.startsWith('/api/v1/mobile/')) {
        try {
            await mobileMutationAuthorizer(req, mobileMutationAuthPolicy(method, mobilePath));
            return next();
        } catch (error) {
            // Preserve the authorization outcome the route itself would have
            // produced (e.g. 401 MOBILE_TOKEN_INVALID drives the native
            // refresh-and-retry path; 503 is retryable). Anything that is not a
            // classified mobile authorization error stays a generic 403.
            if (error instanceof MobileApiError && error.statusCode >= 400 && error.statusCode <= 599) {
                res.status(error.statusCode).json(mobileErrorBody(error.code, error.message));
                return;
            }
            res.status(403).json(mobileErrorBody('MOBILE_CSRF_BOUNDARY_REJECTED', 'Verified mobile device authorization is required'));
            return;
        }
    }

    // The external router is API-key-only and authenticates every request with
    // authenticateApiKey before a handler runs. Keep the CSRF exemption bound
    // to that exact route tree; a caller-controlled Bearer prefix is not proof
    // that any credential was authenticated.
    const requestPath = normalizePath(req.path);
    if (requestPath === '/api/external' || requestPath.startsWith('/api/external/')) {
        return next();
    }

    // Validate: header token must match cookie token
    const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
    const headerToken = req.headers[CSRF_HEADER_NAME] as string | undefined;

    if (!cookieToken || !headerToken) {
        res.status(403).json({
            success: false,
            error: 'CSRF token missing',
        });
        return;
    }

    // Timing-safe comparison to prevent timing attacks
    if (cookieToken.length !== headerToken.length) {
        res.status(403).json({
            success: false,
            error: 'CSRF token invalid',
        });
        return;
    }

    const cookieBuf = Buffer.from(cookieToken);
    const headerBuf = Buffer.from(headerToken);

    if (!crypto.timingSafeEqual(cookieBuf, headerBuf)) {
        res.status(403).json({
            success: false,
            error: 'CSRF token invalid',
        });
        return;
    }

    next();
}
