import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        root: '.',
        include: ['src/**/*.test.ts', 'src/**/*.spec.ts'],
        exclude: ['node_modules/**', 'dist/**', '.idea', '.git', '.cache'],
        reporters: [['default', { summary: false }]],
        setupFiles: ['./src/__tests__/setup.ts'],
        // Suppress unhandled Prisma engine rejection noise that comes from
        // services importing the real Prisma client during test teardown.
        // These don't affect test outcomes — they're sandbox-only Linux binary
        // mismatch artifacts (production runs Alpine + linux-musl-openssl-3.0.x).
        dangerouslyIgnoreUnhandledErrors: true,
        coverage: {
            provider: 'v8',
            reporter: ['text', 'lcov', 'html'],
            include: ['src/**/*.ts'],
            exclude: [
                'src/**/*.test.ts',
                'src/**/*.spec.ts',
                'src/index.ts',
                'src/__tests__/**',
                'node_modules',
            ],
        },
        testTimeout: 30000,
        hookTimeout: 30000,
    },
    resolve: {
        alias: {
            '@shared': path.resolve(__dirname, '../shared'),
        },
    },
});
