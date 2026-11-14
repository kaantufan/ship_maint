import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { encryptSecret, decryptSecret, isEncrypted } from './encryption';

describe('encryption util (M6 — at-rest secret encryption)', () => {
    const KEY = 'a'.repeat(64); // valid 32-byte hex key
    let prevKey: string | undefined;
    let prevAlt: string | undefined;

    beforeEach(() => {
        prevKey = process.env.SECRET_ENCRYPTION_KEY;
        prevAlt = process.env.ENCRYPTION_KEY;
    });
    afterEach(() => {
        if (prevKey === undefined) delete process.env.SECRET_ENCRYPTION_KEY; else process.env.SECRET_ENCRYPTION_KEY = prevKey;
        if (prevAlt === undefined) delete process.env.ENCRYPTION_KEY; else process.env.ENCRYPTION_KEY = prevAlt;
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

    describe('auth tag and IV pinning (APP-06)', () => {
        function parts(enc: string) {
            const [prefix1, prefix2, iv, tag, ct] = enc.split(':');
            return { head: `${prefix1}:${prefix2}`, iv, tag, ct };
        }
        const rebuild = (p: { head: string; iv: string; tag: string; ct: string }) => `${p.head}:${p.iv}:${p.tag}:${p.ct}`;

        it('rejects a truncated authentication tag even when it is a prefix of the real tag', () => {
            process.env.SECRET_ENCRYPTION_KEY = KEY;
            const p = parts(encryptSecret('hmac-secret'));
            const truncated = Buffer.from(p.tag, 'base64').subarray(0, 4).toString('base64');
            expect(() => decryptSecret(rebuild({ ...p, tag: truncated }))).toThrow(/invalid/i);
        });

        it('rejects an oversized authentication tag and a non-12-byte IV', () => {
            process.env.SECRET_ENCRYPTION_KEY = KEY;
            const p = parts(encryptSecret('hmac-secret'));
            const longTag = Buffer.concat([Buffer.from(p.tag, 'base64'), Buffer.alloc(4)]).toString('base64');
            expect(() => decryptSecret(rebuild({ ...p, tag: longTag }))).toThrow(/invalid/i);
            const shortIv = Buffer.from(p.iv, 'base64').subarray(0, 8).toString('base64');
            expect(() => decryptSecret(rebuild({ ...p, iv: shortIv }))).toThrow(/invalid/i);
            expect(() => decryptSecret('enc:v1:only-two-parts')).toThrow(/invalid/i);
        });

        it('still decrypts a ciphertext written by the unchanged encrypt format', () => {
            process.env.SECRET_ENCRYPTION_KEY = KEY;
            const iv = Buffer.from('0123456789ab');
            const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), iv);
            const ct = Buffer.concat([cipher.update('legacy-written', 'utf8'), cipher.final()]);
            const stored = `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
            expect(decryptSecret(stored)).toBe('legacy-written');
        });
    });
});
