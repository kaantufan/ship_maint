import { describe, expect, it } from 'vitest';
import {
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    satisfiesPasswordPolicy,
} from './passwordPolicy';

describe('tenant member password policy', () => {
    it('accepts exactly 8 and 128 compliant characters', () => {
        expect(satisfiesPasswordPolicy('Aa123456')).toBe(true);
        expect(satisfiesPasswordPolicy(`Aa1${'x'.repeat(125)}`)).toBe(true);
    });

    it('rejects length, uppercase, lowercase, and digit violations', () => {
        expect(PASSWORD_MIN_LENGTH).toBe(8);
        expect(PASSWORD_MAX_LENGTH).toBe(128);
        expect(satisfiesPasswordPolicy('Aa12345')).toBe(false);
        expect(satisfiesPasswordPolicy(`Aa1${'x'.repeat(126)}`)).toBe(false);
        expect(satisfiesPasswordPolicy('lowercase1')).toBe(false);
        expect(satisfiesPasswordPolicy('UPPERCASE1')).toBe(false);
        expect(satisfiesPasswordPolicy('NoDigitsHere')).toBe(false);
    });
});
