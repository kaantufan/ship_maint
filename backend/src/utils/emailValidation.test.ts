import { describe, expect, it } from 'vitest';
import disposableDomains from '../data/disposableEmailDomains.json';
import {
    isDisposableEmail,
    validateEmailComplete,
    validateEmailSMTP,
    validateEmailSyntax,
} from './emailValidation';

describe('email validation helpers', () => {
    it.each([
        ['crew.member+watch@example.com', true],
        ['missing-domain', false],
        ['user@example', false],
        ['user @example.com', false],
    ])('validates syntax for %s', (email, expected) => {
        expect(validateEmailSyntax(email)).toBe(expected);
    });

    it('normalizes disposable domains and safely handles missing domains', () => {
        const disposable = disposableDomains.domains[0];
        expect(isDisposableEmail(`crew@${disposable.toUpperCase()}`)).toBe(true);
        expect(isDisposableEmail('not-an-email')).toBe(false);
        expect(isDisposableEmail('crew@example.com')).toBe(false);
    });

    it.each([
        ['missing-domain', false],
        ['crew@gmail.com', true],
        ['crew@company.example', true],
    ])('applies the documented SMTP-domain policy for %s', async (email, expected) => {
        await expect(validateEmailSMTP(email)).resolves.toBe(expected);
    });

    it('returns stable public result codes for invalid, disposable, and valid addresses', async () => {
        await expect(validateEmailComplete('invalid')).resolves.toEqual({
            valid: false,
            reason: 'Invalid email format',
            code: 'INVALID_FORMAT',
        });
        const disposable = disposableDomains.domains[0];
        await expect(validateEmailComplete(`crew@${disposable}`)).resolves.toEqual({
            valid: false,
            reason: 'Disposable email addresses are not allowed',
            code: 'DISPOSABLE',
        });
        await expect(validateEmailComplete('crew@example.com')).resolves.toEqual({
            valid: true,
            code: 'VALID',
        });
    });
});
