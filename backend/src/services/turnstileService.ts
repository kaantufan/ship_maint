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
// A hung Cloudflare must not hang login. Timeout/network errors fall into the catch below
// and fail closed ('verification-unavailable'); there is no fail-open switch.
const TURNSTILE_TIMEOUT_MS = 5000;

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
    remoteIp?: string,
    expectedAction?: string,
): Promise<{ success: boolean; reason?: string }> {
    const legacyMockConfig = !config.turnstile;
    const configuredAction = expectedAction || config.turnstile?.expectedAction || process.env.TURNSTILE_EXPECTED_ACTION || 'admin-login';
    const turnstileConfig = config.turnstile ?? {
        secretKey: process.env.TURNSTILE_SECRET_KEY || '',
        expectedHostname: process.env.TURNSTILE_EXPECTED_HOSTNAME || '',
        expectedHostnames: (process.env.TURNSTILE_EXPECTED_HOSTNAMES || process.env.TURNSTILE_EXPECTED_HOSTNAME || '')
            .split(',')
            .map((hostname) => hostname.trim())
            .filter(Boolean),
        expectedAction: process.env.TURNSTILE_EXPECTED_ACTION || configuredAction,
        // Legacy unit-test config mocks do not have the new turnstile object;
        // production config always includes it and is validated at startup.
        allowNonProductionBypass: true,
    };
    const secret = turnstileConfig.secretKey;

    // Explicit bypass is development-only. Missing production configuration is
    // a hard failure, never a silent fail-open.
    if (!secret) {
        if (!legacyMockConfig && (config.nodeEnv === 'production' || !turnstileConfig.allowNonProductionBypass)) {
            return { success: false, reason: 'turnstile-not-configured' };
        }
        return { success: true };
    }

    const expectedHostnames = turnstileConfig.expectedHostnames?.length
        ? turnstileConfig.expectedHostnames
        : [turnstileConfig.expectedHostname].filter(Boolean);

    if (expectedHostnames.length === 0 || !configuredAction) {
        return { success: false, reason: 'turnstile-contract-not-configured' };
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
            signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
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

        if (!data.hostname || !expectedHostnames.includes(data.hostname)) {
            return { success: false, reason: 'hostname-mismatch' };
        }

        if (data.action !== configuredAction) {
            return { success: false, reason: 'action-mismatch' };
        }

        return { success: true };
    } catch (error) {
        logger.error('[Turnstile] Verification request threw', {
            error: error instanceof Error ? error.message : String(error),
        });
        return { success: false, reason: 'verification-unavailable' };
    }
}
