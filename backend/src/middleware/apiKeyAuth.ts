/**
 * API Key Authentication Middleware
 * Supports enterprise customers authenticating via API key instead of JWT.
 *
 * Flow:
 * 1. Extract key from Authorization: Bearer gemi_xxxx header
 * 2. Lookup by prefix in ApiKey table
 * 3. Verify full key against the stored hash (sha256 hex; legacy rows are bcrypt)
 * 4. Check isActive, expiresAt, plan feature flag
 * 5. In-memory sliding window rate limit
 * 6. Update lastUsedAt
 * 7. Set req.user (synthetic) + req.apiKeyId + req.apiKeyPermissions
 */
import { Request, Response, NextFunction } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { planService } from '../services/planService';
import { companyIdFromApiKey, normalizeApiKeyScope, prefixFromApiKey } from '../services/apiKeyScope';
import { verifyApiKeyHash } from '../utils/apiKeyHash';
import logger from '../config/logger';
import { COMPANY_AUTHENTICATION_STATE_SELECT, isCompanyAuthenticationEligible } from '../utils/userAuthorizationVersion';

// Extend Express Request for API key auth
declare global {
    namespace Express {
        interface Request {
            apiKeyId?: string;
            apiKeyPermissions?: string[];
            apiKeyFacilityIds?: string[];
            apiKeyName?: string;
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
    const reject = (status: number, code: string, message: string, details?: Record<string, unknown>) => {
        res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });
    };
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer gemi_')) {
            reject(401, 'API_KEY_REQUIRED', 'API key required. Format: Bearer gemi_xxxx');
            return;
        }

        const rawKey = authHeader.slice(7); // Remove "Bearer "
        const companyId = companyIdFromApiKey(rawKey);
        const prefix = prefixFromApiKey(rawKey);
        if (!companyId || !prefix || (req.tenantId && req.tenantId !== companyId)) {
            reject(401, 'API_KEY_INVALID', 'Invalid API key');
            return;
        }
        const db = getTenantPrisma(companyId);

        const apiKey = await db.apiKey.findFirst({
            where: { prefix, isActive: true },
            include: {
                company: {
                    select: {
                        ...COMPANY_AUTHENTICATION_STATE_SELECT,
                        id: true,
                        name: true,
                        plan: true,
                        features: true,
                    },
                },
            },
        });

        if (!apiKey) {
            reject(401, 'API_KEY_INVALID', 'Invalid API key');
            return;
        }

        // Same tenant lifecycle gate as interactive login: suspended, expired
        // subscription and expired trial companies cannot use their keys.
        if (!isCompanyAuthenticationEligible(apiKey.company)) {
            reject(403, 'TENANT_SUSPENDED', 'Company account is suspended');
            return;
        }

        // Check apiAccess feature flag
        const hasApiAccess = await planService.canUseFeature(apiKey.companyId, 'apiAccess');
        if (!hasApiAccess) {
            reject(403, 'API_ACCESS_UNAVAILABLE', 'API access is not available on your current plan');
            return;
        }

        // Check expiration
        if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() <= Date.now()) {
            reject(401, 'API_KEY_EXPIRED', 'API key has expired');
            return;
        }

        // Verify full key against hash
        const isValid = await verifyApiKeyHash(rawKey, apiKey.keyHash);
        if (!isValid) {
            reject(401, 'API_KEY_INVALID', 'Invalid API key');
            return;
        }

        // Rate limit check
        if (!checkRateLimit(apiKey.id, apiKey.rateLimit)) {
            const remaining = getRemainingRequests(apiKey.id, apiKey.rateLimit);
            res.setHeader('Retry-After', '3600');
            reject(429, 'API_RATE_LIMITED', 'Rate limit exceeded', { limit: apiKey.rateLimit, remaining, retryAfterSeconds: 3600 });
            return;
        }

        // Set rate limit headers
        const remaining = getRemainingRequests(apiKey.id, apiKey.rateLimit);
        res.setHeader('X-RateLimit-Limit', apiKey.rateLimit);
        res.setHeader('X-RateLimit-Remaining', remaining);

        // Update lastUsedAt (fire-and-forget)
        db.apiKey.update({
            where: { id: apiKey.id },
            data: { lastUsedAt: new Date() },
        }).catch((err: any) => {
            logger.warn('Failed to update API key lastUsedAt', { error: err });
        });

        // Synthesize req.user for downstream route handlers
        // API keys should NOT get blanket ADMIN — use the stored role or default to USER
        const scope = normalizeApiKeyScope(apiKey.permissions);
        req.user = {
            id: `apikey:${apiKey.id}`,
            email: 'api-key@neryth.invalid',
            name: apiKey.name,
            role: 'VIEWER',
            companyId: apiKey.companyId,
        };
        req.apiKeyId = apiKey.id;
        req.apiKeyPermissions = scope.permissions;
        req.apiKeyFacilityIds = scope.facilityIds;
        req.apiKeyName = apiKey.name;

        next();
    } catch (error) {
        logger.error('API key authentication error', { errorCode: error instanceof Error ? error.name : 'UNKNOWN' });
        reject(500, 'API_KEY_AUTH_FAILED', 'Authentication error');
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
                error: {
                    code: 'API_PERMISSION_DENIED',
                    message: 'API key lacks the required permission',
                    details: { required: permissions, missing },
                },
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
