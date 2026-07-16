import logger from './logger';

export function validateProductionRateLimitRedisContract(
    nodeEnv = process.env.NODE_ENV,
    declaredPolicy = process.env.REDIS_RATE_LIMIT_MAXMEMORY_POLICY
): void {
    if (nodeEnv !== 'production') return;
    if (declaredPolicy?.trim().toLowerCase() !== 'noeviction') {
        throw new Error(
            'Production shared rate limits require REDIS_RATE_LIMIT_MAXMEMORY_POLICY=noeviction ' +
            'for the dedicated Redis deployment.'
        );
    }
}

interface CacheEntry<T> {
    data: T;
    expiresAt: number;
}

/**
 * Simple in-memory cache for hot API paths (dashboard stats, etc.)
 * NOT suitable for multi-instance deployments — use Redis in that case.
 * TTL-based eviction, tenant-scoped keys.
 */
class MemoryCache {
    private store = new Map<string, CacheEntry<any>>();
    private cleanupInterval: NodeJS.Timeout | null = null;

    constructor() {
        // Periodic cleanup of expired entries every 60s
        this.cleanupInterval = setInterval(() => this.cleanup(), 60_000);
    }

    /**
     * Get a cached value. Returns undefined if key doesn't exist or is expired.
     */
    get<T>(key: string): T | undefined {
        const entry = this.store.get(key);
        if (!entry) return undefined;
        if (Date.now() > entry.expiresAt) {
            this.store.delete(key);
            return undefined;
        }
        return entry.data as T;
    }

    /**
     * Set a value with TTL in seconds.
     */
    set<T>(key: string, data: T, ttlSeconds: number): void {
        this.store.set(key, {
            data,
            expiresAt: Date.now() + ttlSeconds * 1000,
        });
    }

    /**
     * Invalidate a specific key or all keys matching a prefix.
     */
    invalidate(keyOrPrefix: string): void {
        if (this.store.has(keyOrPrefix)) {
            this.store.delete(keyOrPrefix);
            return;
        }
        // Prefix match
        for (const key of this.store.keys()) {
            if (key.startsWith(keyOrPrefix)) {
                this.store.delete(key);
            }
        }
    }

    /**
     * Invalidate all entries for a tenant.
     */
    invalidateTenant(companyId: string): void {
        this.invalidate(`tenant:${companyId}:`);
    }

    /**
     * Clear entire cache.
     */
    clear(): void {
        this.store.clear();
    }

    /**
     * Get cache stats for monitoring.
     */
    stats(): { size: number; keys: string[] } {
        return { size: this.store.size, keys: [...this.store.keys()] };
    }

    private cleanup(): void {
        const now = Date.now();
        let evicted = 0;
        for (const [key, entry] of this.store) {
            if (now > entry.expiresAt) {
                this.store.delete(key);
                evicted++;
            }
        }
        if (evicted > 0) {
            logger.debug('Cache cleanup', { evicted, remaining: this.store.size });
        }
    }

    destroy(): void {
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
        }
        this.store.clear();
    }
}

/**
 * Build a tenant-scoped cache key.
 */
export function cacheKey(companyId: string, ...parts: string[]): string {
    return `tenant:${companyId}:${parts.join(':')}`;
}

// Singleton cache instance
export const cache = new MemoryCache();

export default cache;
