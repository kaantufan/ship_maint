// @ts-check
const tseslint = require('typescript-eslint');
const js = require('@eslint/js');

module.exports = [
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        ignores: [
            'node_modules/**',
            'dist/**',
            'build/**',
            'coverage/**',
            'prisma/migrations/**',
            '**/*.test.ts',
            '**/*.test.tsx',
        ],
    },
    {
        rules: {
            // V7.2: known `as any` patterns used for migration bridging — suppress
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
            // logger is a Winston wrapper — console calls go through it
            'no-console': 'off',
            // TypeScript handles undefined variable detection
            'no-undef': 'off',
            // Suppress require() warnings in CJS context
            '@typescript-eslint/no-require-imports': 'off',
            '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
            // ES2020 target: Error(msg,{cause}) constructor unavailable; original errors are logged at catch sites
            'preserve-caught-error': 'off',
        },
    },
];
