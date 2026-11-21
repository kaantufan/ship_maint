import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { validateAIQueueConfigEnvironment } from './aiConfig';
import { validateSendGridStartup } from './sendgrid';
import { loadStorageStartupConfig, validateStorageStartup } from './storage';
import { validateProductionSecretIsolation } from './secretIsolation';
import { resolveCutoverControlPlaneCommissioning, resolveCutoverWriteMode } from './cutover';
import { validateSelfRegistrationEnvironment } from './selfRegistration';

const DEFAULT_MAX_FILE_SIZE = 10 * 1024 * 1024;
const BYTES_PER_MEBIBYTE = 1024 * 1024;

function parsePositiveInteger(value: string | undefined): number | undefined {
    if (!value || !/^\d+$/.test(value.trim())) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parsePositiveMegabytes(value: string | undefined): number | undefined {
    if (!value || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim())) return undefined;
    const bytes = Math.floor(Number(value) * BYTES_PER_MEBIBYTE);
    return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}

function resolveMaxFileSize(): number {
    return (
        parsePositiveInteger(process.env.MAX_FILE_SIZE) ??
        parsePositiveMegabytes(process.env.MAX_FILE_SIZE_MB) ??
        DEFAULT_MAX_FILE_SIZE
    );
}

export function resolveStorageBudgetHardLimit(
    raw: string | undefined = process.env.STORAGE_BUDGET_HARD_LIMIT_BYTES,
): number | null {
    if (raw === undefined) return null;
    const parsed = parsePositiveInteger(raw);
    if (parsed === undefined) {
        throw new Error('STORAGE_BUDGET_HARD_LIMIT_BYTES must be a positive safe integer');
    }
    return parsed;
}

// Load .env file if exists (not required — Docker injects env vars directly)
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
    dotenv.config();
} else {
    if (process.env.NODE_ENV !== 'test') {
        console.info('No .env file found — using environment variables directly');
    }
}

const storageConfig = loadStorageStartupConfig(process.env);

export const config = {
    // Server
    port: parseInt(process.env.PORT || '3001', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
    cutoverWriteMode: resolveCutoverWriteMode(process.env.NODE_ENV, process.env.CUTOVER_WRITE_MODE),
    cutoverControlPlaneCommissioning: resolveCutoverControlPlaneCommissioning(
        process.env.CUTOVER_CONTROL_PLANE_COMMISSIONING,
    ),

    // Database
    databaseUrl: process.env.DATABASE_URL || '',

    // JWT — No default fallback, must be set explicitly
    jwtSecret: process.env.JWT_SECRET || '',
    jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',   // Short-lived access token
    jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',  // Long-lived refresh token
    // Legacy alias for backward compat
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '15m',

    // Platform-admin auth is deliberately isolated from tenant-user JWTs.
    adminJwtSecret: process.env.ADMIN_JWT_SECRET || '',
    adminSessionHmacSecret: process.env.ADMIN_SESSION_HMAC_SECRET || '',
    signedUrlSecret: process.env.SIGNED_URL_SECRET || '',
    adminWebAuthnRpId: process.env.ADMIN_WEBAUTHN_RP_ID || 'admin.neryth.com',
    adminWebAuthnOrigin: process.env.ADMIN_WEBAUTHN_ORIGIN || 'https://admin.neryth.com',

    emailDeliveryWebhook: {
        enabled: process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED === 'true',
        secret: process.env.EMAIL_DELIVERY_WEBHOOK_SECRET || '',
        correlationSecret: process.env.EMAIL_DELIVERY_CORRELATION_SECRET || '',
        previousCorrelationSecret: process.env.EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS || '',
    },

    turnstile: {
        secretKey: process.env.TURNSTILE_SECRET_KEY || '',
        expectedHostname: process.env.TURNSTILE_EXPECTED_HOSTNAME || '',
        expectedHostnames: (process.env.TURNSTILE_EXPECTED_HOSTNAMES || process.env.TURNSTILE_EXPECTED_HOSTNAME || '')
            .split(',')
            .map((hostname) => hostname.trim())
            .filter(Boolean),
        expectedAction: process.env.TURNSTILE_EXPECTED_ACTION || (process.env.NODE_ENV === 'production' ? '' : 'admin-login'),
        allowNonProductionBypass: process.env.TURNSTILE_ALLOW_NON_PRODUCTION_BYPASS === 'true',
    },

    // File Upload
    uploadDir: process.env.UPLOAD_DIR || './uploads',
    maxFileSize: resolveMaxFileSize(),
    storageProvider: storageConfig.provider,
    localStorageProductionEnabled: storageConfig.localProductionEnabled,
    storageBudgetHardLimitBytes: resolveStorageBudgetHardLimit(),

    // S3-compatible object storage (AWS S3, Hetzner Object Storage, MinIO, etc.)
    s3: {
        ...storageConfig.s3,
    },
    mobileAttachmentUploadHosts: (process.env.MOBILE_ATTACHMENT_UPLOAD_HOSTS || '')
        .split(',')
        .map((hostname) => hostname.trim())
        .filter(Boolean),

    // Sentry
    sentryDsn: process.env.SENTRY_DSN || '',

    // App / Domain
    appUrl: process.env.APP_URL || 'http://localhost:5173',
    appDomain: process.env.APP_DOMAIN || '', // e.g. "yourdomain.com" — empty = skip subdomain resolution
    allowedOrigins: process.env.ALLOWED_ORIGINS || '',

    // Cookie settings
    cookieDomain: process.env.COOKIE_DOMAIN || '',       // e.g. ".yourdomain.com" for subdomain cookies
    cookieSecure: process.env.NODE_ENV === 'production',

    // Allowed file types
    allowedFileTypes: [
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ]
};

// E-mail boot validation. Production must never fall back to the JSON no-op transport (mail would
// appear sent but go nowhere) and must not point the invitation profile at a disabled SendGrid
// transport (invitations would be deferred forever). Development and tests are unchanged, and so is
// the disposable release rehearsal (its sentinel is the same gate index.ts uses for rehearsal-only
// behaviour), which deliberately runs production mode against the offline JSON transport.
export function validateEmailEnvironment(env: NodeJS.ProcessEnv): void {
    const probe = env.EMAIL_MAILBOX_PROBE_ENABLED;
    if (probe !== undefined && probe !== '' && probe !== 'true' && probe !== 'false') {
        throw new Error('EMAIL_MAILBOX_PROBE_ENABLED must be "true" or "false".');
    }
    if (env.NODE_ENV !== 'production' || env.ALLOW_RELEASE_REHEARSAL_FIXTURE === 'NERYTH_DISPOSABLE_RELEASE') return;
    if (!env.SMTP_HOST) {
        throw new Error('SMTP_HOST is required in production; the JSON no-op e-mail transport is development-only.');
    }
    const invitationProfile = env.TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE?.trim() || 'sendgrid_invitation';
    if (invitationProfile === 'sendgrid_invitation' && env.SENDGRID_INVITATION_SMTP_ENABLED !== 'true') {
        throw new Error(
            'TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE=sendgrid_invitation requires SENDGRID_INVITATION_SMTP_ENABLED=true; '
            + 'set the profile to "default" to send invitations through the SMTP_* transport.'
        );
    }
}

// Validate required config
export function validateConfig(): void {
    if (!config.databaseUrl) {
        throw new Error('DATABASE_URL is required. Set it as an environment variable.');
    }

    if (!config.jwtSecret) {
        throw new Error('JWT_SECRET is required. Generate one with: openssl rand -hex 32');
    }

    // P2-08 hardening (12 May 2026): HS256 expects a 256-bit secret. 16 chars
    // is only ~64-128 bits of entropy depending on charset; tighten to 32+
    // (e.g. `openssl rand -hex 32` produces 64 hex chars = 256 bits).
    if (config.jwtSecret.length < 32) {
        throw new Error('JWT_SECRET must be at least 32 characters long. Generate with: openssl rand -hex 32');
    }

    if (config.emailDeliveryWebhook.enabled) {
        const secret = config.emailDeliveryWebhook.secret;
        const correlationSecret = config.emailDeliveryWebhook.correlationSecret;
        const previousCorrelationSecret = config.emailDeliveryWebhook.previousCorrelationSecret;
        if (
            Buffer.byteLength(secret, 'utf8') < 32
            || secret === config.jwtSecret
            || (config.adminJwtSecret && secret === config.adminJwtSecret)
            || (config.adminSessionHmacSecret && secret === config.adminSessionHmacSecret)
        ) {
            throw new Error('EMAIL_DELIVERY_WEBHOOK_SECRET must be a dedicated 32+ byte secret when the webhook is enabled.');
        }
        if (
            Buffer.byteLength(correlationSecret, 'utf8') < 32
            || correlationSecret === secret
            || correlationSecret === config.jwtSecret
            || (config.adminJwtSecret && correlationSecret === config.adminJwtSecret)
            || (config.adminSessionHmacSecret && correlationSecret === config.adminSessionHmacSecret)
        ) {
            throw new Error('EMAIL_DELIVERY_CORRELATION_SECRET must be a dedicated server-only 32+ byte secret when the webhook is enabled.');
        }
        if (
            previousCorrelationSecret
            && (
                Buffer.byteLength(previousCorrelationSecret, 'utf8') < 32
                || previousCorrelationSecret === correlationSecret
                || previousCorrelationSecret === secret
                || previousCorrelationSecret === config.jwtSecret
                || (config.adminJwtSecret && previousCorrelationSecret === config.adminJwtSecret)
                || (config.adminSessionHmacSecret && previousCorrelationSecret === config.adminSessionHmacSecret)
            )
        ) {
            throw new Error('EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS must be a distinct server-only 32+ byte secret when set.');
        }
    }

    validateAIQueueConfigEnvironment(process.env);
    validateSendGridStartup(process.env);
    validateSelfRegistrationEnvironment(process.env);

    if (config.nodeEnv === 'production' && config.emailDeliveryWebhook.enabled) {
        throw new Error('EMAIL_DELIVERY_WEBHOOK_ENABLED is forbidden in production; use the native signed SendGrid webhook.');
    }

    if (config.nodeEnv === 'production') {
        if (config.adminJwtSecret.length < 32) {
            throw new Error('ADMIN_JWT_SECRET must be set to a dedicated 32+ character secret in production.');
        }
        if (config.adminSessionHmacSecret.length < 32 || config.adminSessionHmacSecret === config.jwtSecret) {
            throw new Error('ADMIN_SESSION_HMAC_SECRET must be a dedicated 32+ character secret in production.');
        }
        if (!config.turnstile.secretKey || config.turnstile.expectedHostnames.length === 0 || !config.turnstile.expectedAction) {
            throw new Error('Production auth requires Turnstile secret, expected hostname(s), and expected action.');
        }
    }

    validateEmailEnvironment(process.env);
    validateProductionSecretIsolation(process.env);
    validateStorageStartup(process.env);

    // B-16: In production, Sentry is strongly recommended. Warn loudly if missing.
    // Not a throw so self-hosted tenants can opt out, but visibility is critical.
    if (process.env.NODE_ENV === 'production' && !config.sentryDsn) {
         
        console.warn(
            '⚠️  [PROD WARNING] SENTRY_DSN not set — errors will only be written to local logs. ' +
            'Strongly recommended to configure Sentry for production visibility.'
        );
    }

    // In production, validate that ALLOWED_ORIGINS is not wildcard
    if (process.env.NODE_ENV === 'production' && config.allowedOrigins === '*') {
        throw new Error(
            'ALLOWED_ORIGINS cannot be "*" in production. Set explicit origins like "https://app.example.com".'
        );
    }
}
