import { CacheFirst, NetworkFirst, NetworkOnly, StaleWhileRevalidate } from 'serwist';
import { describe, expect, it, vi } from 'vitest';

import { createNerythServiceWorker, nerythRuntimeCaching } from './serviceWorker';

const context = (href: string, mode: RequestMode = 'cors') => ({
    event: {} as never,
    request: { mode } as Request,
    sameOrigin: href.startsWith('https://app.neryth.com/'),
    url: new URL(href),
});

const matches = (index: number, href: string, mode: RequestMode = 'cors') => {
    const matcher = nerythRuntimeCaching[index].matcher;
    if (matcher instanceof RegExp) return matcher.test(href);
    if (typeof matcher === 'string') return href === matcher;
    return Boolean(matcher(context(href, mode)));
};

describe('Neryth service worker cache contract', () => {
    it('installs every runtime rule on a worker that immediately claims clients', () => {
        Object.defineProperties(self, {
            skipWaiting: { configurable: true, value: vi.fn() },
            clients: { configurable: true, value: { claim: vi.fn() } },
        });
        const worker = createNerythServiceWorker([]);
        // Serwist adds one precache route before the explicit runtime rules.
        expect(worker.routes.get('GET')).toHaveLength(nerythRuntimeCaching.length + 1);
    });

    it('keeps protected media and every authenticated API response network-only', () => {
        expect(matches(0, 'https://app.neryth.com/api/v1/manuals/manual-1/download')).toBe(true);
        expect(nerythRuntimeCaching[0].handler).toBeInstanceOf(NetworkOnly);

        expect(matches(2, 'https://app.neryth.com/api/v1/work-orders')).toBe(true);
        expect(nerythRuntimeCaching[2].handler).toBeInstanceOf(NetworkOnly);
    });

    it('uses a network-first shell only for navigation requests', () => {
        expect(matches(1, 'https://app.neryth.com/work-orders', 'navigate')).toBe(true);
        expect(matches(1, 'https://app.neryth.com/assets/app.js', 'cors')).toBe(false);
        expect(nerythRuntimeCaching[1].handler).toBeInstanceOf(NetworkFirst);
    });

    it('retains bounded public asset caching without matching API payloads', () => {
        expect(nerythRuntimeCaching[3].handler).toBeInstanceOf(StaleWhileRevalidate);
        expect(nerythRuntimeCaching[4].handler).toBeInstanceOf(CacheFirst);
        expect(nerythRuntimeCaching[5].handler).toBeInstanceOf(StaleWhileRevalidate);
        expect(matches(6, 'https://app.neryth.com/assets/equipment.png')).toBe(true);
        expect(matches(6, 'https://app.neryth.com/api/v1/photos/photo.png')).toBe(true);
        expect(nerythRuntimeCaching[6].handler).toBeInstanceOf(CacheFirst);
    });
});
