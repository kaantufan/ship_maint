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
                manualChunks: {
                    'react-vendor': ['react', 'react-dom', 'react-router'],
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
