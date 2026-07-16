import type { Response } from 'express';
import { config } from '../config';

const REFRESH_COOKIE_PATH = '/api';
const LEGACY_REFRESH_COOKIE_PATH = '/api/auth';

function cookieDomainForHost(requestHostname?: string): string | undefined {
    const configuredDomain = config.cookieDomain.trim();
    if (!configuredDomain || !requestHostname) return undefined;
    const domain = configuredDomain.replace(/^\./, '').toLowerCase();
    const hostname = requestHostname.toLowerCase();
    return hostname === domain || hostname.endsWith(`.${domain}`)
        ? configuredDomain
        : undefined;
}

/**
 * Browser auth cookies may cross from the admin host to the tenant entry host
 * only when they are the same host or both are covered by the configured
 * platform cookie domain. This prevents returning a redirect whose shadow
 * cookie the destination can never receive.
 */
export function userAuthCookieCanReachHost(
    requestHostname: string | undefined,
    targetHostname: string,
): boolean {
    if (!requestHostname) return false;

    const source = requestHostname.toLowerCase();
    const target = targetHostname.toLowerCase();
    if (source === target) return true;

    const domain = config.cookieDomain.trim().replace(/^\./, '').toLowerCase();
    if (!domain) return false;

    const isCovered = (hostname: string) =>
        hostname === domain || hostname.endsWith(`.${domain}`);
    return isCovered(source) && isCovered(target);
}

function baseCookieOptions(requestHostname?: string) {
    return {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'strict' as const,
        // A platform-domain cookie may span app/admin tenant subdomains. A
        // verified customer domain must use a host-only cookie; browsers
        // correctly reject an unrelated configured Domain attribute.
        domain: cookieDomainForHost(requestHostname),
    };
}

export function clearUserAuthCookies(res: Response, requestHostname?: string): void {
    const options = baseCookieOptions(requestHostname);
    res.clearCookie('access_token', { ...options, path: '/' });
    res.clearCookie('refresh_token', { ...options, path: REFRESH_COOKIE_PATH });
    res.clearCookie('refresh_token', { ...options, path: LEGACY_REFRESH_COOKIE_PATH });
}

export function setUserAuthCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
    requestHostname?: string,
): void {
    const options = baseCookieOptions(requestHostname);
    res.clearCookie('refresh_token', { ...options, path: LEGACY_REFRESH_COOKIE_PATH });
    res.cookie('access_token', accessToken, {
        ...options,
        maxAge: 15 * 60 * 1000,
        path: '/',
    });
    res.cookie('refresh_token', refreshToken, {
        ...options,
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: REFRESH_COOKIE_PATH,
    });
}

/** A shadow session must never inherit the tenant user's refresh capability. */
export function setImpersonationAuthCookie(
    res: Response,
    accessToken: string,
    requestHostname?: string,
): void {
    clearUserAuthCookies(res, requestHostname);
    res.cookie('access_token', accessToken, {
        ...baseCookieOptions(requestHostname),
        maxAge: 15 * 60 * 1000,
        path: '/',
    });
}
