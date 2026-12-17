import crypto from 'node:crypto';

const TAX_ID_PATTERN = /^[A-Z0-9]{5,20}$/;

/**
 * Normalizes a company tax number: trim, uppercase, drop spaces, dots, dashes
 * and slashes, and a leading TR before a 10- or 11-digit Turkish number (so
 * TR1234567890 and 1234567890 match). Returns null when the result is not
 * 5-20 letters/digits.
 */
export function normalizeTaxId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const normalized = value.trim().toUpperCase().replace(/[\s./-]/g, '').replace(/^TR(?=\d{10,11}$)/, '');
    return TAX_ID_PATTERN.test(normalized) ? normalized : null;
}

/**
 * Keyed digest of a normalized tax number, for "same number?" checks and audit
 * traces without storing the number. A plain hash is not enough: tax and
 * national ID numbers are short enough to enumerate. The key is bound to this
 * purpose from SECRET_ENCRYPTION_KEY, the way the mobile token keys are bound to
 * theirs, so no new secret is needed; that key is required in production and is
 * not rotated without re-encrypting stored secrets, which also keeps old digests
 * comparable.
 */
export function taxIdDigest(normalizedTaxId: string): string {
    const secret = process.env.SECRET_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY
        || (process.env.NODE_ENV === 'production' ? '' : 'neryth-non-production-tax-id-key');
    if (!secret) throw new Error('SECRET_ENCRYPTION_KEY is required for tax number digests.');
    const key = crypto.createHash('sha256').update(`neryth-tax-id-digest:${secret}`).digest();
    return crypto.createHmac('sha256', key).update(normalizedTaxId, 'utf8').digest('hex');
}
