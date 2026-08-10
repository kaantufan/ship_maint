import { createHash, createPrivateKey, sign } from 'crypto';

import type { MobilePushDeliveryIntent, MobilePushProviderAdapter } from './mobilePushService';
import {
    assertProviderPayloadSize,
    classifyTransportError,
    isMobilePushProviderError,
    MobilePushProviderError,
    parseProviderJson,
    parseRetryAfter,
    validateOpaqueMobilePushPayload,
    type MobilePushHttp2Transport,
    type MobilePushSecretResolver,
} from './mobilePushProviders';

export type ApnsMobilePushConfig = {
    origin: 'https://api.push.apple.com' | 'https://api.development.push.apple.com';
    teamId: string;
    keyId: string;
    bundleId: string;
    connectTimeoutMs: number;
    requestTimeoutMs: number;
};

type CachedProviderToken = { value: string; fingerprint: string; expiresAtMs: number };

const APNS_ORIGINS = new Set(['https://api.push.apple.com', 'https://api.development.push.apple.com']);
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/;

function base64urlJson(value: Record<string, unknown>): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function assertConfig(config: ApnsMobilePushConfig): void {
    if (!APNS_ORIGINS.has(config.origin)
        || !/^[A-Z0-9]{10}$/.test(config.teamId)
        || !/^[A-Z0-9]{10}$/.test(config.keyId)
        || !IDENTIFIER.test(config.bundleId) || config.bundleId.length > 255
        || !Number.isInteger(config.connectTimeoutMs) || config.connectTimeoutMs < 250 || config.connectTimeoutMs > 10_000
        || !Number.isInteger(config.requestTimeoutMs) || config.requestTimeoutMs < 250 || config.requestTimeoutMs > 30_000) {
        throw new MobilePushProviderError('MOBILE_PUSH_APNS_CONFIG_INVALID', 'NOT_READY', 'APNs provider configuration is invalid');
    }
}

function providerToken(privateKeyPem: string, config: ApnsMobilePushConfig, now: Date): { value: string; fingerprint: string } {
    try {
        const key = createPrivateKey(privateKeyPem);
        if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
            throw new Error('APNs key must be P-256');
        }
        const fingerprint = createHash('sha256')
            .update(privateKeyPem)
            .update(config.keyId)
            .update(config.teamId)
            .digest('base64url');
        const header = base64urlJson({ alg: 'ES256', kid: config.keyId });
        const payload = base64urlJson({ iss: config.teamId, iat: Math.floor(now.getTime() / 1_000) });
        const signingInput = `${header}.${payload}`;
        const signature = sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
        return { value: `${signingInput}.${signature}`, fingerprint };
    } catch (error) {
        if (isMobilePushProviderError(error)) throw error;
        throw new MobilePushProviderError('MOBILE_PUSH_APNS_CREDENTIAL_INVALID', 'NOT_READY', 'APNs provider credential is invalid');
    }
}

function apnsReason(body: string): string | undefined {
    const parsed = parseProviderJson(body);
    return typeof parsed?.reason === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(parsed.reason)
        ? parsed.reason
        : undefined;
}

function classifyResponse(status: number, headers: Record<string, string>, body: string, now: Date): never {
    const reason = apnsReason(body);
    if (status === 410 || (status === 400 && ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(reason ?? ''))) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_TOKEN_TERMINAL',
            'TERMINAL_TOKEN',
            'APNs token is no longer registered',
            { providerStatus: status },
        );
    }
    if (status === 429) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_RATE_LIMITED',
            'RETRYABLE',
            'APNs request was rate limited',
            { providerStatus: status, retryAfterMs: parseRetryAfter(headers['retry-after'], now) },
        );
    }
    if (status >= 500 && status <= 599) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_UNAVAILABLE',
            'RETRYABLE',
            'APNs provider is unavailable',
            { providerStatus: status, retryAfterMs: parseRetryAfter(headers['retry-after'], now) },
        );
    }
    if (status === 401 || status === 403) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_NOT_READY',
            'NOT_READY',
            'APNs authentication is not ready',
            { providerStatus: status },
        );
    }
    if (!reason) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
            'NOT_READY',
            'APNs returned a malformed response',
            { providerStatus: status },
        );
    }
    throw new MobilePushProviderError(
        'MOBILE_PUSH_PROVIDER_REJECTED',
        'PERMANENT',
        'APNs rejected the push request',
        { providerStatus: status },
    );
}

export function createApnsMobilePushAdapter(dependencies: {
    config: ApnsMobilePushConfig;
    secretResolver: MobilePushSecretResolver;
    transport: MobilePushHttp2Transport;
    now?: () => Date;
}): MobilePushProviderAdapter & { readonly platform: 'APNS' } {
    assertConfig(dependencies.config);
    const now = dependencies.now ?? (() => new Date());
    let cachedProviderToken: CachedProviderToken | undefined;

    return {
        platform: 'APNS',
        async send(intent: MobilePushDeliveryIntent) {
            const payload = validateOpaqueMobilePushPayload(intent.payload);
            let deviceToken: string;
            let privateKey: string;
            try {
                [deviceToken, privateKey] = await Promise.all([
                    dependencies.secretResolver.resolvePushToken(intent.tokenCiphertext, { platform: 'APNS', pushTokenId: intent.pushTokenId }),
                    dependencies.secretResolver.resolveProviderPrivateKey('APNS'),
                ]);
            } catch (error) {
                if (isMobilePushProviderError(error)) throw error;
                throw new MobilePushProviderError('MOBILE_PUSH_PROVIDER_NOT_READY', 'NOT_READY', 'APNs secrets are not ready');
            }
            if (!/^[a-fA-F0-9]{64}$/.test(deviceToken)) {
                throw new MobilePushProviderError('MOBILE_PUSH_TOKEN_TERMINAL', 'TERMINAL_TOKEN', 'APNs token is invalid');
            }

            const requestBody = JSON.stringify({ aps: { 'content-available': 1 }, neryth: payload });
            assertProviderPayloadSize(requestBody, 'APNs');
            const at = now();
            const generated = providerToken(privateKey, dependencies.config, at);
            if (!cachedProviderToken
                || cachedProviderToken.fingerprint !== generated.fingerprint
                || cachedProviderToken.expiresAtMs <= at.getTime()) {
                cachedProviderToken = {
                    value: generated.value,
                    fingerprint: generated.fingerprint,
                    expiresAtMs: at.getTime() + 50 * 60_000,
                };
            }

            let response;
            try {
                response = await dependencies.transport.request({
                    origin: dependencies.config.origin,
                    path: `/3/device/${deviceToken}`,
                    headers: {
                        authorization: `bearer ${cachedProviderToken.value}`,
                        'content-type': 'application/json',
                        'apns-topic': dependencies.config.bundleId,
                        'apns-push-type': 'background',
                        'apns-priority': '5',
                    },
                    body: requestBody,
                    connectTimeoutMs: dependencies.config.connectTimeoutMs,
                    requestTimeoutMs: dependencies.config.requestTimeoutMs,
                });
            } catch (error) {
                if (isMobilePushProviderError(error)) throw error;
                throw classifyTransportError(error, 'APNs', 'request');
            }

            if (response.status === 200) {
                const messageId = response.headers['apns-id'];
                if (typeof messageId === 'string' && /^[a-fA-F0-9-]{36}$/.test(messageId)) {
                    return { providerMessageId: messageId };
                }
                throw new MobilePushProviderError(
                    'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
                    'NOT_READY',
                    'APNs returned a malformed response',
                    { providerStatus: response.status },
                );
            }
            return classifyResponse(response.status, response.headers, response.body, at);
        },
    };
}
