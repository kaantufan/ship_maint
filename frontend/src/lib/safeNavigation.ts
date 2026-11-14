const FORBIDDEN_PATH_SEGMENTS = new Set([
    'constructor',
    '__proto__',
    'prototype',
]);

const ENCODED_CONTROL_CHARACTER = /%(?:0[0-9a-f]|1[0-9a-f]|7f|c2%8[0-9a-f]|c2%9[0-9a-f])/iu;
const ENCODED_PATH_SEPARATOR = /%(?:2f|5c)/iu;
const PERCENT_TRIPLET = /%[0-9a-f]{2}/iu;

function browserOrigin(): string {
    return typeof window === 'undefined' ? 'https://neryth.invalid' : window.location.origin;
}

function hasControlCharacter(value: string): boolean {
    return [...value].some((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
    });
}

/**
 * Recursively decodes a navigation target for validation without changing the
 * canonical URL that is ultimately returned to the router.
 */
function decodeForValidation(
    value: string,
    rejectPathSeparators: boolean,
): string | null {
    let candidate = value;

    for (let depth = 0; depth <= value.length; depth += 1) {
        if (
            ENCODED_CONTROL_CHARACTER.test(candidate)
            || (rejectPathSeparators && ENCODED_PATH_SEPARATOR.test(candidate))
        ) {
            return null;
        }
        if (!candidate.includes('%')) return candidate;

        // A literal percent produced by decoding %25 is safe. A literal
        // percent supplied by the server is malformed and is rejected below.
        if (depth > 0 && !PERCENT_TRIPLET.test(candidate)) return candidate;

        let decoded: string;
        try {
            decoded = decodeURIComponent(candidate);
        } catch {
            return null;
        }

        if (decoded === candidate) return candidate;
        candidate = decoded;
    }

    return null;
}

function hasForbiddenPathSegment(pathname: string): boolean {
    return pathname
        .split('/')
        .filter(Boolean)
        .some((segment) => FORBIDDEN_PATH_SEGMENTS.has(segment.toLocaleLowerCase('en-US')));
}

/**
 * Converts a server-provided navigation value into a canonical same-origin
 * application path. Unsafe or malformed values fail closed with null.
 */
export function safeNavigationPath(value: unknown, origin = browserOrigin()): string | null {
    if (
        typeof value !== 'string'
        || !value.startsWith('/')
        || value.startsWith('//')
        || value.includes('\\')
        || hasControlCharacter(value)
    ) {
        return null;
    }

    const decodedValue = decodeForValidation(value, false);
    const rawPathname = value.split(/[?#]/u, 1)[0];
    const decodedPathname = decodeForValidation(rawPathname, true);
    if (
        decodedValue === null
        || decodedPathname === null
        || decodedPathname.startsWith('//')
        || decodedPathname.includes('\\')
        || hasControlCharacter(decodedValue)
    ) {
        return null;
    }

    let base: URL;
    let parsed: URL;
    try {
        base = new URL(origin);
        parsed = new URL(value, base.origin);
    } catch {
        return null;
    }

    if (
        parsed.origin !== base.origin
        || parsed.pathname.startsWith('//')
        || hasForbiddenPathSegment(decodedPathname)
        || hasForbiddenPathSegment(parsed.pathname)
    ) {
        return null;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/**
 * Returns a normalized absolute http(s) URL, or null for any other scheme or malformed input.
 * Use before rendering a user-supplied URL as a link; `new URL` strips embedded tabs/newlines,
 * so scheme-obfuscated values like "java\tscript:" are rejected as well.
 */
export function safeExternalUrl(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    try {
        const parsed = new URL(value.trim());
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
    } catch {
        return null;
    }
}
