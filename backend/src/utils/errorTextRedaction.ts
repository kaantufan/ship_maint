/**
 * Redaction of untrusted error text (URLs, exception messages, stacks, user agents).
 * errorTracker applies it before a row is written; the operator error view applies it
 * again on read, as defense in depth for rows written before write-time redaction.
 */

/** Query parameter names whose values must never be persisted. */
const SENSITIVE_QUERY_PARAM = /^(token|code|access_token|refresh_token|id_token|reset_token|verification_token|verify_token|otp|secret|password|signature|sig|key|api_key|apikey|state)$/i;

/** Redact token-like query parameter values from a URL or path string. */
export function redactSensitiveQueryParams(value: string): string {
    const queryStart = value.indexOf('?');
    if (queryStart === -1) return value;
    const hashStart = value.indexOf('#', queryStart);
    const head = value.slice(0, queryStart);
    const query = value.slice(queryStart + 1, hashStart === -1 ? undefined : hashStart);
    const hash = hashStart === -1 ? '' : value.slice(hashStart);
    const redacted = query.split('&').map((pair) => {
        const eq = pair.indexOf('=');
        const rawName = eq === -1 ? pair : pair.slice(0, eq);
        let name = rawName;
        try { name = decodeURIComponent(rawName.replace(/\+/g, ' ')); } catch { /* keep raw */ }
        return eq !== -1 && SENSITIVE_QUERY_PARAM.test(name) ? `${rawName}=[REDACTED]` : pair;
    }).join('&');
    return `${head}?${redacted}${hash}`;
}

// C0/C1 controls except tab and newline, and bidi overrides/isolates that could reorder text on screen.
// eslint-disable-next-line no-control-regex -- matching control characters is the point of this pattern
const CONTROL_AND_BIDI =/[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g;
const URL_WITH_QUERY = /[^\s"'()<>]+\?[^\s"'()<>]+/g;
// Broader than the ingest list: any parameter whose name contains a secret-like word (camelCase, &amp; split), or is pass/pwd.
// Name tested in the replacer (SECRET_PARAM_NAME), for the same backtracking reason as SECRET_PAIR.
const SECRET_PARAM = /([?&;])([^=&#\s"'()<>?;]{1,64})=([^&#\s"'()<>]*)/g;
const SECRET_PARAM_NAME = /token|secret|passw|pwd|jwt|sig|key|code|session|auth|^pass$/i;
// key: value / "key": "value" / key=value pairs (JSON, headers, Prisma's argument dump in err.message).
// The key test lives in SECRET_KEY: a key alternation inside this pattern backtracks catastrophically on "tokentoken...".
// An unquoted value may not START with a quote or bracket, so "body: {"password":"x"}" is redacted at the inner
// pair, but it may contain quotes (password=hun"ter2); a quoted value may run to the end of a cut text.
const SECRET_PAIR = /(?<![A-Za-z0-9_-])(["']?)([A-Za-z0-9_-]{1,64})\1(\s*[:=]\s*)(\[REDACTED\]|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,;}&)\]"'{[][^\s,;}&)\]]*)/gi;
const SECRET_KEY = /token|secret|passw|pwd|jwt|apikey|api_key|session|cookie|authorization|credential|hash/i;
const AUTH_SCHEME =/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;
// Long opaque path segments (reset or invitation tokens); UUIDs stay, they are ids.
const OPAQUE_SEGMENT = /\/([A-Za-z0-9_-]{32,})(?=[/?#\s"'()<>]|$)/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Any fragment attached to a URL or path (impersonation handoff uses #code=); "issue #42" after a space stays.
const URL_FRAGMENT = /([^\s#"'()<>])#[^\s"'()<>]+/g;
// @, %40, %2540, fullwidth ＠ and &#64;/&#x40; forms; IDN and dotless (localhost) domains; domain needs a letter so "react@18.3.1" stays.
const EMAIL = /[\p{L}\p{N}._%+-]+(?:@|%40|%2540|＠|&#64;|&#x40;)[\p{L}\p{N}-]*\p{L}[\p{L}\p{N}.-]*/giu;

/** Strip control/bidi characters, redact secrets and e-mail addresses, truncate. */
export function sanitizeErrorText(value: unknown, max: number): string | null {
    if (value === null || value === undefined || value === '') return null;
    // Only what can be shown is scanned (plus a margin so a secret cut at the edge is still caught): bounds regex cost.
    const text = String(value).slice(0, max + 512)
        .replace(CONTROL_AND_BIDI, '')
        .replace(URL_WITH_QUERY, (url) => redactSensitiveQueryParams(url))
        .replace(SECRET_PARAM, (match, lead: string, name: string) => (SECRET_PARAM_NAME.test(name) ? `${lead}${name}=[REDACTED]` : match))
        // Before key/value pairs, so "Authorization: Bearer x" loses the credential, not just the word "Bearer".
        .replace(AUTH_SCHEME, '$1 [REDACTED]')
        .replace(SECRET_PAIR, (_match, quote: string, key: string, separator: string, secret: string) => {
            if (secret === '[REDACTED]' || !SECRET_KEY.test(key)) return _match;
            const wrap = secret.startsWith('"') ? '"' : secret.startsWith("'") ? "'" : '';
            return `${quote}${key}${quote}${separator}${wrap}[REDACTED]${wrap}`;
        })
        .replace(JWT, '[REDACTED]')
        .replace(OPAQUE_SEGMENT, (segment, value: string) => (UUID.test(value) ? segment : '/[REDACTED]'))
        // E-mail before fragments, so "&#64;" is read as an address, not as a fragment.
        .replace(EMAIL, '[email]')
        .replace(URL_FRAGMENT, '$1#[REDACTED]');
    if (!text) return null;
    return text.length > max ? `${text.slice(0, max)}…` : text;
}
