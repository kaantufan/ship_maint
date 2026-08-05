import { describe, expect, it } from 'vitest';
import {
    PASSWORD_MAX_UTF8_BYTES,
    PASSWORD_POLICY_MESSAGE,
    satisfiesPasswordPolicy,
} from './passwordPolicy';

describe('password policy', () => {
    it.each([
        undefined,
        null,
        '',
        'Short1A',
        'alllowercase1',
        'ALLUPPERCASE1',
        'NoDigitsHere',
        `Aa1${'x'.repeat(126)}`,
        `Aa1${'x'.repeat(70)}`,
        `Aa1${'ş'.repeat(35)}`,
        'ValidPassword1\u0000',
    ])('rejects a non-compliant password: %s', (password) => {
        expect(satisfiesPasswordPolicy(password)).toBe(false);
    });

    it.each(['StrongPassword1', 'A1secure-password', 'Neryth2026!'])(
        'accepts a compliant password: %s',
        (password) => {
            expect(satisfiesPasswordPolicy(password)).toBe(true);
        },
    );

    it('keeps one canonical user-facing requirement', () => {
        expect(PASSWORD_POLICY_MESSAGE).toContain('uppercase, lowercase, and a number');
        expect(PASSWORD_POLICY_MESSAGE).toContain('72 UTF-8 bytes');
        expect(PASSWORD_MAX_UTF8_BYTES).toBe(72);
    });
});
