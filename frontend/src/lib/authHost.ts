const SHARED_APPLICATION_HOST = 'app.neryth.com';
const ORGANIZATION_CODE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])$/;

export function isSharedApplicationHost(): boolean {
    if (typeof window === 'undefined') return false;
    const hostname = window.location.hostname.toLowerCase();
    return hostname === SHARED_APPLICATION_HOST
        || hostname === 'localhost'
        || hostname === '127.0.0.1'
        || hostname.startsWith('192.168.');
}

export function normalizeOrganizationCode(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isValidOrganizationCode(value: unknown): boolean {
    return ORGANIZATION_CODE_PATTERN.test(normalizeOrganizationCode(value));
}
