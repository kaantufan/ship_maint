import addressparser from 'nodemailer/lib/addressparser';

const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const SAFE_EMAIL_ERROR_CODES = new Set([
    'EMAIL_RECIPIENTS_REJECTED',
    'EMAIL_PROVIDER_RESPONSE_INVALID',
    'EMAIL_RECIPIENT_INVALID',
    'EMAIL_SUBMISSION_REJECTED',
    'EMAIL_SUBMISSION_EXHAUSTED',
    'EMAIL_DOMAIN_RATE_LIMITED',
    'EMAIL_TEMPLATE_INVALID',
    'EMAIL_TEMPLATE_UNKNOWN',
    'EMAIL_FROM_REQUIRED',
    'EMAIL_FROM_INVALID',
    'EMAIL_FROM_NAME_INVALID',
    'EMAIL_REPLY_TO_INVALID',
    'EMAIL_ENVELOPE_FROM_INVALID',
    'EMAIL_SENDER_POLICY_INVALID',
]);
const SAFE_ERROR_TYPES = new Set([
    'Error',
    'TypeError',
    'RangeError',
    'EmailSubmissionError',
    'EmailConfigurationError',
    'UnrecoverableError',
]);

export interface ParsedMailbox {
    readonly name: string;
    readonly address: string;
}

export class EmailAddressError extends Error {
    readonly code: string;

    constructor(code: string) {
        super(code);
        this.name = 'EmailAddressError';
        this.code = code;
    }
}

function hasControlCharacters(value: string): boolean {
    return Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
    });
}

function normalizedMailboxAddress(address: string, errorCode: string): string {
    if (address.length > 320 || hasControlCharacters(address)) {
        throw new EmailAddressError(errorCode);
    }
    const separator = address.lastIndexOf('@');
    if (separator <= 0 || separator !== address.indexOf('@')) {
        throw new EmailAddressError(errorCode);
    }
    const localPart = address.slice(0, separator);
    const domain = address.slice(separator + 1).toLowerCase();
    if (
        localPart.length > 64
        || !LOCAL_PART.test(localPart)
        || localPart.startsWith('.')
        || localPart.endsWith('.')
        || localPart.includes('..')
    ) {
        throw new EmailAddressError(errorCode);
    }
    const labels = domain.split('.');
    if (
        domain.length > 253
        || labels.length < 2
        || labels.some((label) => !DOMAIN_LABEL.test(label))
    ) {
        throw new EmailAddressError(errorCode);
    }
    return `${localPart}@${domain}`;
}

export function validateEmailDisplayName(value: string, errorCode: string): string {
    const normalized = value.trim();
    if (!normalized || normalized.length > 128 || hasControlCharacters(normalized)) {
        throw new EmailAddressError(errorCode);
    }
    return normalized;
}

export function parseSingleMailbox(
    value: string,
    options: { errorCode: string; requireBare?: boolean },
): ParsedMailbox {
    const input = value.trim();
    if (!input || input.length > 512 || hasControlCharacters(input)) {
        throw new EmailAddressError(options.errorCode);
    }
    const parsed = addressparser(input, { flatten: true });
    if (parsed.length !== 1) {
        throw new EmailAddressError(options.errorCode);
    }
    const address = normalizedMailboxAddress(parsed[0].address, options.errorCode);
    const name = parsed[0].name?.trim() || '';
    if (name && hasControlCharacters(name)) {
        throw new EmailAddressError(options.errorCode);
    }
    if (options.requireBare && (name || input !== parsed[0].address)) {
        throw new EmailAddressError(options.errorCode);
    }
    return Object.freeze({ name, address });
}

export function safeEmailDomain(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    try {
        const mailbox = parseSingleMailbox(value, { errorCode: 'EMAIL_ADDRESS_INVALID' });
        return mailbox.address.slice(mailbox.address.lastIndexOf('@') + 1);
    } catch {
        return undefined;
    }
}

export function safeEmailErrorMetadata(error: unknown): {
    errorCode?: string;
    errorType: string;
} {
    if (!error || typeof error !== 'object') return { errorType: 'UnknownError' };
    const candidate = error as { code?: unknown; message?: unknown; name?: unknown };
    const explicitCode = typeof candidate.code === 'string' && SAFE_EMAIL_ERROR_CODES.has(candidate.code)
        ? candidate.code
        : undefined;
    const unrecoverableCode = candidate.name === 'UnrecoverableError'
        && typeof candidate.message === 'string'
        && SAFE_EMAIL_ERROR_CODES.has(candidate.message)
        ? candidate.message
        : undefined;
    const errorCode = explicitCode || unrecoverableCode;
    const errorType = typeof candidate.name === 'string' && SAFE_ERROR_TYPES.has(candidate.name)
        ? candidate.name
        : 'UnknownError';
    return { ...(errorCode ? { errorCode } : {}), errorType };
}
