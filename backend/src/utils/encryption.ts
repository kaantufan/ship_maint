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
 * Backward-compatibility (M6 rollout): if no key is configured, encryptSecret returns
 * the plaintext unchanged (logging a one-time warning) so dev/un-provisioned
 * environments keep working. decryptSecret transparently handles BOTH encrypted and
 * legacy-plaintext values, so existing rows written before encryption was enabled
 * continue to verify/sign correctly. Set the env var to activate at-rest encryption;
 * new writes are then encrypted while old plaintext rows still work until rotated.
 */
const PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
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

export function encryptSecret(plain: string): string {
    const key = getKey();
    if (!key) {
        if (!warnedMissingKey) {
            logger.warn('SECRET_ENCRYPTION_KEY not set — webhook/integration secrets are stored in PLAINTEXT. Set it to enable at-rest encryption.');
            warnedMissingKey = true;
        }
        return plain;
    }
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptSecret(stored: string): string {
    if (!isEncrypted(stored)) return stored; // legacy plaintext — return as-is
    const key = getKey();
    if (!key) {
        throw new Error('SECRET_ENCRYPTION_KEY is not set but an encrypted secret was found');
    }
    const parts = stored.split(':'); // ['enc','v1', iv, tag, ct]
    if (parts.length !== 5) throw new Error('Invalid encrypted secret format');
    const iv = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const ct = Buffer.from(parts[4], 'base64');
    // Pin both lengths: GCM would otherwise accept any tag of 4-16 bytes.
    if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES) throw new Error('Invalid encrypted secret format');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
