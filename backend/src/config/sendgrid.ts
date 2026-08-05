import { createPublicKey, type KeyObject } from 'node:crypto';
import { parseSingleMailbox, validateEmailDisplayName, type ParsedMailbox } from '../utils/emailSafety';

export const SENDGRID_WEBHOOK_MAX_AGE_DEFAULT_SECONDS = 300;
export const SENDGRID_WEBHOOK_MAX_AGE_LIMIT_SECONDS = 300;

export interface SendGridWebhookConfig {
    enabled: boolean;
    publicKeyCurrent?: KeyObject;
    publicKeyPrevious?: KeyObject;
    maxAgeSeconds: number;
}

export interface SendGridInvitationSmtpConfig {
    enabled: boolean;
    host: string;
    port: number;
    user: string;
    apiKey: string;
    from: ParsedMailbox;
}

let cachedProcessWebhookSignature: string | undefined;
let cachedProcessWebhookConfig: SendGridWebhookConfig | undefined;

const forbiddenSecretRoles = [
    'SMTP_PASS',
    'JWT_SECRET',
    'ADMIN_JWT_SECRET',
    'ADMIN_SESSION_HMAC_SECRET',
    'EMAIL_DELIVERY_WEBHOOK_SECRET',
    'EMAIL_DELIVERY_CORRELATION_SECRET',
    'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
] as const;

function parseBoundedAge(value: string | undefined): number {
    const raw = value ?? String(SENDGRID_WEBHOOK_MAX_AGE_DEFAULT_SECONDS);
    if (!/^\d+$/.test(raw)) throw new Error('SENDGRID_EVENT_WEBHOOK_MAX_AGE_SECONDS must be an integer from 1 to 300.');
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > SENDGRID_WEBHOOK_MAX_AGE_LIMIT_SECONDS) {
        throw new Error('SENDGRID_EVENT_WEBHOOK_MAX_AGE_SECONDS must be an integer from 1 to 300.');
    }
    return parsed;
}

function decodeStrictBase64(value: string, variable: string): Buffer {
    if (!value || /\s/.test(value) || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
        throw new Error(`${variable} must be a single base64 DER SPKI value without whitespace.`);
    }
    const padding = '='.repeat((4 - (value.length % 4)) % 4);
    const decoded = Buffer.from(value + padding, 'base64');
    if (!decoded.length || decoded.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
        throw new Error(`${variable} must be a valid base64 DER SPKI value.`);
    }
    return decoded;
}

function parseEcP256Key(value: string | undefined, variable: string): KeyObject | undefined {
    if (!value) return undefined;
    let key: KeyObject;
    try {
        key = createPublicKey({ key: decodeStrictBase64(value, variable), format: 'der', type: 'spki' });
    } catch (error) {
        if (error instanceof Error && error.message.startsWith(variable)) throw error;
        throw new Error(`${variable} must be a valid base64 DER SPKI public key.`);
    }
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        throw new Error(`${variable} must be an EC prime256v1 public key.`);
    }
    return key;
}

export function loadSendGridWebhookConfig(env: NodeJS.ProcessEnv = process.env): SendGridWebhookConfig {
    const cacheSignature = [
        env.SENDGRID_EVENT_WEBHOOK_ENABLED,
        env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT,
        env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS,
        env.SENDGRID_EVENT_WEBHOOK_MAX_AGE_SECONDS,
    ].join('\0');
    if (env === process.env && cachedProcessWebhookSignature === cacheSignature && cachedProcessWebhookConfig) {
        return cachedProcessWebhookConfig;
    }
    const current = parseEcP256Key(env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT, 'SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT');
    const previous = parseEcP256Key(env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS, 'SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS');
    if (current && previous && current.export({ format: 'der', type: 'spki' }).equals(previous.export({ format: 'der', type: 'spki' }))) {
        throw new Error('SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS must differ from the current key.');
    }
    const enabled = env.SENDGRID_EVENT_WEBHOOK_ENABLED === 'true';
    if (enabled && !current) throw new Error('SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT is required when the webhook is enabled.');
    const parsed = { enabled, publicKeyCurrent: current, publicKeyPrevious: previous, maxAgeSeconds: parseBoundedAge(env.SENDGRID_EVENT_WEBHOOK_MAX_AGE_SECONDS) };
    if (env === process.env) {
        cachedProcessWebhookSignature = cacheSignature;
        cachedProcessWebhookConfig = parsed;
    }
    return parsed;
}

export function loadSendGridInvitationSmtpConfig(env: NodeJS.ProcessEnv = process.env): SendGridInvitationSmtpConfig {
    const enabled = env.SENDGRID_INVITATION_SMTP_ENABLED === 'true';
    const host = env.SENDGRID_INVITATION_SMTP_HOST || 'smtp.sendgrid.net';
    const portRaw = env.SENDGRID_INVITATION_SMTP_PORT || '587';
    const user = env.SENDGRID_INVITATION_SMTP_USER || 'apikey';
    if (!/^\d+$/.test(portRaw) || Number(portRaw) !== 587) throw new Error('SENDGRID_INVITATION_SMTP_PORT must be 587.');
    if (host !== 'smtp.sendgrid.net') throw new Error('SENDGRID_INVITATION_SMTP_HOST must be smtp.sendgrid.net.');
    if (user !== 'apikey') throw new Error('SENDGRID_INVITATION_SMTP_USER must be apikey.');
    const apiKey = env.SENDGRID_INVITATION_SMTP_API_KEY || '';
    const fromEmail = env.SENDGRID_INVITATION_FROM_EMAIL || '';
    let from: ParsedMailbox = { name: 'Neryth', address: 'disabled@invalid.local' };
    if (enabled) {
        if (!apiKey || !fromEmail) throw new Error('Enabled SendGrid invitation SMTP requires API key and from email.');
        const parsed = parseSingleMailbox(fromEmail, { errorCode: 'SENDGRID_INVITATION_FROM_EMAIL_INVALID', requireBare: true });
        from = {
            name: env.SENDGRID_INVITATION_FROM_NAME
                ? validateEmailDisplayName(env.SENDGRID_INVITATION_FROM_NAME, 'SENDGRID_INVITATION_FROM_NAME_INVALID')
                : 'Neryth',
            address: parsed.address,
        };
    }
    return { enabled, host, port: 587, user, apiKey, from };
}

function assertStrongCorrelationSecret(env: NodeJS.ProcessEnv, providerSecrets: string[]): void {
    const secret = env.EMAIL_DELIVERY_CORRELATION_SECRET || '';
    const previousSecret = env.EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS || '';
    const sharedSecrets = [
        env.JWT_SECRET || '',
        env.ADMIN_JWT_SECRET || '',
        env.ADMIN_SESSION_HMAC_SECRET || '',
        env.EMAIL_DELIVERY_WEBHOOK_SECRET || '',
        ...providerSecrets,
    ].filter(Boolean);

    if (
        Buffer.byteLength(secret, 'utf8') < 32
        || sharedSecrets.includes(secret)
        || (previousSecret && secret === previousSecret)
    ) {
        throw new Error('EMAIL_DELIVERY_CORRELATION_SECRET must be a distinct server-only 32+ byte secret for SendGrid invitation delivery.');
    }

    if (
        previousSecret
        && (
            Buffer.byteLength(previousSecret, 'utf8') < 32
            || previousSecret === secret
            || sharedSecrets.includes(previousSecret)
        )
    ) {
        throw new Error('EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS must be a distinct server-only 32+ byte secret when set.');
    }
}

function assertVerificationKeyIsolation(env: NodeJS.ProcessEnv): void {
    const verificationKeys = [
        env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT || '',
        env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS || '',
    ].filter(Boolean);
    const forbiddenReuse = [
        env.JWT_SECRET || '',
        env.ADMIN_JWT_SECRET || '',
        env.ADMIN_SESSION_HMAC_SECRET || '',
        env.EMAIL_DELIVERY_WEBHOOK_SECRET || '',
        env.EMAIL_DELIVERY_CORRELATION_SECRET || '',
        env.EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS || '',
        env.SMTP_PASS || '',
        env.SENDGRID_INVITATION_SMTP_API_KEY || '',
    ].filter(Boolean);

    if (verificationKeys.some((key) => forbiddenReuse.includes(key))) {
        throw new Error('SendGrid verification keys must not reuse authentication, webhook, correlation, or SMTP credential material.');
    }
}

function assertInvitationApiKeyIsolation(env: NodeJS.ProcessEnv): void {
    const invitationApiKey = env.SENDGRID_INVITATION_SMTP_API_KEY;
    if (!invitationApiKey) return;

    const reusedRole = forbiddenSecretRoles.find((role) => {
        const roleSecret = env[role];
        return Boolean(roleSecret) && roleSecret === invitationApiKey;
    });
    if (reusedRole) {
        throw new Error(`SENDGRID_INVITATION_SMTP_API_KEY must not reuse ${reusedRole}.`);
    }
}

function assertDefaultSmtpCredentialIsolation(env: NodeJS.ProcessEnv): void {
    const smtpCredential = env.SMTP_PASS;
    if (!smtpCredential) return;

    const forbiddenRoles = [
        'JWT_SECRET',
        'ADMIN_JWT_SECRET',
        'ADMIN_SESSION_HMAC_SECRET',
        'EMAIL_DELIVERY_WEBHOOK_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET',
        'EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS',
        'SENDGRID_INVITATION_SMTP_API_KEY',
    ] as const;
    const reusedRole = forbiddenRoles.find((role) => Boolean(env[role]) && env[role] === smtpCredential);
    if (reusedRole) throw new Error(`SMTP_PASS must not reuse ${reusedRole}.`);
}

export function validateSendGridStartup(env: NodeJS.ProcessEnv = process.env): void {
    const webhook = loadSendGridWebhookConfig(env);
    const smtp = loadSendGridInvitationSmtpConfig(env);
    assertDefaultSmtpCredentialIsolation(env);
    if (webhook.enabled && !smtp.enabled) throw new Error('SENDGRID_EVENT_WEBHOOK_ENABLED requires SENDGRID_INVITATION_SMTP_ENABLED.');
    if (smtp.enabled && !webhook.enabled) throw new Error('SENDGRID_INVITATION_SMTP_ENABLED requires SENDGRID_EVENT_WEBHOOK_ENABLED.');
    if (webhook.enabled || smtp.enabled) {
        assertInvitationApiKeyIsolation(env);
        assertVerificationKeyIsolation(env);
        assertStrongCorrelationSecret(env, [
            env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_CURRENT || '',
            env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY_PREVIOUS || '',
            env.SENDGRID_INVITATION_SMTP_API_KEY || '',
        ].filter(Boolean));
    }
}
