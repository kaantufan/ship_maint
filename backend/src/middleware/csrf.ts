/**
 * CSRF Protection Middleware — Double-Submit Cookie Pattern
 *
 * 1. On every response, sets a `csrf-token` cookie (NOT httpOnly, so frontend JS can read it)
 * 2. On POST/PUT/PATCH/DELETE, validates `X-CSRF-Token` header matches the cookie
 * 3. Skips CSRF for API key authenticated requests (they use Bearer tokens)
 * 4. Skips CSRF for public endpoints and GET/HEAD/OPTIONS
 */
import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

const CSRF_COOKIE_NAME = 'csrf-token';
const CSRF_HEADER_NAME = 'x-csrf-token';
const CSRF_TOKEN_LENGTH = 32;

// Paths that skip CSRF validation (public endpoints)
const CSRF_EXEMPT_PATHS = [
    '/api/v1/auth/login',
    '/api/v1/auth/admin/login',
    '/api/v1/auth/refresh',
    '/api/register',
    '/api/scan',
    '/api/health',
    '/api/v1/branding/public',
    '/api/internal/check-domain',
];

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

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
export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
    // Skip safe methods
    if (SAFE_METHODS.has(req.method)) {
        return next();
    }

    // Skip exempt paths
    const path = req.path.toLowerCase();
    if (CSRF_EXEMPT_PATHS.some(exempt => path.startsWith(exempt.toLowerCase()))) {
        return next();
    }

    // Skip for API key authenticated requests (Bearer gemi_ pattern)
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer gemi_')) {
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
