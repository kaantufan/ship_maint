import crypto from 'crypto';
import type { Request } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { canonicalizeEmail } from '../utils/emailCanonicalization';
import { createRateLimitStore } from './redisRateLimitStore';

// IPv6 clients own a whole /64 (often /56), so key them by /56 or each address is a new bucket.
export const clientIpKey = (req: Request): string =>
    ipKeyGenerator(req.ip || req.socket?.remoteAddress || 'unknown', 56);

export const tenantKeyGenerator = (req: Request): string =>
    `${req.tenantId || 'global'}:${clientIpKey(req)}`;

/** User id of a request whose access token has a valid signature; no DB or revocation lookup. */
function verifiedUserId(req: Request): string | null {
    const header = req.headers.authorization;
    const token = req.cookies?.access_token || (header?.startsWith('Bearer ') ? header.substring(7) : undefined);
    if (!token) return null;
    try {
        const claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as { type?: unknown; userId?: unknown };
        return (claims.type === 'user' || claims.type === 'impersonation') && typeof claims.userId === 'string'
            ? claims.userId
            : null;
    } catch {
        return null;
    }
}

/** Per verified user, so a crew sharing one egress IP does not share one budget; else per IP. */
export const generalKeyGenerator = (req: Request): string => {
    const userId = verifiedUserId(req);
    return userId ? `${req.tenantId || 'global'}:user:${userId}` : tenantKeyGenerator(req);
};

const emailDigestKey = (req: Request): string | null => {
    const email = canonicalizeEmail(req.body?.email);
    return email ? `email:${req.tenantId || 'global'}:${crypto.createHash('sha256').update(email).digest('hex')}` : null;
};

export const FORGOT_PASSWORD_GENERIC_MESSAGE = 'If an account exists with this email, a password reset email has been queued.';

// Mailbox-bomb cap per address across IPs. Answers like the route does (same body, same 800 ms
// floor), so it is no oracle. The mails already sent within the hour stay usable for the owner.
export const forgotPasswordEmailLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 3,
    keyGenerator: (req) => emailDigestKey(req) ?? 'email:invalid',
    skip: (req) => emailDigestKey(req) === null,
    handler: (_req, res) => { setTimeout(() => res.json({ success: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE }), 800); },
    standardHeaders: false,
    legacyHeaders: false,
    store: createRateLimitStore('forgot-password-email'),
    validate: false,
});
