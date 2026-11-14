import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { canonicalRegistrationEmailDigest } from '../config/selfRegistration';

export function registrationIpRateLimitKey(req: Request): string {
    return `ip:${req.ip || 'unknown'}`;
}

export function registrationEmailRateLimitKey(req: Request): string | null {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const secret = process.env.SELF_REGISTRATION_HMAC_SECRET || '';
    if (email && secret.length >= 32) {
        try {
            return `email:${canonicalRegistrationEmailDigest(email, secret)}`;
        } catch {
            return null;
        }
    }
    return null;
}

export const registrationRateLimitHandler = (_req: Request, res: Response) => {
    res.status(429).json({
        success: false,
        error: {
            code: 'REGISTRATION_RATE_LIMITED',
            message: 'Too many registration attempts. Please try again later.',
        },
    });
};

// The public mode lookup is read on every sign-up page view; it must not burn the POST budget.
export const isRegistrationConfigRead = (req: Request): boolean => req.method === 'GET' && req.path === '/config';

export const registrationIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: registrationIpRateLimitKey,
    skip: isRegistrationConfigRead,
    handler: registrationRateLimitHandler,
    validate: false,
});

export const registrationEmailLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => registrationEmailRateLimitKey(req) || 'email:invalid',
    skip: (req) => isRegistrationConfigRead(req) || registrationEmailRateLimitKey(req) === null,
    handler: registrationRateLimitHandler,
    validate: false,
});
