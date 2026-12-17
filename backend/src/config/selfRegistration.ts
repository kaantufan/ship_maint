import crypto from 'node:crypto';
import { canonicalizeEmail, registrationMailboxKey } from '../utils/emailCanonicalization';

export const SELF_REGISTRATION_LEGAL_VERSIONS = Object.freeze({
    terms: '2026-11-14',
    privacy: '2026-11-14',
});

export type SelfRegistrationMode = 'disabled' | 'evaluation' | 'open';
export const DEFAULT_SELF_REGISTRATION_MAX_PER_HOUR = 30;

const RESERVED_WORKSPACES = new Set([
    'admin',
    'api',
    'app',
    'assets',
    'auth',
    'billing',
    'cdn',
    'docs',
    'ftp',
    'help',
    'mail',
    'neryth',
    'root',
    'security',
    'status',
    'support',
    'www',
]);

type Environment = Record<string, string | undefined>;

export function resolveSelfRegistrationMode(
    value: string | undefined = process.env.SELF_REGISTRATION_MODE,
): SelfRegistrationMode {
    return value === 'evaluation' || value === 'open' ? value : 'disabled';
}

export function isSelfRegistrationEnabled(): boolean {
    return resolveSelfRegistrationMode() !== 'disabled';
}

/** Plan a new self-service sign-up lands on in the given mode. */
export function selfRegistrationPlanForMode(mode: SelfRegistrationMode): 'evaluation' | 'free' | null {
    return mode === 'open' ? 'free' : mode === 'evaluation' ? 'evaluation' : null;
}

function parseMaxPerHour(value: string | undefined): number | null {
    if (value === undefined || value.trim() === '') return DEFAULT_SELF_REGISTRATION_MAX_PER_HOUR;
    return /^[1-9]\d{0,8}$/.test(value.trim()) ? Number(value.trim()) : null;
}

/** Global new-tenant ceiling per rolling hour; invalid values fall back to the default. */
export function resolveSelfRegistrationMaxPerHour(
    value: string | undefined = process.env.SELF_REGISTRATION_MAX_PER_HOUR,
): number {
    return parseMaxPerHour(value) ?? DEFAULT_SELF_REGISTRATION_MAX_PER_HOUR;
}

export function validateSelfRegistrationEnvironment(env: Environment = process.env): void {
    const rawMode = env.SELF_REGISTRATION_MODE;
    if (rawMode && rawMode !== 'disabled' && rawMode !== 'evaluation' && rawMode !== 'open') {
        throw new Error('SELF_REGISTRATION_MODE must be disabled, evaluation or open.');
    }
    if (parseMaxPerHour(env.SELF_REGISTRATION_MAX_PER_HOUR) === null) {
        throw new Error('SELF_REGISTRATION_MAX_PER_HOUR must be a positive integer.');
    }
    if (env.NODE_ENV === 'production' && (rawMode === 'evaluation' || rawMode === 'open')) {
        const secret = env.SELF_REGISTRATION_HMAC_SECRET || '';
        if (secret.length < 32) {
            throw new Error('SELF_REGISTRATION_HMAC_SECRET must be a dedicated 32+ character secret in production.');
        }
    }
}

export function isReservedSelfRegistrationWorkspace(value: string): boolean {
    return RESERVED_WORKSPACES.has(value.trim().toLowerCase());
}

export function validateSelfRegistrationConsent(value: {
    acceptedTerms?: unknown;
    termsVersion?: unknown;
    acceptedPrivacy?: unknown;
    privacyVersion?: unknown;
    marketingConsent?: unknown;
}): { accepted: boolean; marketingConsent: boolean } {
    const marketingConsent = value.marketingConsent === true;
    return {
        accepted: value.acceptedTerms === true
            && value.acceptedPrivacy === true
            && value.termsVersion === SELF_REGISTRATION_LEGAL_VERSIONS.terms
            && value.privacyVersion === SELF_REGISTRATION_LEGAL_VERSIONS.privacy
            && (value.marketingConsent === undefined || typeof value.marketingConsent === 'boolean'),
        marketingConsent,
    };
}

function registrationEmailDigest(email: string, secret: string, mailbox: boolean): string {
    if (secret.length < 32) {
        throw new Error('SELF_REGISTRATION_HMAC_SECRET is not configured.');
    }
    const canonicalEmail = canonicalizeEmail(email);
    if (!canonicalEmail) throw new Error('Registration email is invalid.');
    const key = mailbox ? registrationMailboxKey(canonicalEmail) : canonicalEmail;
    // Same v1 label as before: plain addresses keep the digest of existing rows.
    return crypto
        .createHmac('sha256', secret)
        .update(`neryth:self-registration-email:v1\0${key}`, 'utf8')
        .digest('hex');
}

/** Digest of the mailbox (+tag and Gmail dots folded): one free workspace per mailbox. */
export function canonicalRegistrationEmailDigest(email: string, secret: string): string {
    return registrationEmailDigest(email, secret, true);
}

/** Digest of the exact canonical address, as stored before mailbox folding. */
export function exactRegistrationEmailDigest(email: string, secret: string): string {
    return registrationEmailDigest(email, secret, false);
}

export function canonicalRegistrationWorkspaceDigest(workspace: string, secret: string): string {
    if (secret.length < 32) {
        throw new Error('SELF_REGISTRATION_HMAC_SECRET is not configured.');
    }
    const canonicalWorkspace = workspace.trim().toLowerCase();
    if (!canonicalWorkspace) throw new Error('Registration workspace is invalid.');
    return crypto
        .createHmac('sha256', secret)
        .update(`neryth:self-registration-workspace:v1\0${canonicalWorkspace}`, 'utf8')
        .digest('hex');
}
