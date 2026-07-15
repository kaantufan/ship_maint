import { describe, expect, it } from 'vitest';
import { PASSWORD_POLICY_MESSAGE, satisfiesPasswordPolicy } from './passwordPolicy';

describe('password policy', () => {
    it.each([
        undefined,
        null,
        '',
        'Short1A',
        'alllowercase1',
        'ALLUPPERCASE1',
        'NoDigitsHere',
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
    });
});
