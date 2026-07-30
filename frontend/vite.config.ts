import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { serwist } from '@serwist/vite';
import path from 'path';
import fs from 'fs';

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

function vendorChunk(id: string): string | undefined {
    const normalizedId = id.replaceAll('\\', '/');
    if (!normalizedId.includes('/node_modules/')) return undefined;

    const belongsTo = (...packages: string[]) => packages.some(
        (packageName) => normalizedId.includes(`/node_modules/${packageName}/`)
    );

    if (belongsTo('react', 'react-dom', 'react-router', 'react-router-dom', 'scheduler')) {
        return 'react-vendor';
    }
    if (belongsTo('@tanstack/react-query', '@tanstack/react-table')) {
        return 'query-vendor';
    }
    if (belongsTo('framer-motion')) return 'motion-vendor';
    if (belongsTo('recharts')) return 'charts-vendor';
    if (belongsTo('@phosphor-icons/react')) return 'phosphor-vendor';
    if (belongsTo('i18next', 'react-i18next', 'i18next-browser-languagedetector')) {
        return 'i18n-vendor';
    }
    if (belongsTo('date-fns', 'axios', 'zustand')) return 'utils-vendor';
    if (belongsTo('decimal.js', 'dexie')) return 'data-vendor';
    if (belongsTo('react-hook-form')) return 'forms-vendor';
    if (belongsTo('react-joyride', '@floating-ui/core', '@floating-ui/dom', '@floating-ui/react-dom', '@floating-ui/utils', '@gilbarbara/hooks')) {
        return 'tour-vendor';
    }
    if (belongsTo('socket.io-client', '@socket.io/component-emitter', 'engine.io-client')) {
        return 'realtime-vendor';
    }

    return undefined;
}

export default defineConfig(({ mode }) => ({
    envDir: releaseEnvDir(),
    // SECURITY: drop console.* and debugger statements from production bundles.
    // Default esbuild minifier does NOT drop console.log → leaks user/tenant IDs,
    // API responses, JWT prefixes to anyone with DevTools open.
    esbuild: mode === 'production' ? { drop: ['console', 'debugger'] } : {},
    plugins: [
        react(),
        ...serwist({
            // Bump the worker URL when its cache contract changes. This also
            // escapes any stale CDN object left behind by the previous v1 URL.
            swSrc: 'src/pwa/workerEntry.ts',
            swDest: 'sw-network-only-v4.js',
            swUrl: '/sw-network-only-v4.js',
            globDirectory: 'dist',
            // Hashed assets are safe to precache. HTML deliberately stays out:
            // online refreshes must fetch the current entry-asset map.
            globPatterns: ['**/*.{js,css,svg,png,woff,woff2}'],
            injectionPoint: 'self.__SW_MANIFEST',
            rollupFormat: 'iife',
            disable: mode !== 'production',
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
                manualChunks: vendorChunk,
            },
        },
    }
}));
