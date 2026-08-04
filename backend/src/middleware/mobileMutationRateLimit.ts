import type { Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { mobileErrorBody } from './mobileAuth';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isMobileApiPath(requestUrl: string): boolean {
    return /^\/api\/v1\/mobile(?:\/|\?|$)/.test(requestUrl);
}

export function apiRateLimitHandler(req: Request, res: Response): void {
    if (isMobileApiPath(req.originalUrl)) {
        res.status(429).json(mobileErrorBody('MOBILE_RATE_LIMITED', 'Too many mobile requests; try again later'));
        return;
    }
    res.status(429).json({ success: false, error: 'Too many requests, please try again later' });
}

export function createMobileMutationLimiter(max = 120) {
    return rateLimit({
        windowMs: 15 * 60 * 1000,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        validate: false,
        // This boundary runs before a token can be trusted. Use the existing
        // library's IPv6-aware IP partition instead of attacker-controlled JWT
        // claims, headers, installation IDs, or raw unbounded strings.
        keyGenerator: (req) => ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown', 56),
        skip: (req) => SAFE_METHODS.has(req.method.toUpperCase()),
        handler: (_req, res) => {
            res.status(429).json(mobileErrorBody('MOBILE_RATE_LIMITED', 'Too many mobile requests; try again later'));
        },
    });
}

export const mobileMutationLimiter = createMobileMutationLimiter();
