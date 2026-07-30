import type { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { config } from '../config';

type UserRateLimitClaims = {
    userId?: unknown;
    companyId?: unknown;
    type?: unknown;
};

type AdminRateLimitClaims = {
    adminId?: unknown;
    type?: unknown;
};

function bearerToken(req: Request): string | undefined {
    const authorization = req.headers.authorization;
    return authorization?.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : undefined;
}

function candidateTokens(req: Request): string[] {
    const candidates = [
        req.cookies?.access_token,
        req.cookies?.admin_access_token,
        bearerToken(req),
    ];
    return [...new Set(candidates.filter(
        (token): token is string => typeof token === 'string' && token.length > 0
    ))];
}

function verifiedUserId(token: string): string | undefined {
    try {
        const claims = jwt.verify(token, config.jwtSecret, {
            algorithms: ['HS256'],
        }) as UserRateLimitClaims;
        if (
            (claims.type === 'user' || claims.type === 'impersonation')
            && typeof claims.userId === 'string'
            && claims.userId.length > 0
            && typeof claims.companyId === 'string'
            && claims.companyId.length > 0
        ) {
            return claims.userId;
        }
    } catch {
        // An invalid or expired token must stay in the IP-scoped anonymous bucket.
    }
    return undefined;
}

function verifiedAdminId(token: string): string | undefined {
    if (!config.adminJwtSecret) return undefined;
    try {
        const claims = jwt.verify(token, config.adminJwtSecret, {
            algorithms: ['HS256'],
            issuer: 'neryth-admin',
            audience: 'neryth-admin-api',
        }) as AdminRateLimitClaims;
        if (
            claims.type === 'admin'
            && typeof claims.adminId === 'string'
            && claims.adminId.length > 0
        ) {
            return claims.adminId;
        }
    } catch {
        // An invalid or expired token must stay in the IP-scoped anonymous bucket.
    }
    return undefined;
}

function resolvedTenantId(req: Request): string {
    return typeof (req as Request & { tenantId?: unknown }).tenantId === 'string'
        && (req as Request & { tenantId: string }).tenantId.length > 0
        ? (req as Request & { tenantId: string }).tenantId
        : 'global';
}

export function tenantIpRateLimitKey(req: Request): string {
    return `${resolvedTenantId(req)}:ip:${ipKeyGenerator(req.ip || 'unknown')}`;
}

export function tenantRateLimitKey(req: Request): string {
    const tenantId = resolvedTenantId(req);

    for (const token of candidateTokens(req)) {
        const userId = verifiedUserId(token);
        if (userId) return `${tenantId}:user:${userId}`;

        const adminId = verifiedAdminId(token);
        if (adminId) return `${tenantId}:admin:${adminId}`;
    }

    return tenantIpRateLimitKey(req);
}
