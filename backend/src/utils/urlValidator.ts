import { URL } from 'url';
import dns from 'dns';
import net from 'net';
import { promisify } from 'util';

const dnsResolve4 = promisify(dns.resolve4);
const dnsResolve6 = promisify(dns.resolve6);

/**
 * Blocked IPv4 ranges for SSRF protection.
 * Prevents requests to internal/private networks and cloud metadata services.
 *
 * Hardened 12 May 2026 (P2-02, P3-07):
 *   - IPv6 resolution added (was IPv4-only — AAAA records could bypass)
 *   - CGNAT 100.64.0.0/10 added
 *   - validatePublicUrl now returns resolved IPs so callers can pin them
 *     (mitigates DNS rebinding TOCTOU on webhook delivery)
 */
const BLOCKED_V4_PREFIXES = [
    { prefix: '127.', description: 'loopback' },
    { prefix: '10.', description: 'private (10.0.0.0/8)' },
    { prefix: '0.', description: 'reserved (0.0.0.0/8)' },
    { prefix: '169.254.', description: 'link-local / cloud metadata' },
];

const BLOCKED_172_MIN = 16;
const BLOCKED_172_MAX = 31;

// P3-07 — Carrier-grade NAT (RFC 6598)
const BLOCKED_100_MIN = 64;
const BLOCKED_100_MAX = 127;

const BLOCKED_HOSTNAMES = ['localhost', '0.0.0.0', '[::1]', '::1'];

function isPrivateIPv4(ip: string): boolean {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true;
    // Check simple prefix-based ranges
    for (const range of BLOCKED_V4_PREFIXES) {
        if (ip.startsWith(range.prefix)) return true;
    }

    // 172.16.0.0/12
    if (ip.startsWith('172.')) {
        const second = parseInt(ip.split('.')[1], 10);
        if (second >= BLOCKED_172_MIN && second <= BLOCKED_172_MAX) return true;
    }

    // 192.168.0.0/16
    if (ip.startsWith('192.168.')) return true;

    // IETF protocol assignments, documentation and benchmarking networks are
    // non-public even though they are not RFC1918 private ranges.
    if (octets[0] === 192 && octets[1] === 0 && octets[2] <= 2) return true;
    if (octets[0] === 198 && (octets[1] === 18 || octets[1] === 19 || (octets[1] === 51 && octets[2] === 100))) return true;
    if (octets[0] === 203 && octets[1] === 0 && octets[2] === 113) return true;

    // Multicast, reserved and limited broadcast space.
    if (octets[0] >= 224) return true;

    // 100.64.0.0/10 (CGNAT, RFC 6598)
    if (ip.startsWith('100.')) {
        const second = parseInt(ip.split('.')[1], 10);
        if (second >= BLOCKED_100_MIN && second <= BLOCKED_100_MAX) return true;
    }

    return false;
}

/**
 * Check if an IPv6 address falls into a private/internal/reserved range.
 * Covers: ::1 (loopback), :: (unspecified), fc00::/7 (ULA), fe80::/10 (link-local),
 *         ::ffff:0:0/96 (IPv4-mapped — recursively checks the embedded v4),
 *         64:ff9b::/96 (well-known NAT64).
 */
function isPrivateIPv6(ip: string): boolean {
    const lower = ip.toLowerCase();

    // Loopback + unspecified
    if (lower === '::1' || lower === '::') return true;

    // Unique local fc00::/7 — first byte is fc or fd
    if (lower.startsWith('fc') || lower.startsWith('fd')) {
        // Make sure we're matching the address, not e.g. "fcoo" hex chars in random position
        // Real addresses start with `fcXX:` or `fdXX:`
        if (/^f[cd][0-9a-f]{2}:/.test(lower) || /^f[cd][0-9a-f]{2}$/.test(lower)) return true;
    }

    // Link-local fe80::/10 — first 10 bits are 1111111010
    // → 3rd nibble is 8, 9, a, or b → prefixes fe8, fe9, fea, feb
    if (/^fe[89ab][0-9a-f]?:/.test(lower) || /^fe[89ab][0-9a-f]?$/.test(lower)) return true;

    // IPv4-mapped IPv6 ::ffff:x.x.x.x or ::ffff:HHHH:HHHH
    if (lower.startsWith('::ffff:')) {
        const v4Part = lower.substring(7);
        // Dotted-quad form
        if (/^(\d{1,3}\.){3}\d{1,3}$/.test(v4Part)) {
            return isPrivateIPv4(v4Part);
        }
        // Hex pair form e.g. ::ffff:0102:0304 → 1.2.3.4
        const parts = v4Part.split(':');
        if (parts.length === 2 && /^[0-9a-f]{1,4}$/.test(parts[0]) && /^[0-9a-f]{1,4}$/.test(parts[1])) {
            const h1 = parseInt(parts[0].padStart(4, '0'), 16);
            const h2 = parseInt(parts[1].padStart(4, '0'), 16);
            const v4 = [
                (h1 >> 8) & 0xff,
                h1 & 0xff,
                (h2 >> 8) & 0xff,
                h2 & 0xff,
            ].join('.');
            return isPrivateIPv4(v4);
        }
    }

    // Well-known NAT64 prefix 64:ff9b::/96 — defensive
    if (lower.startsWith('64:ff9b:')) return true;

    // Multicast and documentation ranges are not public unicast targets.
    if (lower.startsWith('ff')) return true;
    if (/^2001:0?db8(?::|$)/.test(lower)) return true;

    return false;
}

export interface UrlValidationResult {
    /** null if validation passed, otherwise error message */
    error: string | null;
    /** Resolved IPs (IPv4 + IPv6) — caller can pin one to mitigate DNS rebinding */
    resolvedIps?: string[];
}

/**
 * Validates that a URL is publicly accessible (not pointing to internal services).
 * Resolves DNS for BOTH A and AAAA records to catch rebinding attacks via either family.
 *
 * Legacy callers that only need the error string can ignore `.resolvedIps`.
 * Defensive callers (webhook delivery) should pin one of the resolved IPs in the
 * actual outbound request to prevent a DNS rebinding TOCTOU window.
 */
export async function validatePublicUrlEx(url: string): Promise<UrlValidationResult> {
    let parsedUrl: URL;

    try {
        parsedUrl = new URL(url);
    } catch {
        return { error: 'Invalid URL format' };
    }

    if (!['https:', 'http:'].includes(parsedUrl.protocol)) {
        return { error: 'URL must use https or http protocol' };
    }
    if (parsedUrl.username || parsedUrl.password) {
        return { error: 'URL credentials are not allowed' };
    }

    const hostname = parsedUrl.hostname.toLowerCase();

    // Block known private hostnames
    if (BLOCKED_HOSTNAMES.includes(hostname)) {
        return { error: 'URL must not point to localhost or internal addresses' };
    }

    // Direct IPv4 literal
    if (net.isIPv4(hostname)) {
        if (isPrivateIPv4(hostname)) {
            return { error: 'URL must point to a public IPv4 address, not a private or special-use address' };
        }
        return { error: null, resolvedIps: [hostname] };
    }

    // Direct IPv6 literal (URL parser strips brackets, but supports both)
    const v6Literal = hostname.startsWith('[') && hostname.endsWith(']')
        ? hostname.slice(1, -1)
        : hostname;
    if (net.isIPv6(v6Literal)) {
        if (isPrivateIPv6(v6Literal)) {
            return { error: 'URL must point to a public IPv6 address, not an internal or special-use address' };
        }
        return { error: null, resolvedIps: [v6Literal] };
    }

    // Hostname — resolve both A and AAAA in parallel, treat resolution failure
    // for one family as "no records of that family" (not a hard error) since
    // many hostnames are IPv4-only or IPv6-only.
    let v4Addresses: string[] = [];
    let v6Addresses: string[] = [];

    try {
        v4Addresses = await dnsResolve4(hostname);
    } catch {
        // No A records — continue, maybe it has AAAA
    }

    try {
        v6Addresses = await dnsResolve6(hostname);
    } catch {
        // No AAAA records — continue
    }

    if (v4Addresses.length === 0 && v6Addresses.length === 0) {
        return { error: 'Unable to resolve URL hostname' };
    }

    for (const ip of v4Addresses) {
        if (isPrivateIPv4(ip)) {
            return { error: 'URL resolves to a private or internal IPv4 address' };
        }
    }

    for (const ip of v6Addresses) {
        if (isPrivateIPv6(ip)) {
            return { error: 'URL resolves to a private or internal IPv6 address' };
        }
    }

    return { error: null, resolvedIps: [...v4Addresses, ...v6Addresses] };
}

/**
 * Backward-compatible string-only variant — preserves the original API.
 * New callers should prefer `validatePublicUrlEx` to get the resolved IPs.
 */
export async function validatePublicUrl(url: string): Promise<string | null> {
    const result = await validatePublicUrlEx(url);
    return result.error;
}
