import type { Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { mobileErrorBody } from './mobileAuth';
import { isMobileApiRequest } from './mobileBoundary';
import { createRateLimitStore } from './redisRateLimitStore';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function apiRateLimitHandler(req: Request, res: Response): void {
    if (isMobileApiRequest(req)) {
        res.status(429).json(mobileErrorBody('MOBILE_RATE_LIMITED', 'Too many mobile requests; try again later'));
        return;
    }
    res.status(429).json({ success: false, error: 'Too many requests, please try again later' });
}

export function createMobileMutationLimiter(max = 120) {
    return rateLimit({
        windowMs: 15 * 60 * 1_000,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        validate: false,
        store: createRateLimitStore('mobile-mutation'),
        keyGenerator: (req) => ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown', 56),
        skip: (req) => SAFE_METHODS.has(req.method.toUpperCase()),
        handler: (_req, res) => res.status(429).json(mobileErrorBody('MOBILE_RATE_LIMITED', 'Too many mobile requests; try again later')),
    });
}

export const mobileMutationLimiter = createMobileMutationLimiter();
