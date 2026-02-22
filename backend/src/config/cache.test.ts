import { describe, it, expect, vi, beforeEach } from 'vitest';
import cache, { cacheKey } from '../config/cache';

beforeEach(() => {
    cache.clear();
});

describe('MemoryCache', () => {
    it('stores and retrieves values', () => {
        cache.set('key1', { data: 'hello' }, 60);
        expect(cache.get('key1')).toEqual({ data: 'hello' });
    });

    it('returns undefined for missing keys', () => {
        expect(cache.get('nonexistent')).toBeUndefined();
    });

    it('expires entries after TTL', () => {
        vi.useFakeTimers();
        cache.set('expiring', 'value', 5); // 5 seconds TTL
        expect(cache.get('expiring')).toBe('value');

        vi.advanceTimersByTime(6000); // Advance 6 seconds
        expect(cache.get('expiring')).toBeUndefined();
        vi.useRealTimers();
    });

    it('invalidates by exact key', () => {
        cache.set('key1', 'a', 60);
        cache.set('key2', 'b', 60);
        cache.invalidate('key1');
        expect(cache.get('key1')).toBeUndefined();
        expect(cache.get('key2')).toBe('b');
    });

    it('invalidates by prefix', () => {
        cache.set('tenant:abc:dashboard:stats', 'data1', 60);
        cache.set('tenant:abc:inventory:list', 'data2', 60);
        cache.set('tenant:xyz:dashboard:stats', 'data3', 60);
        cache.invalidateTenant('abc');
        expect(cache.get('tenant:abc:dashboard:stats')).toBeUndefined();
        expect(cache.get('tenant:abc:inventory:list')).toBeUndefined();
        expect(cache.get('tenant:xyz:dashboard:stats')).toBe('data3');
    });

    it('reports stats correctly', () => {
        cache.set('a', 1, 60);
        cache.set('b', 2, 60);
        const stats = cache.stats();
        expect(stats.size).toBe(2);
        expect(stats.keys).toContain('a');
        expect(stats.keys).toContain('b');
    });
});

describe('cacheKey', () => {
    it('generates tenant-scoped keys', () => {
        expect(cacheKey('company-123', 'dashboard', 'stats')).toBe('tenant:company-123:dashboard:stats');
    });
});
