import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { encryptSecret, decryptSecret, isEncrypted } from './encryption';

describe('encryption util (M6 — at-rest secret encryption)', () => {
    const KEY = 'a'.repeat(64); // valid 32-byte hex key
    let prevKey: string | undefined;
    let prevAlt: string | undefined;
    let prevNodeEnv: string | undefined;

    beforeEach(() => {
        prevKey = process.env.SECRET_ENCRYPTION_KEY;
        prevAlt = process.env.ENCRYPTION_KEY;
        prevNodeEnv = process.env.NODE_ENV;
    });
    afterEach(() => {
        if (prevKey === undefined) delete process.env.SECRET_ENCRYPTION_KEY; else process.env.SECRET_ENCRYPTION_KEY = prevKey;
        if (prevAlt === undefined) delete process.env.ENCRYPTION_KEY; else process.env.ENCRYPTION_KEY = prevAlt;
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    });

    it('roundtrips encrypt → decrypt when a key is configured', () => {
        process.env.SECRET_ENCRYPTION_KEY = KEY;
        const plain = 'super-secret-hmac-key-123';
        const enc = encryptSecret(plain);
        expect(isEncrypted(enc)).toBe(true);
        expect(enc).not.toContain(plain);
        expect(decryptSecret(enc)).toBe(plain);
    });

    it('decrypts legacy plaintext transparently (backward compatibility)', () => {
        process.env.SECRET_ENCRYPTION_KEY = KEY;
        const legacy = 'old-plaintext-secret';
        expect(isEncrypted(legacy)).toBe(false);
        expect(decryptSecret(legacy)).toBe(legacy);
    });

    it('stores plaintext (graceful) when no key is configured', () => {
        process.env.NODE_ENV = 'test';
        delete process.env.SECRET_ENCRYPTION_KEY;
        delete process.env.ENCRYPTION_KEY;
        const plain = 'no-key-secret';
        expect(encryptSecret(plain)).toBe(plain);
        expect(decryptSecret(plain)).toBe(plain);
    });

    it('uses a random IV so the same input yields different ciphertexts', () => {
        process.env.SECRET_ENCRYPTION_KEY = KEY;
        expect(encryptSecret('x')).not.toBe(encryptSecret('x'));
    });

    it('accepts a passphrase key (hashed to 32 bytes)', () => {
        process.env.SECRET_ENCRYPTION_KEY = 'a-human-passphrase-not-hex';
        const plain = 'value';
        expect(decryptSecret(encryptSecret(plain))).toBe(plain);
    });

    it('fails closed instead of storing plaintext when production key is missing', () => {
        process.env.NODE_ENV = 'production';
        delete process.env.SECRET_ENCRYPTION_KEY;
        process.env.ENCRYPTION_KEY = 'ambiguous-legacy-alias';

        expect(() => encryptSecret('must-not-leak')).toThrow('SECRET_ENCRYPTION_KEY');
    });

    it('fails closed when a legacy plaintext secret reaches production runtime', () => {
        process.env.NODE_ENV = 'production';
        process.env.SECRET_ENCRYPTION_KEY = KEY;

        expect(() => decryptSecret('legacy-plaintext-secret')).toThrow('plaintext production secret');
    });
});
