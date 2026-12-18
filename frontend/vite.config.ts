import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';
import fs from 'fs';
import { isProtectedMediaRequest } from './src/utils/protectedMediaCache';

function releaseEnvDir(): string | undefined {
    const candidate = process.env.NERYTH_RELEASE_VITE_ENV_DIR;
    if (!candidate) return undefined;
    const resolved = path.resolve(candidate);
    const stat = fs.lstatSync(resolved);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
        throw new Error('Release Vite envDir must be a private real directory.');
    }
    if (fs.readdirSync(resolved).length !== 0) {
        throw new Error('Release Vite envDir must be empty.');
    }
    return resolved;
}

export default defineConfig(({ mode }) => ({
    envDir: releaseEnvDir(),
    // SECURITY: drop console.* and debugger statements from production bundles.
    // Default esbuild minifier does NOT drop console.log → leaks user/tenant IDs,
    // API responses, JWT prefixes to anyone with DevTools open.
    esbuild: mode === 'production' ? { drop: ['console', 'debugger'] } : {},
    plugins: [
        react(),
        VitePWA({
            // Bump the worker URL when its cache contract changes. This also
            // escapes any stale CDN object left behind by the previous v1 URL.
            filename: 'sw-network-only-v4.js',
            registerType: 'autoUpdate', // Auto silent update on new deploy (no user prompt)
            includeAssets: ['favicon.svg', 'icons/icon.svg'],
            workbox: {
                // Hashed assets are safe to precache. HTML deliberately stays
                // out: an online refresh must always ask the network for the
                // current entry-asset map instead of reviving an old shell.
                globPatterns: ['**/*.{js,css,svg,png,woff,woff2}'],
                // The 3D room engine (about 550 KB) is fetched only by users who open that view, so it stays out of the precache.
                globIgnores: ['**/assets/three*.js'],
                // Runtime caching strategies
                runtimeCaching: [
                    {
                        // Tenant/facility-scoped media must never survive logout
                        // in URL-keyed Cache Storage. Legacy /uploads paths are
                        // denied by the backend and NetworkOnly here as defense-in-depth.
                        urlPattern: isProtectedMediaRequest,
                        handler: 'NetworkOnly',
                    },
                    {
                        // Prefer the current SPA shell whenever the network is
                        // available; use the last visited shell only offline.
                        urlPattern: ({ request }) => request.mode === 'navigate',
                        handler: 'NetworkFirst',
                        options: {
                            cacheName: 'navigation-shell-v2',
                            cacheableResponse: {
                                statuses: [200],
                            },
                            expiration: {
                                maxEntries: 20,
                                maxAgeSeconds: 60 * 60 * 24,
                            },
                        },
                    },
                    {
                        // Authenticated API responses must never enter a shared
                        // URL-only service-worker cache. Tenant, user, and
                        // facility scope live in cookies/headers, not the URL.
                        // Safe read snapshots/drafts use principal-bound stores;
                        // they are not service-worker API cache entries.
                        urlPattern: /\/api\/.*/i,
                        handler: 'NetworkOnly',
                    },
                    {
                        // Google Fonts stylesheets: Stale-While-Revalidate
                        urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                        handler: 'StaleWhileRevalidate',
                        options: {
                            cacheName: 'google-fonts-stylesheets',
                            expiration: {
                                maxEntries: 4,
                                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                            },
                        },
                    },
                    {
                        // Google Fonts files: Cache-First (immutable)
                        urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'google-fonts-webfonts',
                            expiration: {
                                maxEntries: 10,
                                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                            },
                            cacheableResponse: {
                                statuses: [0, 200],
                            },
                        },
                    },
                    {
                        // External CDN scripts (QR printing etc): Stale-While-Revalidate
                        urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/.*/i,
                        handler: 'StaleWhileRevalidate',
                        options: {
                            cacheName: 'cdn-cache',
                            expiration: {
                                maxEntries: 10,
                                maxAgeSeconds: 60 * 60 * 24 * 30, // 30 days
                            },
                        },
                    },
                    {
                        // Images: Cache-First with expiration
                        urlPattern: /\.(?:png|jpg|jpeg|gif|webp|avif|ico|bmp)$/i,
                        handler: 'CacheFirst',
                        options: {
                            cacheName: 'public-image-cache-v2',
                            expiration: {
                                maxEntries: 100,
                                maxAgeSeconds: 60 * 60 * 24 * 7, // 7 days
                            },
                            cacheableResponse: {
                                statuses: [0, 200],
                            },
                        },
                    },
                ],
                // Skip waiting: yeni SW hemen aktif (autoUpdate mode)
                cleanupOutdatedCaches: true,
                skipWaiting: true,
                clientsClaim: true,
                // vite-plugin-pwa otherwise installs an index.html precache
                // fallback even when HTML is excluded from globPatterns.
                navigateFallback: null,
            },
            manifest: {
                name: 'Neryth — Maintenance Management Platform',
                short_name: 'Neryth',
                description: 'Multi-sector maintenance, inventory, compliance, and work-order management platform.',
                start_url: '/',
                display: 'standalone',
                orientation: 'any',
                background_color: '#0f172a',
                theme_color: '#3b82f6',
                categories: ['business', 'productivity', 'utilities'],
                lang: 'tr',
                dir: 'ltr',
                icons: [
                    { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
                    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
                    { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
                ],
                shortcuts: [
                    {
                        name: 'İş Emirleri',
                        short_name: 'İş Emirleri',
                        url: '/work-orders',
                        icons: [{ src: '/icons/icon.svg', sizes: 'any' }],
                    },
                    {
                        name: 'Bakım Kayıtları',
                        short_name: 'Bakım',
                        url: '/maintenance',
                        icons: [{ src: '/icons/icon.svg', sizes: 'any' }],
                    },
                    {
                        name: 'Envanter',
                        short_name: 'Envanter',
                        url: '/inventory',
                        icons: [{ src: '/icons/icon.svg', sizes: 'any' }],
                    },
                    {
                        name: 'Filo Durumu',
                        short_name: 'Filo',
                        url: '/fleet',
                        icons: [{ src: '/icons/icon.svg', sizes: 'any' }],
                    },
                ],
                screenshots: [
                    {
                        src: '/icons/icon.svg',
                        sizes: '512x512',
                        type: 'image/svg+xml',
                        form_factor: 'wide',
                        label: 'Neryth Dashboard',
                    },
                ],
            },
            devOptions: {
                enabled: false, // Disable SW in dev mode
            },
        }),
    ],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
            '@shared': path.resolve(__dirname, '../shared')
        }
    },
    server: {
        port: 5173,
        // Generated test artifacts can be rewritten hundreds of times during a
        // coverage/E2E run. Watching them causes full-page reload storms that
        // destroy in-progress forms and make manual user testing unreliable.
        watch: {
            ignored: [
                '**/coverage/**',
                '**/playwright-report/**',
                '**/test-results/**',
                '**/.playwright-cli/**',
            ],
        },
        proxy: {
            '/api': {
                target: 'http://localhost:3001',
                changeOrigin: true
            },
            '/ws': {
                target: 'http://localhost:3001',
                changeOrigin: true,
                ws: true
            }
        }
    },
    base: '/',
    build: {
        outDir: 'dist',
        chunkSizeWarningLimit: 600,
        rollupOptions: {
            output: {
                manualChunks: {
                    'react-vendor': ['react', 'react-dom', 'react-router-dom'],
                    'query-vendor': ['@tanstack/react-query'],
                    'motion-vendor': ['framer-motion'],
                    'charts-vendor': ['recharts'],
                    'phosphor-vendor': ['@phosphor-icons/react'],
                    'i18n-vendor': ['i18next', 'react-i18next'],
                    'utils-vendor': ['date-fns', 'axios', 'zustand'],
                },
            },
        },
    }
}));
