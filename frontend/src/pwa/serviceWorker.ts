import {
    CacheFirst,
    CacheableResponsePlugin,
    ExpirationPlugin,
    NetworkFirst,
    NetworkOnly,
    type PrecacheEntry,
    type RuntimeCaching,
    Serwist,
    StaleWhileRevalidate,
} from 'serwist';

import { isProtectedMediaRequest } from '../utils/protectedMediaCache';

const boundedCachePlugins = (
    maxEntries: number,
    maxAgeSeconds: number,
    statuses?: number[],
) => [
    ...(statuses ? [new CacheableResponsePlugin({ statuses })] : []),
    new ExpirationPlugin({ maxEntries, maxAgeSeconds }),
];

export const nerythRuntimeCaching: RuntimeCaching[] = [
    {
        // Tenant/facility-scoped media must never survive logout in a
        // URL-keyed browser cache.
        matcher: isProtectedMediaRequest,
        handler: new NetworkOnly(),
    },
    {
        // Authentication and facility scope live in cookies and headers, not
        // the URL, so API responses may never enter shared Cache Storage.
        matcher: /\/api\/.*/i,
        handler: new NetworkOnly(),
    },
    {
        // Prefer the current SPA shell while online and use the last visited
        // shell only when the navigation network request fails. This rule must
        // remain after the API rule because navigation requests can target API
        // URLs in browsers and tests.
        matcher: ({ request }) => request.mode === 'navigate',
        handler: new NetworkFirst({
            cacheName: 'navigation-shell-v2',
            plugins: boundedCachePlugins(20, 60 * 60 * 24, [200]),
        }),
    },
    {
        matcher: /^https:\/\/fonts\.googleapis\.com\/.*/i,
        handler: new StaleWhileRevalidate({
            cacheName: 'google-fonts-stylesheets',
            plugins: boundedCachePlugins(4, 60 * 60 * 24 * 365),
        }),
    },
    {
        matcher: /^https:\/\/fonts\.gstatic\.com\/.*/i,
        handler: new CacheFirst({
            cacheName: 'google-fonts-webfonts',
            plugins: boundedCachePlugins(10, 60 * 60 * 24 * 365, [0, 200]),
        }),
    },
    {
        matcher: /^https:\/\/cdn\.jsdelivr\.net\/.*/i,
        handler: new StaleWhileRevalidate({
            cacheName: 'cdn-cache',
            plugins: boundedCachePlugins(10, 60 * 60 * 24 * 30),
        }),
    },
    {
        matcher: /\.(?:png|jpg|jpeg|gif|webp|avif|ico|bmp)$/i,
        handler: new CacheFirst({
            cacheName: 'public-image-cache-v2',
            plugins: boundedCachePlugins(100, 60 * 60 * 24 * 7, [0, 200]),
        }),
    },
];

export const createNerythServiceWorker = (
    precacheEntries: (PrecacheEntry | string)[] | undefined,
) => new Serwist({
    precacheEntries,
    runtimeCaching: nerythRuntimeCaching,
    precacheOptions: {
        cleanupOutdatedCaches: true,
    },
    skipWaiting: true,
    clientsClaim: true,
});
