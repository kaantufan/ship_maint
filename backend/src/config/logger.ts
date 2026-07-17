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
const SENSITIVE_EXACT_KEYS = new Set([
    'credential',
    'credentials',
    'passcode',
    'pin',
    'privatekey',
    'recoverycode',
]);
const PII_KEY_PATTERN = /(email|phone|mobile|tel|address|ipaddress|ip[-_]?address)/i;
// Catches plain emails inside any string field (including templated messages)
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const BEARER_REGEX = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const BASIC_AUTH_REGEX = /\b(Basic\s+)[A-Za-z0-9+/=]+/gi;
const DIGEST_AUTH_REGEX = /\b(Digest\s+)(?:[A-Za-z][A-Za-z0-9_*-]*\s*=\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,\s]+)\s*,?\s*)+/gi;
const JWT_REGEX = /\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g;
const PROVIDER_CREDENTIAL_REGEX = /\b(?:sk|rk|pk|appl|secret)[_-][A-Za-z0-9_-]{16,}\b/gi;
const SENSITIVE_ASSIGNMENT_REGEX = /(["']?)((?:proxy[-_]?authorization|authorization|api[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|password|passwd|pwd|jwt|mfa|totp|otp|pin|passcode|session[-_]?id|set[-_]?cookie|cookie|credential))\1(\s*)(=|:)(\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^&;\s}]+)/gi;
const URL_CREDENTIAL_REGEX = /(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s/]+(@)/gi;
const PRIVATE_KEY_BLOCK_REGEX = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g;

function maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!domain) return '[email]';
    const lead = local.slice(0, 2);
    return `${lead}***@${domain}`;
}

function jsonFragmentEnd(value: string, start: number): number | null {
    const stack: string[] = [];
    let quote = '';
    let escaped = false;
    for (let index = start; index < value.length; index += 1) {
        const character = value[index];
        if (quote) {
            if (escaped) escaped = false;
            else if (character === '\\') escaped = true;
            else if (character === quote) quote = '';
            continue;
        }
        if (character === '"' || character === "'") {
            quote = character;
            continue;
        }
        if (character === '{' || character === '[') stack.push(character);
        else if (character === '}' || character === ']') {
            const opening = stack.pop();
            if ((opening === '{' && character !== '}') || (opening === '[' && character !== ']')) return null;
            if (stack.length === 0) return index;
        }
    }
    return null;
}

function redactEmbeddedJson(value: string): string {
    let output = '';
    for (let index = 0; index < value.length;) {
        if (value[index] !== '{' && value[index] !== '[') {
            output += value[index];
            index += 1;
            continue;
        }
        const end = jsonFragmentEnd(value, index);
        if (end === null) {
            output += value[index];
            index += 1;
            continue;
        }
        const fragment = value.slice(index, end + 1);
        try {
            const parsed = JSON.parse(fragment) as unknown;
            if (parsed !== null && typeof parsed === 'object') {
                output += JSON.stringify(redactValue('', parsed));
                index = end + 1;
                continue;
            }
        } catch {
            // Non-JSON braces are ordinary diagnostic text.
        }
        output += value[index];
        index += 1;
    }
    return output;
}

function redactSerializedJsonStrings(value: string): string {
    let output = '';
    for (let index = 0; index < value.length;) {
        if (value[index] !== '"') {
            output += value[index];
            index += 1;
            continue;
        }

        let end = index + 1;
        let escaped = false;
        for (; end < value.length; end += 1) {
            const character = value[end];
            if (escaped) escaped = false;
            else if (character === '\\') escaped = true;
            else if (character === '"') break;
        }
        if (end >= value.length) {
            output += value.slice(index);
            break;
        }

        const quoted = value.slice(index, end + 1);
        try {
            const decoded = JSON.parse(quoted) as unknown;
            if (typeof decoded === 'string' && (decoded.trimStart().startsWith('{') || decoded.trimStart().startsWith('['))) {
                const parsed = JSON.parse(decoded) as unknown;
                if (parsed !== null && typeof parsed === 'object') {
                    output += JSON.stringify(JSON.stringify(redactValue('', parsed)));
                    index = end + 1;
                    continue;
                }
            }
        } catch {
            // Ordinary quoted diagnostic text is handled by the free-form rules.
        }
        output += quoted;
        index = end + 1;
    }
    return output;
}

export function redactFreeForm(value: string): string {
    return redactEmbeddedJson(redactSerializedJsonStrings(value))
        .replace(PRIVATE_KEY_BLOCK_REGEX, '[redacted-private-key]')
        .replace(BEARER_REGEX, '$1[redacted]')
        .replace(BASIC_AUTH_REGEX, '$1[redacted]')
        .replace(DIGEST_AUTH_REGEX, '$1[redacted]')
        .replace(JWT_REGEX, '[redacted-jwt]')
        .replace(PROVIDER_CREDENTIAL_REGEX, '[redacted-credential]')
        .replace(
            SENSITIVE_ASSIGNMENT_REGEX,
            (_match, quote: string, key: string, whitespaceBefore: string, separator: string, whitespaceAfter: string, rawValue: string) => {
                const unquotedValue = rawValue.replace(/^(["'])(.*)\1$/, '$2');
                if (
                    /authorization/i.test(key)
                    && /^(?:Basic|Bearer|Digest)(?:\s+\[redacted\])?$/i.test(unquotedValue)
                ) {
                    return `${quote}${key}${quote}${whitespaceBefore}${separator}${whitespaceAfter}${rawValue}`;
                }
                const valueQuote = rawValue.startsWith('"') || rawValue.startsWith("'")
                    ? rawValue[0]
                    : '';
                const replacement = valueQuote ? `${valueQuote}[redacted]${valueQuote}` : '[redacted]';
                return `${quote}${key}${quote}${whitespaceBefore}${separator}${whitespaceAfter}${replacement}`;
            },
        )
        .replace(URL_CREDENTIAL_REGEX, '$1[redacted]$2')
        .replace(EMAIL_REGEX, email => maskEmail(email));
}

function redactValue(key: string, value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
    if (value == null) return value;
    const normalizedKey = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_EXACT_KEYS.has(normalizedKey)) return '[redacted]';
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
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Error) {
        return {
            name: redactFreeForm(value.name),
            message: redactFreeForm(value.message),
            ...(value.stack ? { stack: redactFreeForm(value.stack) } : {}),
        };
    }
    if (Buffer.isBuffer(value)) return `[binary:${value.byteLength}]`;
    if (ArrayBuffer.isView(value)) return `[binary:${value.byteLength}]`;
    if (value instanceof ArrayBuffer) return `[binary:${value.byteLength}]`;
    if (value instanceof Map || value instanceof Set) return `[${value.constructor.name.toLowerCase()}:${value.size}]`;
    if (Array.isArray(value)) {
        if (seen.has(value)) return '[circular]';
        seen.add(value);
        const output = value.map((v, i) => redactValue(String(i), v, seen));
        seen.delete(value);
        return output;
    }
    if (typeof value === 'object') return redactObject(value as Record<string, unknown>, seen);
    return value;
}

function redactObject(obj: Record<string, unknown>, seen: WeakSet<object> = new WeakSet()): Record<string, unknown> | string {
    if (seen.has(obj)) return '[circular]';
    seen.add(obj);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
        out[k] = redactValue(k, v, seen);
    }
    seen.delete(obj);
    return out;
}

export const securityRedactionFormat = winston.format((info: Logform.TransformableInfo) => {
    // The `message` field can be a string or an object — handle both.
    if (typeof info.message === 'string') {
        info.message = redactFreeForm(info.message);
    } else {
        info.message = redactValue('message', info.message);
    }
    // `level` and `message` are Winston's routing primitives. Every other
    // enumerable field, including service/timestamp supplied by a caller, is
    // metadata and must pass through the same scrubber.
    const reserved = new Set(['level', 'message']);
    for (const [k, v] of Object.entries(info)) {
        if (reserved.has(k)) continue;
        (info as Record<string, unknown>)[k] = redactValue(k, v);
    }
    return info;
})();

const devFormat = combine(
    timestamp({ format: 'HH:mm:ss' }),
    errors({ stack: true }),
    securityRedactionFormat,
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
    securityRedactionFormat,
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
