import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const frontendRoot = path.resolve(__dirname, '../..');

function source(relativePath: string): string {
    return fs.readFileSync(path.join(frontendRoot, relativePath), 'utf8');
}

const logicalClassContracts: ReadonlyArray<{
    file: string;
    required: readonly string[];
    forbidden: readonly RegExp[];
}> = [
    {
        file: 'src/components/LanguageSelector.tsx',
        required: ['end-0', 'start-0', 'text-start', 'aria-expanded'],
        forbidden: [/\bright-0\b/, /\bleft-0\b/, /\btext-left\b/],
    },
    {
        file: 'src/pages/Login.tsx',
        required: ['border-e', 'start-6', 'pe-10', 'end-3', 'me-2'],
        forbidden: [/\bborder-r\b/, /\bleft-6\b/, /\bpr-10\b/, /\bright-3\b/, /\bmr-2\b/],
    },
    {
        file: 'src/pages/WorkspaceSelect.tsx',
        required: ['text-start'],
        forbidden: [/\btext-left\b/],
    },
    {
        file: 'src/pages/Register.tsx',
        required: ['end-6'],
        forbidden: [/\bright-6\b/],
    },
    {
        file: 'src/pages/EmailVerification.tsx',
        required: ['text-start'],
        forbidden: [/\btext-left\b/],
    },
    {
        file: 'src/pages/ResetPassword.tsx',
        required: ['pe-10', 'end-3', 'me-2'],
        forbidden: [/\bpr-10\b/, /\bright-3\b/, /\bmr-2\b/],
    },
    {
        file: 'src/pages/WorkOrders.tsx',
        required: ['border-s-[3px]', 'text-end'],
        forbidden: [/\bborder-l-\[3px\]\b/, /\btext-right\b/],
    },
    {
        file: 'src/pages/WorkOrderDetail.tsx',
        required: ['ms-2', 'ms-auto'],
        forbidden: [/\bml-2\b/, /\bml-auto\b/],
    },
    {
        file: 'src/pages/Checklists.tsx',
        required: ['pe-16'],
        forbidden: [/\bpr-16\b/],
    },
    {
        file: 'src/pages/Personnel.tsx',
        required: ['text-start', 'me-2'],
        forbidden: [/\btext-left\b/, /\bmr-2\b/],
    },
    {
        file: 'src/pages/AccessManagement.tsx',
        required: ['text-start', 'me-1', 'me-2'],
        forbidden: [/\btext-left\b/, /\bmr-1\b/, /\bmr-2\b/],
    },
    {
        file: 'src/pages/Settings.tsx',
        required: ['text-start', 'text-end', 'me-1', 'me-2'],
        forbidden: [/\btext-left\b/, /\btext-right\b/, /\bmr-1\b/, /\bmr-2\b/],
    },
    {
        file: 'src/components/OfflineBanner.tsx',
        required: ['start-4', 'end-4', 'border-s-4'],
        forbidden: [/\bleft-4\b/, /\bright-4\b/, /\bborder-l-4\b/],
    },
    {
        file: 'src/components/chat/ChatLauncher.tsx',
        required: ['end-4', '-end-0.5'],
        forbidden: [/\bright-4\b/, /\b-right-0\.5\b/],
    },
    {
        file: 'src/components/chat/ChatPanel.tsx',
        required: ['end-4', 'ms-2'],
        forbidden: [/\bright-4\b/, /\bml-2\b/],
    },
];

describe('Arabic RTL core-flow contract', () => {
    it('keeps Arabic selectable and binds document language and direction centrally', () => {
        const i18nSource = source('src/i18n/index.ts');
        expect(i18nSource).toContain("'ar'");
        expect(i18nSource).toContain("setAttribute('dir', dir)");
        expect(i18nSource).toContain("setAttribute('lang', lng)");
    });

    it.each(logicalClassContracts)(
        '$file uses direction-logical layout primitives',
        ({ file, required, forbidden }) => {
            const fileSource = source(file);
            for (const marker of required) {
                expect(fileSource, `${file} missing ${marker}`).toContain(marker);
            }
            for (const pattern of forbidden) {
                expect(fileSource, `${file} still contains ${pattern}`).not.toMatch(pattern);
            }
        },
    );

    it('mirrors directional pagination icons without changing DOM focus order', () => {
        const tableSource = source('src/components/DataTable.tsx');
        expect(tableSource).toContain('text-start');
        expect(tableSource).toContain('rtl:rotate-180');
        expect(tableSource).not.toMatch(/\btext-left\b/);
        expect(tableSource).toContain('aria-label={t(\'common.previous\')}');
        expect(tableSource).toContain('aria-label={t(\'common.next\')}');
    });

    it('keeps modal focus trapping and focus restoration direction-independent', () => {
        const modalSource = source('src/components/Modal.tsx');
        expect(modalSource).toContain("if (e.key === 'Tab'");
        expect(modalSource).toContain('trigger?.isConnected');
        expect(modalSource).toContain('trigger.focus()');
        expect(modalSource).toContain('aria-modal="true"');
    });
});
