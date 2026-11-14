import type { Request } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { createRateLimitStore } from './redisRateLimitStore';

export const aiUserRateLimitKey = (req: Request): string =>
    req.user?.id || (req.ip ? ipKeyGenerator(req.ip, 56) : 'anon');

/**
 * Cost-bearing AI operations share these exact middleware instances across
 * routers. Creating one limiter per route would let an actor multiply the
 * documented allowance by switching endpoints.
 */
export const aiRateLimitBurst = rateLimit({
    windowMs: 60 * 1000,
    max: 5,
    keyGenerator: aiUserRateLimitKey,
    store: createRateLimitStore('ai-burst'),
    message: {
        error: {
            code: 'AI_BURST_LIMIT',
            message: 'Too many AI requests. Please try again shortly.',
        },
    },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
});

export const aiRateLimitDaily = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    max: 100,
    keyGenerator: aiUserRateLimitKey,
    store: createRateLimitStore('ai-daily'),
    message: {
        error: {
            code: 'AI_DAILY_LIMIT',
            message: 'Daily AI request limit reached. Please try again tomorrow.',
        },
    },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
});
