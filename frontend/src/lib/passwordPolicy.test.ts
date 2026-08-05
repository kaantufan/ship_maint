import { describe, expect, it } from 'vitest';
import {
    PASSWORD_MAX_UTF8_BYTES,
    PASSWORD_MIN_LENGTH,
    satisfiesPasswordPolicy,
} from './passwordPolicy';

describe('tenant member password policy', () => {
    it('accepts compliant values through the bcrypt byte boundary', () => {
        expect(satisfiesPasswordPolicy('Aa123456')).toBe(true);
        expect(satisfiesPasswordPolicy(`Aa1${'x'.repeat(69)}`)).toBe(true);
    });

    it('rejects length, uppercase, lowercase, and digit violations', () => {
        expect(PASSWORD_MIN_LENGTH).toBe(8);
        expect(PASSWORD_MAX_UTF8_BYTES).toBe(72);
        expect(satisfiesPasswordPolicy('Aa12345')).toBe(false);
        expect(satisfiesPasswordPolicy(`Aa1${'x'.repeat(70)}`)).toBe(false);
        expect(satisfiesPasswordPolicy(`Aa1${'ş'.repeat(35)}`)).toBe(false);
        expect(satisfiesPasswordPolicy('ValidPassword1\u0000')).toBe(false);
        expect(satisfiesPasswordPolicy('lowercase1')).toBe(false);
        expect(satisfiesPasswordPolicy('UPPERCASE1')).toBe(false);
        expect(satisfiesPasswordPolicy('NoDigitsHere')).toBe(false);
    });
});
