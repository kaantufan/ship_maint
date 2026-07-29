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

const firstMatchingHandler = (href: string, mode: RequestMode = 'cors') => (
    nerythRuntimeCaching.find((_, index) => matches(index, href, mode))?.handler
);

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

        expect(matches(1, 'https://app.neryth.com/api/v1/work-orders')).toBe(true);
        expect(nerythRuntimeCaching[1].handler).toBeInstanceOf(NetworkOnly);
    });

    it('selects NetworkOnly before navigation or image caches for overlapping API requests', () => {
        expect(firstMatchingHandler(
            'https://app.neryth.com/api/v1/work-orders',
            'navigate',
        )).toBeInstanceOf(NetworkOnly);
        expect(firstMatchingHandler(
            'https://app.neryth.com/api/v1/photos/photo.png',
            'navigate',
        )).toBeInstanceOf(NetworkOnly);
    });

    it('uses a network-first shell only for navigation requests', () => {
        expect(matches(2, 'https://app.neryth.com/work-orders', 'navigate')).toBe(true);
        expect(matches(2, 'https://app.neryth.com/assets/app.js', 'cors')).toBe(false);
        expect(nerythRuntimeCaching[2].handler).toBeInstanceOf(NetworkFirst);
    });

    it('retains bounded public asset caching without matching API payloads', () => {
        expect(nerythRuntimeCaching[3].handler).toBeInstanceOf(StaleWhileRevalidate);
        expect(nerythRuntimeCaching[4].handler).toBeInstanceOf(CacheFirst);
        expect(nerythRuntimeCaching[5].handler).toBeInstanceOf(StaleWhileRevalidate);
        expect(matches(6, 'https://app.neryth.com/assets/equipment.png')).toBe(true);
        expect(matches(6, 'https://app.neryth.com/api/v1/photos/photo.png')).toBe(true);
        expect(nerythRuntimeCaching[6].handler).toBeInstanceOf(CacheFirst);
    });

    it('deletes only outdated precaches for the active app scope on activation', async () => {
        const appScope = 'https://app.neryth.com/';
        const oldWorkboxPrecache = `workbox-precache-v2-${appScope}`;
        const otherScopePrecache = 'workbox-precache-v2-https://other.neryth.com/';
        const retainedCaches = [
            'navigation-shell-v2',
            'public-image-cache-v2',
            'tenant-user-cache',
            otherScopePrecache,
        ];
        const deleteCache = vi.fn().mockResolvedValue(true);
        const activationPromises: Promise<unknown>[] = [];
        const activationListeners: Array<(
            event: { waitUntil(promise: Promise<unknown>): void },
        ) => void> = [];
        const addEventListener = vi.fn((
            eventName: string,
            listener: (event: { waitUntil(promise: Promise<unknown>): void }) => void,
        ) => {
            if (eventName === 'activate') {
                activationListeners.push(listener);
            }
        });
        Object.defineProperties(self, {
            addEventListener: { configurable: true, value: addEventListener },
            caches: {
                configurable: true,
                value: {
                    keys: vi.fn().mockResolvedValue([oldWorkboxPrecache, ...retainedCaches]),
                    delete: deleteCache,
                },
            },
            registration: { configurable: true, value: { scope: appScope } },
            skipWaiting: { configurable: true, value: vi.fn() },
            clients: { configurable: true, value: { claim: vi.fn() } },
        });

        createNerythServiceWorker([]);
        expect(deleteCache).not.toHaveBeenCalled();
        for (const listener of activationListeners) {
            listener({
                waitUntil: (promise) => activationPromises.push(promise),
            });
        }
        await Promise.all(activationPromises);

        expect(deleteCache).toHaveBeenCalledOnce();
        expect(deleteCache).toHaveBeenCalledWith(oldWorkboxPrecache);
        for (const retained of retainedCaches) {
            expect(deleteCache).not.toHaveBeenCalledWith(retained);
        }
    });
});
