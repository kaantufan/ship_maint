import winston, { Logform } from 'winston';
import path from 'path';

const { combine, timestamp, printf, colorize, json, errors } = winston.format;
// `winston.format` is itself the factory that creates custom formatters; it
// is also the namespace for built-ins (combine, timestamp, ...). Reference
// it through `winston.format(...)` directly so we don't shadow it.

/**
 * Structured logger for the application.
 * - JSON format in production for log aggregation
 * - Colorized console output in development
 * - Includes tenantId, userId, requestId in every log line
 * - Strips PII / secrets from every log line (see redactSensitive below)
 */

/**
 * SECURITY: PII / secret scrub.
 *
 * Walks the meta object and rewrites any value associated with a sensitive key
 * (email, password, token, secret, key, authorization, cookie, otp, phone,
 * apiKey, jwt, csrf) to '[redacted]'. Also masks any free-form string that
 * looks like an email so calls like `logger.info(\`Login: ${user.email}\`)`
 * cannot leak addresses to disk / Sentry / stdout.
 *
 * The whole log pipeline runs through this — every transport (console, file,
 * Sentry forward) sees the already-redacted value.
 */
const SENSITIVE_KEY_PATTERN =
    /(password|passwd|pwd|secret|token|jwt|apikey|api[-_]?key|authorization|cookie|csrf|otp|mfa|totp|refresh|access[-_]?token|session[-_]?id|credit[-_]?card|cvv|ssn)/i;
const PII_KEY_PATTERN = /(email|phone|mobile|tel|address|ipaddress|ip[-_]?address)/i;
// Catches plain emails inside any string field (including templated messages)
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const BEARER_REGEX = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const BASIC_AUTH_REGEX = /\b(Basic\s+)[A-Za-z0-9+/=]+/gi;
const JWT_REGEX = /\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g;
const PROVIDER_CREDENTIAL_REGEX = /\b(?:sk|rk|pk|appl|secret)[_-][A-Za-z0-9_-]{16,}\b/gi;
const SENSITIVE_ASSIGNMENT_REGEX = /\b((?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|passwd|pwd|jwt|mfa|session[-_]?id)\s*(?:=|:)\s*)[^&,;\s]+/gi;
const OPAQUE_CREDENTIAL_REGEX = /\b(?=[A-Za-z0-9+/_=-]{32,}\b)(?=[A-Za-z0-9+/_=-]*[A-Za-z])(?=[A-Za-z0-9+/_=-]*\d)[A-Za-z0-9+/_=-]+\b/g;
const URL_CREDENTIAL_REGEX = /(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s/]+(@)/gi;
const PRIVATE_KEY_BLOCK_REGEX = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g;

function maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!domain) return '[email]';
    const lead = local.slice(0, 2);
    return `${lead}***@${domain}`;
}

export function redactFreeForm(value: string): string {
    return value
        .replace(PRIVATE_KEY_BLOCK_REGEX, '[redacted-private-key]')
        .replace(BEARER_REGEX, '$1[redacted]')
        .replace(BASIC_AUTH_REGEX, '$1[redacted]')
        .replace(JWT_REGEX, '[redacted-jwt]')
        .replace(PROVIDER_CREDENTIAL_REGEX, '[redacted-credential]')
        .replace(SENSITIVE_ASSIGNMENT_REGEX, '$1[redacted]')
        .replace(OPAQUE_CREDENTIAL_REGEX, '[redacted-opaque]')
        .replace(URL_CREDENTIAL_REGEX, '$1[redacted]$2')
        .replace(EMAIL_REGEX, email => maskEmail(email));
}

function redactValue(key: string, value: unknown): unknown {
    if (value == null) return value;
    if (SENSITIVE_KEY_PATTERN.test(key)) return '[redacted]';
    if (PII_KEY_PATTERN.test(key)) {
        if (typeof value === 'string') {
            // For email-shaped values, keep first 2 chars + domain.
            // Phones/addresses get full mask.
            if (/email/i.test(key) && value.includes('@')) return maskEmail(value);
            return '[redacted]';
        }
        return '[redacted]';
    }
    if (typeof value === 'string') {
        return redactFreeForm(value);
    }
    if (Array.isArray(value)) return value.map((v, i) => redactValue(String(i), v));
    if (typeof value === 'object') return redactObject(value as Record<string, unknown>);
    return value;
}

function redactObject(obj: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
        out[k] = redactValue(k, v);
    }
    return out;
}

const redactSensitive = winston.format((info: Logform.TransformableInfo) => {
    // The `message` field can be a string or an object — handle both.
    if (typeof info.message === 'string') {
        info.message = redactFreeForm(info.message);
    }
    // Walk meta — preserve well-known structural keys (level/timestamp/...).
    const reserved = new Set(['level', 'message', 'timestamp', 'service']);
    for (const [k, v] of Object.entries(info)) {
        if (reserved.has(k)) continue;
        (info as Record<string, unknown>)[k] = redactValue(k, v);
    }
    return info;
})();

const devFormat = combine(
    timestamp({ format: 'HH:mm:ss' }),
    errors({ stack: true }),
    redactSensitive,
    colorize(),
    printf(({ level, message, timestamp, tenantId, userId, requestId, ...meta }) => {
        const ctx = [
            tenantId ? `tenant:${tenantId}` : null,
            userId ? `user:${userId}` : null,
            requestId ? `req:${requestId}` : null,
        ].filter(Boolean).join(' ');

        const metaStr = Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
        return `${timestamp} ${level}: ${ctx ? `[${ctx}] ` : ''}${message}${metaStr}`;
    })
);

const prodFormat = combine(
    timestamp(),
    errors({ stack: true }),
    redactSensitive,
    json()
);

const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
    defaultMeta: { service: 'neryth-api' },
    format: process.env.NODE_ENV === 'production' ? prodFormat : devFormat,
    transports: [
        new winston.transports.Console(),
    ],
});

// Add file transport in production
if (process.env.NODE_ENV === 'production') {
    const logDir = process.env.LOG_DIR || './logs';
    
    logger.add(new winston.transports.File({
        filename: path.join(logDir, 'error.log'),
        level: 'error',
        maxsize: 10 * 1024 * 1024, // 10MB
        maxFiles: 30,
    }));

    logger.add(new winston.transports.File({
        filename: path.join(logDir, 'combined.log'),
        maxsize: 10 * 1024 * 1024, // 10MB
        maxFiles: 30,
    }));
}

/**
 * Creates a child logger with request context.
 * Use in route handlers: const log = createRequestLogger(req);
 */
export function createRequestLogger(req: { tenantId?: string; user?: { id: string; companyId: string } }, requestId?: string) {
    return logger.child({
        tenantId: req.tenantId || req.user?.companyId,
        userId: req.user?.id,
        requestId,
    });
}

export default logger;
