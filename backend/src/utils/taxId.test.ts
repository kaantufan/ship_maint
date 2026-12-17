import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeTaxId, taxIdDigest } from './taxId';

describe('normalizeTaxId', () => {
    it('drops separators and uppercases', () => {
        expect(normalizeTaxId(' 123.456-789/0 ')).toBe('1234567890');
        expect(normalizeTaxId('de 123 456 789')).toBe('DE123456789');
    });

    it('strips a leading TR before a 10- or 11-digit number', () => {
        expect(normalizeTaxId('TR1234567890')).toBe(normalizeTaxId('1234567890'));
        expect(normalizeTaxId('tr 123 456 789 01')).toBe('12345678901');
        expect(normalizeTaxId('TR-1234567890')).toBe('1234567890');
    });

    it('keeps TR when the rest is not exactly 10 or 11 digits', () => {
        expect(normalizeTaxId('TR123456789')).toBe('TR123456789');
        expect(normalizeTaxId('TR123456789012')).toBe('TR123456789012');
        expect(normalizeTaxId('TRABC12345')).toBe('TRABC12345');
    });

    it('rejects values that are not 5-20 letters or digits', () => {
        for (const value of ['', '1234', 'A'.repeat(21), '12345_678', 42, null]) {
            expect(normalizeTaxId(value)).toBeNull();
        }
    });
});

describe('taxIdDigest', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('is keyed: stable for one key, different from a plain hash and under another key', () => {
        vi.stubEnv('SECRET_ENCRYPTION_KEY', 'a'.repeat(64));
        const digest = taxIdDigest('1234567890');
        expect(digest).toMatch(/^[a-f0-9]{64}$/);
        expect(taxIdDigest('1234567890')).toBe(digest);
        expect(digest).not.toBe(crypto.createHash('sha256').update('1234567890').digest('hex'));
        expect(taxIdDigest('1234567891')).not.toBe(digest);
        vi.stubEnv('SECRET_ENCRYPTION_KEY', 'b'.repeat(64));
        expect(taxIdDigest('1234567890')).not.toBe(digest);
    });

    it('fails closed in production without the encryption key', () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('SECRET_ENCRYPTION_KEY', '');
        vi.stubEnv('ENCRYPTION_KEY', '');
        expect(() => taxIdDigest('1234567890')).toThrow('SECRET_ENCRYPTION_KEY');
    });
});
