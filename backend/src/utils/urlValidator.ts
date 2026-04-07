import { URL } from 'url';
import dns from 'dns';
import { promisify } from 'util';

const dnsResolve = promisify(dns.resolve4);

/**
 * Blocked IP ranges for SSRF protection.
 * Prevents requests to internal/private networks and cloud metadata services.
 */
const BLOCKED_RANGES = [
    { prefix: '127.', description: 'loopback' },
    { prefix: '10.', description: 'private (10.x)' },
    { prefix: '0.', description: 'reserved' },
    { prefix: '169.254.', description: 'link-local / cloud metadata' },
];

const BLOCKED_172_MIN = 16;
const BLOCKED_172_MAX = 31;

const BLOCKED_HOSTNAMES = ['localhost', '0.0.0.0', '[::1]'];

function isPrivateIP(ip: string): boolean {
    // Check simple prefix-based ranges
    for (const range of BLOCKED_RANGES) {
        if (ip.startsWith(range.prefix)) return true;
    }

    // Check 172.16.0.0/12
    if (ip.startsWith('172.')) {
        const second = parseInt(ip.split('.')[1], 10);
        if (second >= BLOCKED_172_MIN && second <= BLOCKED_172_MAX) return true;
    }

    // Check 192.168.0.0/16
    if (ip.startsWith('192.168.')) return true;

    return false;
}

/**
 * Validates that a URL is publicly accessible (not pointing to internal services).
 * Resolves DNS to catch rebinding attacks with private IPs.
 *
 * @returns null if valid, error message string if invalid
 */
export async function validatePublicUrl(url: string): Promise<string | null> {
    let parsedUrl: URL;

    try {
        parsedUrl = new URL(url);
    } catch {
        return 'Invalid URL format';
    }

    if (!['https:', 'http:'].includes(parsedUrl.protocol)) {
        return 'URL must use https or http protocol';
    }

    const hostname = parsedUrl.hostname.toLowerCase();

    // Block known private hostnames
    if (BLOCKED_HOSTNAMES.includes(hostname)) {
        return 'URL must not point to localhost or internal addresses';
    }

    // If hostname is already an IP, check it directly
    const ipPattern = /^(\d{1,3}\.){3}\d{1,3}$/;
    if (ipPattern.test(hostname)) {
        if (isPrivateIP(hostname)) {
            return 'URL must not point to private or internal IP addresses';
        }
        return null;
    }

    // Resolve DNS and check resolved IPs
    try {
        const addresses = await dnsResolve(hostname);
        for (const ip of addresses) {
            if (isPrivateIP(ip)) {
                return 'URL resolves to a private or internal IP address';
            }
        }
    } catch {
        return 'Unable to resolve URL hostname';
    }

    return null;
}
