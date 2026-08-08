import crypto from 'crypto';
import logger from '../config/logger';

/**
 * Application-level secret encryption (AES-256-GCM) for secrets that must be stored
 * in a RECOVERABLE form — e.g. HMAC shared secrets, which cannot be one-way hashed
 * because both sides need the original value to compute/verify the signature.
 *
 * Encrypted value format:  enc:v1:<iv_b64>:<authTag_b64>:<ciphertext_b64>
 *
 * Key source: env SECRET_ENCRYPTION_KEY. Development/test environments may use
 * the historical ENCRYPTION_KEY alias. Production requires the dedicated role.
 * A 64-char hex string is used as raw 32 bytes; any other string is hashed to
 * 32 bytes with SHA-256.
 *
 * Development/test keep the historical plaintext write fallback for local
 * fixtures. Production fails closed for every new write when the key is absent.
 * Production reads fail closed on legacy plaintext. The bounded pre-activation
 * migration encrypts plaintext directly and does not use decryptSecret for it.
 */
const PREFIX = 'enc:v1:';
let warnedMissingKey = false;

function getKey(): Buffer | null {
    const raw = process.env.SECRET_ENCRYPTION_KEY
        || (process.env.NODE_ENV === 'production' ? undefined : process.env.ENCRYPTION_KEY);
    if (!raw) return null;
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
    return crypto.createHash('sha256').update(raw).digest();
}

export function isEncrypted(value: string | null | undefined): boolean {
    return typeof value === 'string' && value.startsWith(PREFIX);
}

export function encryptSecret(plain: string): string {
    const key = getKey();
    if (!key) {
        if (process.env.NODE_ENV === 'production') {
            throw new Error('SECRET_ENCRYPTION_KEY is required to encrypt production secrets');
        }
        if (!warnedMissingKey) {
            logger.warn('SECRET_ENCRYPTION_KEY not set — local webhook/integration secrets are stored in plaintext.');
            warnedMissingKey = true;
        }
        return plain;
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptSecret(stored: string): string {
    if (!isEncrypted(stored)) {
        if (process.env.NODE_ENV === 'production') {
            throw new Error('Refusing to use a plaintext production secret');
        }
        return stored;
    }
    const key = getKey();
    if (!key) {
        throw new Error('SECRET_ENCRYPTION_KEY is not set but an encrypted secret was found');
    }
    const parts = stored.split(':'); // ['enc','v1', iv, tag, ct]
    const iv = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const ct = Buffer.from(parts[4], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
