import crypto from 'crypto';
import logger from '../config/logger';

/**
 * Application-level secret encryption (AES-256-GCM) for secrets that must be stored
 * in a RECOVERABLE form — e.g. HMAC shared secrets, which cannot be one-way hashed
 * because both sides need the original value to compute/verify the signature.
 *
 * Encrypted value format:  enc:v1:<iv_b64>:<authTag_b64>:<ciphertext_b64>
 *
 * Key source: env SECRET_ENCRYPTION_KEY (or ENCRYPTION_KEY). A 64-char hex string is
 * used as raw 32 bytes; any other string is hashed to 32 bytes with SHA-256.
 *
 * Backward-compatibility (M6 rollout): development and test environments may still
 * read legacy plaintext values. Production fails closed when the key is missing or a
 * plaintext value is encountered; legacy rows must be rotated before deployment.
 */
const PREFIX = 'enc:v1:';
const GCM_IV_LENGTH_BYTES = 12;
const GCM_TAG_LENGTH_BYTES = 16;
let warnedMissingKey = false;

function getKey(): Buffer | null {
    const raw = process.env.SECRET_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY;
    if (!raw) return null;
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
    return crypto.createHash('sha256').update(raw).digest();
}

export function isEncrypted(value: string | null | undefined): boolean {
    return typeof value === 'string' && value.startsWith(PREFIX);
}

function isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
}

function decodeCanonicalBase64(value: string, expectedLength?: number): Buffer {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) {
        throw new Error('Encrypted secret has an invalid format');
    }
    const decoded = Buffer.from(value, 'base64');
    if (decoded.toString('base64') !== value || (expectedLength !== undefined && decoded.length !== expectedLength)) {
        throw new Error('Encrypted secret has an invalid format');
    }
    return decoded;
}

export function encryptSecret(plain: string): string {
    const key = getKey();
    if (!key) {
        if (isProduction()) {
            throw new Error('SECRET_ENCRYPTION_KEY is required in production');
        }
        if (!warnedMissingKey) {
            logger.warn('SECRET_ENCRYPTION_KEY not set — development/test secrets are stored in plaintext.');
            warnedMissingKey = true;
        }
        return plain;
    }
    const iv = crypto.randomBytes(GCM_IV_LENGTH_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
        authTagLength: GCM_TAG_LENGTH_BYTES,
    });
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptSecret(stored: string): string {
    if (!isEncrypted(stored)) {
        if (isProduction()) {
            throw new Error('Legacy plaintext secrets are refused in production');
        }
        return stored;
    }
    const key = getKey();
    if (!key) {
        throw new Error('SECRET_ENCRYPTION_KEY is not set but an encrypted secret was found');
    }
    const parts = stored.split(':'); // ['enc','v1', iv, tag, ct]
    if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1' || !parts[4]) {
        throw new Error('Encrypted secret has an invalid format');
    }
    const iv = decodeCanonicalBase64(parts[2], GCM_IV_LENGTH_BYTES);
    const tag = decodeCanonicalBase64(parts[3], GCM_TAG_LENGTH_BYTES);
    const ct = decodeCanonicalBase64(parts[4]);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
        authTagLength: GCM_TAG_LENGTH_BYTES,
    });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
