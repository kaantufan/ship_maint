export type ProviderEgressClass =
    | 'SECRET'
    | 'EMAIL'
    | 'PHONE'
    | 'PAYMENT_CARD'
    | 'IBAN';

export interface ProviderEgressClassification {
    decision: 'ALLOW' | 'REDACT' | 'BLOCK';
    detectedClasses: ProviderEgressClass[];
    payload: string;
}

const BLOCKED_SECRET = '[BLOCKED_SECRET]';
const REDACTED_EMAIL = '[REDACTED_EMAIL]';
const REDACTED_PHONE = '[REDACTED_PHONE]';
const REDACTED_CARD = '[REDACTED_PAYMENT_CARD]';
const REDACTED_IBAN = '[REDACTED_IBAN]';

const PRIVATE_KEY_PATTERN = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/gi;
const PROVIDER_SECRET_PATTERN = /\b(?:sk-(?:proj-|ant-)?|sk_(?:live|test|restricted)_|gh[opusr]_|AKIA|ASIA|xox[baprs]-|appl_|rk_)[A-Za-z0-9_+/=-]{12,}\b/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const AUTH_PATTERN = /\b(?:authorization\s*[:=]\s*)?(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const ASSIGNED_SECRET_PATTERN = /["']?\b(?:api[-_\s]?key|secret(?:[-_\s]?key)?|access[-_\s]?token|refresh[-_\s]?token|password|passwd|pwd|jwt|session[-_\s]?id)\b["']?\s*[:=]\s*(?:"[^"\r\n]{8,}"|'[^'\r\n]{8,}'|[^\s,;&"']{8,})/gi;

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /(?<!\w)(?:\+?\d[\d\s().-]{8,}\d)(?!\w)/g;
const IBAN_PATTERN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/gi;
const CARD_CANDIDATE_PATTERN = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;

function canonicalize(value: string): string {
    return value
        .normalize('NFKC')
        // Covers soft hyphen, combining grapheme joiner, bidi controls,
        // zero-width characters, variation selectors and tag characters.
        .replace(/\p{Default_Ignorable_Code_Point}/gu, '');
}

function looksLikeDateOrTimestampPrefix(candidate: string): boolean {
    return /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2})?$/.test(candidate.trim());
}

function hasValidLuhn(candidate: string): boolean {
    const digits = candidate.replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19 || /^(\d)\1+$/.test(digits)) return false;

    let sum = 0;
    let doubleDigit = false;
    for (let index = digits.length - 1; index >= 0; index -= 1) {
        let digit = Number(digits[index]);
        if (doubleDigit) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
        doubleDigit = !doubleDigit;
    }
    return sum % 10 === 0;
}

function addClass(classes: Set<ProviderEgressClass>, value: ProviderEgressClass): void {
    classes.add(value);
}

/**
 * Classify the exact payload immediately before it leaves the Neryth trust
 * boundary. Secret-bearing payloads are blocked; common PII classes are
 * irreversibly redacted. Unicode compatibility forms and invisible controls
 * are canonicalized before detection so visual obfuscation cannot bypass it.
 */
export function classifyProviderEgress(input: string): ProviderEgressClassification {
    const detectedClasses = new Set<ProviderEgressClass>();
    let payload = canonicalize(input);

    const secretPatterns = [
        PRIVATE_KEY_PATTERN,
        PROVIDER_SECRET_PATTERN,
        JWT_PATTERN,
        AUTH_PATTERN,
        ASSIGNED_SECRET_PATTERN,
    ];
    for (const pattern of secretPatterns) {
        pattern.lastIndex = 0;
        payload = payload.replace(pattern, () => {
            addClass(detectedClasses, 'SECRET');
            return BLOCKED_SECRET;
        });
    }

    EMAIL_PATTERN.lastIndex = 0;
    payload = payload.replace(EMAIL_PATTERN, () => {
        addClass(detectedClasses, 'EMAIL');
        return REDACTED_EMAIL;
    });

    IBAN_PATTERN.lastIndex = 0;
    payload = payload.replace(IBAN_PATTERN, () => {
        addClass(detectedClasses, 'IBAN');
        return REDACTED_IBAN;
    });

    CARD_CANDIDATE_PATTERN.lastIndex = 0;
    payload = payload.replace(CARD_CANDIDATE_PATTERN, (candidate) => {
        if (!hasValidLuhn(candidate)) return candidate;
        addClass(detectedClasses, 'PAYMENT_CARD');
        return REDACTED_CARD;
    });

    PHONE_PATTERN.lastIndex = 0;
    payload = payload.replace(PHONE_PATTERN, (candidate) => {
        // PHONE_PATTERN intentionally accepts separators, but an ISO/local
        // timestamp prefix such as "2026-07-17 12" is not a phone number.
        if (looksLikeDateOrTimestampPrefix(candidate)) return candidate;
        const digitCount = candidate.replace(/\D/g, '').length;
        if (digitCount < 10 || digitCount > 15) return candidate;
        const groups = candidate.trim().split(/\D+/).filter(Boolean);
        if (!candidate.trim().startsWith('+') && groups.length < 3 && !/^\d{10,15}$/.test(candidate.trim())) {
            return candidate;
        }
        addClass(detectedClasses, 'PHONE');
        return REDACTED_PHONE;
    });

    const classes = [...detectedClasses].sort();
    return {
        decision: detectedClasses.has('SECRET')
            ? 'BLOCK'
            : detectedClasses.size > 0
                ? 'REDACT'
                : 'ALLOW',
        detectedClasses: classes,
        payload,
    };
}

export const __providerEgressPolicyInternals = {
    canonicalize,
    hasValidLuhn,
    looksLikeDateOrTimestampPrefix,
};
