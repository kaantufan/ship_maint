// Repository-level lint entrypoint. The backend and frontend keep their own
// TypeScript/React configs; this file makes root operational JavaScript linting
// deterministic without changing those package contracts.
const js = require('@eslint/js');

module.exports = [
    {
        ignores: [
            '**/node_modules/**',
            '**/dist/**',
            '**/coverage/**',
            '**/*.ts',
            '**/*.tsx',
            'backend/**',
            'frontend/**',
            'god-dashboard/**',
            'landing_page/**',
            'mobile/**',
            'promotional-site/**',
            'zapier-integration/**',
            'shared/**',
            'tests/**',
            'docs/**',
            'reports/**',
            '.agents/**',
            '.claude/**',
            '.codex/**',
            'stress-test/**',
            '.git/**',
        ],
    },
    {
        ...js.configs.recommended,
        files: ['scripts/**/*.{js,cjs,mjs}'],
    },
    {
        files: ['scripts/**/*.{js,cjs,mjs}'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'commonjs',
            globals: {
                Buffer: 'readonly',
                __dirname: 'readonly',
                __filename: 'readonly',
                clearTimeout: 'readonly',
                console: 'readonly',
                module: 'readonly',
                process: 'readonly',
                require: 'readonly',
                setTimeout: 'readonly',
                URL: 'readonly',
            },
        },
    },
    {
        files: ['scripts/**/*.mjs'],
        languageOptions: {
            sourceType: 'module',
            globals: {
                AbortController: 'readonly',
                fetch: 'readonly',
            },
        },
    },
    {
        files: ['scripts/landing/**/*.mjs'],
        languageOptions: {
            sourceType: 'module',
            globals: {
                fetch: 'readonly',
            },
        },
    },
    {
        files: ['scripts/mobile-security/**/*.mjs'],
        languageOptions: {
            sourceType: 'module',
        },
    },
    {
        files: ['scripts/landing/public-src/js/**/*.js'],
        languageOptions: {
            sourceType: 'module',
            globals: {
                document: 'readonly',
                Element: 'readonly',
            },
        },
    },
    {
        files: ['scripts/landing/v61-source/assets/js/**/*.js'],
        languageOptions: {
            sourceType: 'script',
            globals: {
                CSS: 'readonly',
                document: 'readonly',
                IntersectionObserver: 'readonly',
                window: 'readonly',
                requestAnimationFrame: 'readonly',
            },
        },
    },
];
