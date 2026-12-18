// @ts-check
const tseslint = require('typescript-eslint');
const js = require('@eslint/js');
const reactPlugin = require('eslint-plugin-react');
const reactHooksPlugin = require('eslint-plugin-react-hooks');

module.exports = [
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        ignores: [
            'node_modules/**',
            'dist/**',
            'build/**',
            'coverage/**',
            // vendored, minified third-party bundle (see its THIRD_PARTY.md)
            'src/features/room3d/vendor/**',
            '**/*.test.ts',
            '**/*.test.tsx',
        ],
    },
    {
        plugins: {
            react: reactPlugin,
            'react-hooks': reactHooksPlugin,
        },
        rules: {
            // V7.2: known `as any` patterns used for migration bridging — suppress
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
            // React hooks
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'warn',
            // TypeScript handles undefined variable detection
            'no-undef': 'off',
            // Suppress require() warnings in CJS context
            '@typescript-eslint/no-require-imports': 'off',
        },
        settings: {
            react: {
                version: 'detect',
            },
        },
    },
];
