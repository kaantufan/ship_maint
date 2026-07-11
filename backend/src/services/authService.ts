import { prisma } from '../config/database';
import { config } from '../config';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { UserRole } from '@prisma/client';
import { redisSetRevokedToken, redisIsRevokedToken } from './cacheInvalidator';

/**
 * Token pair returned after login or refresh.
 */
export interface TokenPair {
    accessToken: string;
    refreshToken: string;
}

interface AccessTokenPayload {
    userId: string;
    email: string;
    role: UserRole;
    companyId: string;
    type: 'user';
}

/**
 * Authentication service — handles token lifecycle, refresh, revocation.
 */
export class AuthService {
    /**
     * In-memory access token revocation list. Single-container deployment is
     * sufficient; for multi-instance, swap to Redis SET with TTL.
     * Map<sha256(token), expiresAtMs>
     */
    private revokedAccessTokens = new Map<string, number>();
    private revocationCleanupInterval: NodeJS.Timeout | null = null;

    constructor() {
        // Periodic cleanup of expired revocations every 60s — bounds memory growth.
        // Entries naturally expire when the underlying JWT exp passes.
        this.revocationCleanupInterval = setInterval(() => {
            const now = Date.now();
            for (const [key, expiresAt] of this.revokedAccessTokens) {
                if (expiresAt < now) this.revokedAccessTokens.delete(key);
            }
        }, 60_000);
        // Avoid blocking process shutdown
        if (this.revocationCleanupInterval.unref) {
            this.revocationCleanupInterval.unref();
        }
    }

    /**
     * Mark a specific access token as revoked until it naturally expires.
     * Safe to call on already-expired tokens (no-op).
     */
    revokeAccessToken(token: string): void {
        try {
            const decoded = jwt.decode(token) as { exp?: number } | null;
            if (!decoded?.exp) return;
            const expiresAtMs = decoded.exp * 1000;
            if (expiresAtMs <= Date.now()) return; // already expired, no need
            const key = this.hashToken(token);
            this.revokedAccessTokens.set(key, expiresAtMs);
            // #13 — propagate the revocation to all instances via Redis (best-effort;
            // TTL = remaining token lifetime so the key self-expires).
            void redisSetRevokedToken(key, expiresAtMs - Date.now());
        } catch {
            // ignore malformed tokens — they will fail jwt.verify anyway
        }
    }

    /**
     * Check whether an access token has been explicitly revoked (e.g. via logout).
     * Now async: L1 is this instance's in-memory list (fast); L2 is Redis, which
     * catches logouts performed on OTHER instances (#13 multi-instance fix).
     */
    async isAccessTokenRevoked(token: string): Promise<boolean> {
        const key = this.hashToken(token);
        const expiresAt = this.revokedAccessTokens.get(key);
        if (expiresAt) {
            if (expiresAt < Date.now()) {
                this.revokedAccessTokens.delete(key);
            } else {
                return true;
            }
        }
        return redisIsRevokedToken(key);
    }

    /** @internal Exposed for testing only */
    _clearAccessTokenRevocationsForTesting(): void {
        this.revokedAccessTokens.clear();
    }

    /**
     * Generate an access + refresh token pair for a user.
     */
    async generateTokenPair(
        userId: string,
        email: string,
        role: UserRole,
        companyId: string,
        req?: { ip?: string; headers?: { 'user-agent'?: string } }
    ): Promise<TokenPair> {
        // Short-lived access token (15 minutes default)
        const accessToken = jwt.sign(
            { userId, email, role, companyId, type: 'user' } as AccessTokenPayload,
            config.jwtSecret,
            { expiresIn: config.jwtAccessExpiresIn as any }
        );

        // Long-lived refresh token (7 days default)
        const refreshTokenValue = crypto.randomBytes(64).toString('hex');
        const refreshExpiresMs = this.parseDuration(config.jwtRefreshExpiresIn);

        await prisma.refreshToken.create({
            data: {
                token: this.hashToken(refreshTokenValue),
                userId,
                companyId,
                expiresAt: new Date(Date.now() + refreshExpiresMs),
                userAgent: req?.headers?.['user-agent'] || null,
                ipAddress: req?.ip || null,
            },
        });

        return { accessToken, refreshToken: refreshTokenValue };
    }

    /**
     * Refresh token rotation — validates old refresh token, issues new pair.
     * The old token is revoked and replaced.
     */
    async refreshTokens(
        refreshTokenValue: string,
        req?: { ip?: string; headers?: { 'user-agent'?: string } }
    ): Promise<TokenPair | null> {
        const tokenHash = this.hashToken(refreshTokenValue);

        const storedToken = await prisma.refreshToken.findUnique({
            where: { token: tokenHash },
            include: {
                user: {
                    select: { id: true, email: true, role: true, companyId: true, isActive: true, deletedAt: true },
                },
            },
        });

        // Token not found or already revoked
        if (!storedToken || storedToken.revokedAt) {
            // If the token was already revoked, this could be a token replay attack.
            // Revoke the entire token family for this user.
            if (storedToken?.revokedAt) {
                await this.revokeAllUserTokens(storedToken.userId);
            }
            return null;
        }

        // Token expired
        if (storedToken.expiresAt < new Date()) {
            await prisma.refreshToken.update({
                where: { id: storedToken.id },
                data: { revokedAt: new Date() },
            });
            return null;
        }

        // User inactive or deleted
        if (!storedToken.user.isActive || storedToken.user.deletedAt) {
            await this.revokeAllUserTokens(storedToken.userId);
            return null;
        }

        // Revoke old token
        const newTokenPair = await this.generateTokenPair(
            storedToken.user.id,
            storedToken.user.email,
            storedToken.user.role,
            storedToken.user.companyId,
            req
        );

        // Mark old token as revoked and link to new
        await prisma.refreshToken.update({
            where: { id: storedToken.id },
            data: {
                revokedAt: new Date(),
                replacedBy: this.hashToken(newTokenPair.refreshToken),
            },
        });

        return newTokenPair;
    }

    /**
     * Revoke a single refresh token (logout from one device).
     */
    async revokeToken(refreshTokenValue: string): Promise<boolean> {
        const tokenHash = this.hashToken(refreshTokenValue);

        const result = await prisma.refreshToken.updateMany({
            where: { token: tokenHash, revokedAt: null },
            data: { revokedAt: new Date() },
        });

        return result.count > 0;
    }

    /**
     * Revoke all refresh tokens for a user (logout from all devices).
     */
    async revokeAllUserTokens(userId: string): Promise<void> {
        await prisma.refreshToken.updateMany({
            where: { userId, revokedAt: null },
            data: { revokedAt: new Date() },
        });
    }

    /**
     * Record a login attempt for brute-force protection.
     */
    async recordLoginAttempt(
        email: string,
        ipAddress: string,
        success: boolean,
        companyId?: string,
        userAgent?: string
    ): Promise<void> {
        await prisma.loginAttempt.create({
            data: { email, ipAddress, success, companyId, userAgent },
        });
    }

    /**
     * Check if an account is locked due to too many failed attempts.
     * Returns { locked: boolean, retryAfterMs?: number }
     */
    async checkAccountLock(email: string, _ipAddress: string): Promise<{ locked: boolean; retryAfterMs?: number }> {
        const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000);
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

        // Count recent failures for this email
        const recentFailures = await prisma.loginAttempt.count({
            where: {
                email,
                success: false,
                createdAt: { gte: fifteenMinAgo },
            },
        });

        // Progressive lockout:
        // 5+ failures in 15 min → 15 min lockout
        // 10+ failures in 1 hour → 1 hour lockout
        if (recentFailures >= 10) {
            const hourFailures = await prisma.loginAttempt.count({
                where: {
                    email,
                    success: false,
                    createdAt: { gte: oneHourAgo },
                },
            });

            if (hourFailures >= 10) {
                return { locked: true, retryAfterMs: 60 * 60 * 1000 };
            }
        }

        if (recentFailures >= 5) {
            return { locked: true, retryAfterMs: 15 * 60 * 1000 };
        }

        return { locked: false };
    }

    /**
     * Clean up expired refresh tokens (called by scheduled job).
     */
    async cleanupExpiredTokens(): Promise<number> {
        const result = await prisma.refreshToken.deleteMany({
            where: {
                OR: [
                    { expiresAt: { lt: new Date() } },
                    { revokedAt: { not: null } },
                ],
            },
        });
        return result.count;
    }

    /**
     * Clean up old login attempts (called by scheduled job).
     */
    async cleanupOldLoginAttempts(): Promise<number> {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const result = await prisma.loginAttempt.deleteMany({
            where: { createdAt: { lt: thirtyDaysAgo } },
        });
        return result.count;
    }

    // --- Private helpers ---

    private hashToken(token: string): string {
        return crypto.createHash('sha256').update(token).digest('hex');
    }

    private parseDuration(duration: string): number {
        const match = duration.match(/^(\d+)(s|m|h|d)$/);
        if (!match) return 7 * 24 * 60 * 60 * 1000; // default 7 days

        const value = parseInt(match[1], 10);
        switch (match[2]) {
            case 's': return value * 1000;
            case 'm': return value * 60 * 1000;
            case 'h': return value * 60 * 60 * 1000;
            case 'd': return value * 24 * 60 * 60 * 1000;
            default: return 7 * 24 * 60 * 60 * 1000;
        }
    }
}

// Singleton
export const authService = new AuthService();
