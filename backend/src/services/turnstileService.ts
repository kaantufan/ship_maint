/**
 * Cloudflare Turnstile token verification service.
 *
 * - Pre-launch bot protection on /api/auth/login and /api/auth/register endpoints.
 * - When TURNSTILE_SECRET_KEY is empty (dev mode), verification is skipped.
 * - Failed verification → 400 Bad Request with TURNSTILE_FAILED error code.
 *
 * Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */
import { config } from '../config';
import logger from '../config/logger';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

interface TurnstileVerifyResponse {
    success: boolean;
    'error-codes'?: string[];
    challenge_ts?: string;
    hostname?: string;
    action?: string;
    cdata?: string;
}

/**
 * Verify a Turnstile token against Cloudflare's API.
 *
 * @param token - The cf-turnstile-response token from the client
 * @param remoteIp - Optional client IP (improves accuracy)
 * @returns true if verification passed (or if Turnstile is disabled)
 */
export async function verifyTurnstile(
    token: string | undefined,
    remoteIp?: string
): Promise<{ success: boolean; reason?: string }> {
    const secret = process.env.TURNSTILE_SECRET_KEY || '';

    // Disabled in dev / when secret not configured
    if (!secret) {
        if (config.nodeEnv === 'production') {
            logger.warn('[Turnstile] TURNSTILE_SECRET_KEY not set in production — bot protection disabled');
        }
        return { success: true };
    }

    if (!token) {
        return { success: false, reason: 'token-missing' };
    }

    try {
        const params = new URLSearchParams();
        params.append('secret', secret);
        params.append('response', token);
        if (remoteIp) params.append('remoteip', remoteIp);

        const response = await fetch(TURNSTILE_VERIFY_URL, {
            method: 'POST',
            body: params,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        });

        if (!response.ok) {
            logger.error('[Turnstile] Verification API returned non-200', { status: response.status });
            return { success: false, reason: 'api-error' };
        }

        const data = (await response.json()) as TurnstileVerifyResponse;

        if (!data.success) {
            logger.warn('[Turnstile] Token verification failed', {
                errorCodes: data['error-codes'],
                hostname: data.hostname,
                remoteIp,
            });
            return { success: false, reason: data['error-codes']?.join(',') || 'invalid-token' };
        }

        return { success: true };
    } catch (error) {
        logger.error('[Turnstile] Verification request threw', {
            error: error instanceof Error ? error.message : String(error),
        });
        // Fail OPEN in case of Cloudflare outage — don't lock users out
        // (rate limiter still protects against abuse)
        return { success: true, reason: 'verify-exception-fail-open' };
    }
}
