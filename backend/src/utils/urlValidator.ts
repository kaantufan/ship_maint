import { URL } from 'url';
import dns from 'dns';
import http from 'http';
import type { RequestOptions } from 'http';
import https from 'https';
import net from 'net';
import { promisify } from 'util';
import ipaddr from 'ipaddr.js';

const dnsResolve4 = promisify(dns.resolve4);
const dnsResolve6 = promisify(dns.resolve6);

const BLOCKED_HOSTNAMES = ['localhost', '0.0.0.0', '[::1]', '::1'];

/**
 * Webhook destinations must be globally routable unicast addresses. An
 * explicit allow decision is safer than maintaining a partial private-range
 * denylist: ipaddr.js also classifies documentation, benchmark, multicast,
 * reserved, CGNAT, NAT64, 6to4, Teredo, and IPv4-mapped address forms.
 */
function isNonPublicAddress(ip: string): boolean {
    try {
        return ipaddr.process(ip).range() !== 'unicast';
    } catch {
        return true;
    }
}

export interface UrlValidationResult {
    /** null if validation passed, otherwise error message */
    error: string | null;
    /** Resolved IPs (IPv4 + IPv6) — caller can pin one to mitigate DNS rebinding */
    resolvedIps?: string[];
}

export interface PublicUrlRequestOptions {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
}

export interface PublicUrlResponse {
    status: number;
}

function normalizeRemoteAddress(address: string | undefined): string {
    if (!address) return '';
    return address.toLowerCase().startsWith('::ffff:')
        ? address.slice('::ffff:'.length)
        : address;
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

    const hostname = parsedUrl.hostname.toLowerCase();

    // Block known private hostnames
    if (BLOCKED_HOSTNAMES.includes(hostname)) {
        return { error: 'URL must not point to localhost or internal addresses' };
    }

    // Direct IPv4 literal
    if (net.isIPv4(hostname)) {
        if (isNonPublicAddress(hostname)) {
            return { error: 'URL must not point to non-public or internal IP addresses' };
        }
        return { error: null, resolvedIps: [hostname] };
    }

    // Direct IPv6 literal (URL parser strips brackets, but supports both)
    const v6Literal = hostname.startsWith('[') && hostname.endsWith(']')
        ? hostname.slice(1, -1)
        : hostname;
    if (net.isIPv6(v6Literal)) {
        if (isNonPublicAddress(v6Literal)) {
            return { error: 'URL must not point to non-public or internal IPv6 addresses' };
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
        if (isNonPublicAddress(ip)) {
            return { error: 'URL resolves to a non-public or internal IPv4 address' };
        }
    }

    for (const ip of v6Addresses) {
        if (isNonPublicAddress(ip)) {
            return { error: 'URL resolves to a non-public or internal IPv6 address' };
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

/**
 * Perform a single outbound request to a previously untrusted public URL.
 *
 * The DNS result is validated and then pinned into the socket lookup so a
 * second, attacker-controlled DNS answer cannot redirect the connection to an
 * internal address. Redirects are deliberately rejected rather than followed;
 * every supported webhook endpoint must respond directly.
 */
export async function requestPublicUrl(
    url: string,
    options: PublicUrlRequestOptions,
): Promise<PublicUrlResponse> {
    const validation = await validatePublicUrlEx(url);
    if (validation.error) throw new Error(`URL validation failed: ${validation.error}`);

    const pinnedIp = validation.resolvedIps?.[0];
    const family = pinnedIp ? net.isIP(pinnedIp) : 0;
    if (!pinnedIp || (family !== 4 && family !== 6)) {
        throw new Error('URL validation did not produce a usable public address');
    }

    const parsedUrl = new URL(url);
    const request = parsedUrl.protocol === 'https:' ? https.request : http.request;
    const timeoutMs = options.timeoutMs ?? 10_000;

    return new Promise<PublicUrlResponse>((resolve, reject) => {
        let settled = false;
        let deadline: NodeJS.Timeout | undefined;
        const clearDeadline = () => {
            if (deadline) clearTimeout(deadline);
            deadline = undefined;
        };
        const fail = (error: Error) => {
            if (settled) return;
            settled = true;
            clearDeadline();
            reject(error);
        };
        const succeed = (response: PublicUrlResponse) => {
            if (settled) return;
            settled = true;
            clearDeadline();
            resolve(response);
        };

        const pinnedLookup: NonNullable<RequestOptions['lookup']> = (
            _hostname,
            lookupOptions,
            callback,
        ) => {
            if (lookupOptions.all === true) {
                callback(null, [{ address: pinnedIp, family }]);
                return;
            }
            callback(null, pinnedIp, family);
        };

        const req = request(parsedUrl, {
            method: options.method ?? 'POST',
            headers: options.headers,
            // Node may request either one address or an address list. Both
            // variants are pinned to the same already-vetted address.
            lookup: pinnedLookup,
        }, (response) => {
            response.resume();
            const remoteAddress = normalizeRemoteAddress(response.socket.remoteAddress);
            if (remoteAddress !== normalizeRemoteAddress(pinnedIp)) {
                response.destroy();
                fail(new Error('Connected peer did not match the validated public address'));
                return;
            }

            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) {
                response.destroy();
                fail(new Error('Redirect responses are not allowed for webhook requests'));
                return;
            }

            succeed({ status });
        });

        const abortForTimeout = () => {
            const error = new Error(`Timeout (${Math.ceil(timeoutMs / 1000)}s)`);
            req.destroy(error);
            fail(error);
        };
        // ClientRequest.setTimeout is only an inactivity timeout and can be
        // kept alive indefinitely by a slow-drip peer. Keep it as a stalled
        // socket guard, but enforce the public contract with an independent
        // total wall-clock deadline as well.
        req.setTimeout(timeoutMs, abortForTimeout);
        deadline = setTimeout(abortForTimeout, timeoutMs);
        req.once('error', (error) => fail(error));
        req.end(options.body);
    });
}
