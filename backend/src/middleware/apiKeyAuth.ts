/**
 * API Key Authentication Middleware
 * Supports enterprise customers authenticating via API key instead of JWT.
 *
 * Flow:
 * 1. Extract key from Authorization: Bearer gemi_xxxx header
 * 2. Lookup by prefix in ApiKey table
 * 3. Verify full key against stored bcrypt hash
 * 4. Check isActive, expiresAt, plan feature flag
 * 5. In-memory sliding window rate limit
 * 6. Update lastUsedAt
 * 7. Set req.user (synthetic) + req.apiKeyId + req.apiKeyPermissions
 */
import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../config/database';
import { planService } from '../services/planService';
import logger from '../config/logger';

// Extend Express Request for API key auth
declare global {
    namespace Express {
        interface Request {
            apiKeyId?: string;
            apiKeyPermissions?: string[];
        }
    }
}

// ─── In-memory sliding window rate limiter with cleanup ──────────
interface RateBucket {
    count: number;
    windowStart: number;
}
const rateBuckets = new Map<string, RateBucket>();
const RATE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_BUCKETS = 10000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

// Periodic cleanup of expired buckets to prevent memory leak
setInterval(() => {
    const now = Date.now();
    let cleaned = 0;
    for (const [key, bucket] of rateBuckets.entries()) {
        if (now - bucket.windowStart > RATE_WINDOW_MS) {
            rateBuckets.delete(key);
            cleaned++;
        }
    }
    if (cleaned > 0) {
        logger.debug(`Rate bucket cleanup: removed ${cleaned} expired entries, ${rateBuckets.size} remaining`);
    }
}, CLEANUP_INTERVAL_MS).unref();

function checkRateLimit(keyId: string, limit: number): boolean {
    const now = Date.now();
    const bucket = rateBuckets.get(keyId);

    if (!bucket || now - bucket.windowStart > RATE_WINDOW_MS) {
        // Enforce max bucket count to prevent memory exhaustion
        if (rateBuckets.size >= MAX_BUCKETS && !rateBuckets.has(keyId)) {
            const sorted = [...rateBuckets.entries()].sort((a, b) => a[1].windowStart - b[1].windowStart);
            const toRemove = Math.floor(sorted.length / 2);
            for (let i = 0; i < toRemove; i++) {
                rateBuckets.delete(sorted[i][0]);
            }
            logger.warn(`Rate bucket size cap hit: evicted ${toRemove} oldest entries`);
        }
        rateBuckets.set(keyId, { count: 1, windowStart: now });
        return true;
    }

    if (bucket.count >= limit) {
        return false;
    }

    bucket.count++;
    return true;
}

function getRemainingRequests(keyId: string, limit: number): number {
    const bucket = rateBuckets.get(keyId);
    if (!bucket) return limit;
    const now = Date.now();
    if (now - bucket.windowStart > RATE_WINDOW_MS) return limit;
    return Math.max(0, limit - bucket.count);
}

// ─── Main middleware ──────────────────────────────────────────────

/**
 * Authenticate API key from Authorization header.
 * Use INSTEAD of `authenticate` for endpoints that accept API keys.
 */
export const authenticateApiKey = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer gemi_')) {
            res.status(401).json({ error: 'API key required. Format: Bearer gemi_xxxx' });
            return;
        }

        const rawKey = authHeader.slice(7); // Remove "Bearer "
        const prefix = rawKey.substring(0, 12); // "gemi_" + first 7 chars of key

        // Find API key by prefix
        const apiKey = await prisma.apiKey.findFirst({
            where: { prefix, isActive: true },
            include: {
                company: {
                    select: {
                        id: true,
                        name: true,
                        isActive: true,
                        plan: true,
                        features: true,
                    },
                },
            },
        });

        if (!apiKey) {
            res.status(401).json({ error: 'Invalid API key' });
            return;
        }

        // Check company is active
        if (!apiKey.company.isActive) {
            res.status(403).json({ error: 'Company account is suspended' });
            return;
        }

        // Check apiAccess feature flag
        const hasApiAccess = await planService.canUseFeature(apiKey.companyId, 'apiAccess');
        if (!hasApiAccess) {
            res.status(403).json({ error: 'API access is not available on your current plan. Upgrade to Enterprise.' });
            return;
        }

        // Check expiration
        if (apiKey.expiresAt && new Date(apiKey.expiresAt) < new Date()) {
            res.status(401).json({ error: 'API key has expired' });
            return;
        }

        // Verify full key against hash
        const isValid = await bcrypt.compare(rawKey, apiKey.keyHash);
        if (!isValid) {
            res.status(401).json({ error: 'Invalid API key' });
            return;
        }

        // Rate limit check
        if (!checkRateLimit(apiKey.id, apiKey.rateLimit)) {
            const remaining = getRemainingRequests(apiKey.id, apiKey.rateLimit);
            res.status(429).json({
                error: 'Rate limit exceeded',
                limit: apiKey.rateLimit,
                remaining,
                retryAfter: '1 hour',
            });
            return;
        }

        // Set rate limit headers
        const remaining = getRemainingRequests(apiKey.id, apiKey.rateLimit);
        res.setHeader('X-RateLimit-Limit', apiKey.rateLimit);
        res.setHeader('X-RateLimit-Remaining', remaining);

        // Update lastUsedAt (fire-and-forget)
        prisma.apiKey.update({
            where: { id: apiKey.id },
            data: { lastUsedAt: new Date() },
        }).catch((err: any) => {
            logger.warn('Failed to update API key lastUsedAt', { error: err });
        });

        // Synthesize req.user for downstream route handlers
        // API keys should NOT get blanket SYSTEM_ADMIN — use the stored role or default to USER
        const permissions = (apiKey.permissions as string[]) || [];
        const apiKeyRole = (apiKey as any).role || 'USER';
        req.user = {
            id: `apikey:${apiKey.id}`,
            email: `api@${apiKey.company.name}`,
            name: apiKey.name,
            role: apiKeyRole as any,
            companyId: apiKey.companyId,
        };
        req.apiKeyId = apiKey.id;
        req.apiKeyPermissions = permissions;

        next();
    } catch (error) {
        logger.error('API key authentication error', { error });
        res.status(500).json({ error: 'Authentication error' });
    }
};

/**
 * Combined auth: Accept EITHER JWT cookie/header OR API key.
 * Tries JWT first (from existing authenticate middleware pattern),
 * falls back to API key if JWT is not present.
 */
export const authenticateAny = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    const authHeader = req.headers.authorization;

    // If the auth header starts with "Bearer gemi_", it's an API key
    if (authHeader && authHeader.startsWith('Bearer gemi_')) {
        return authenticateApiKey(req, res, next);
    }

    // Otherwise, delegate to standard JWT auth
    // Import dynamically to avoid circular dependency
    const { authenticate } = await import('./auth');
    return authenticate(req, res, next);
};

/**
 * Permission check middleware for API key endpoints.
 * Must be used AFTER authenticateApiKey or authenticateAny.
 */
export function requireApiPermission(...permissions: string[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
        // If authenticated via JWT (not API key), allow through (JWT users have full access)
        if (!req.apiKeyId) {
            next();
            return;
        }

        const keyPerms = req.apiKeyPermissions || [];
        const missing = permissions.filter(p => !keyPerms.includes(p));

        if (missing.length > 0) {
            res.status(403).json({
                error: 'Yetersiz API iznleri',
                required: permissions,
                missing,
            });
            return;
        }

        next();
    };
}

// Available API permissions
export const API_PERMISSIONS = [
    'read:facilities', 'write:facilities',
    'read:systems', 'write:systems',
    'read:parts', 'write:parts',
    'read:maintenance', 'write:maintenance',
    'read:work-orders', 'write:work-orders',
    'read:inventory', 'write:inventory',
    'read:fleet',
] as const;

export type ApiPermission = typeof API_PERMISSIONS[number];
