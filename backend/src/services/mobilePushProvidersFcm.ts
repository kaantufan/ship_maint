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
    type MobilePushHttpTransport,
    type MobilePushSecretResolver,
} from './mobilePushProviders';

export type FcmMobilePushConfig = {
    origin: 'https://fcm.googleapis.com';
    tokenUri: 'https://oauth2.googleapis.com/token';
    projectId: string;
    clientEmail: string;
    packageName: string;
    requestTimeoutMs: number;
};

type AccessToken = { value: string; fingerprint: string; expiresAtMs: number };
type RefreshFlight = { fingerprint: string; promise: Promise<AccessToken> };

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SERVICE_ACCOUNT_EMAIL = /^[a-z0-9][a-z0-9._-]{0,62}@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;

function assertConfig(config: FcmMobilePushConfig): void {
    if (config.origin !== 'https://fcm.googleapis.com'
        || config.tokenUri !== 'https://oauth2.googleapis.com/token'
        || !PROJECT_ID.test(config.projectId)
        || !SERVICE_ACCOUNT_EMAIL.test(config.clientEmail)
        || !PACKAGE_NAME.test(config.packageName) || config.packageName.length > 255
        || !Number.isInteger(config.requestTimeoutMs) || config.requestTimeoutMs < 250 || config.requestTimeoutMs > 30_000) {
        throw new MobilePushProviderError('MOBILE_PUSH_FCM_CONFIG_INVALID', 'NOT_READY', 'FCM provider configuration is invalid');
    }
}

function base64urlJson(value: Record<string, unknown>): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function serviceAccountAssertion(privateKeyPem: string, config: FcmMobilePushConfig, now: Date): { value: string; fingerprint: string } {
    try {
        const key = createPrivateKey(privateKeyPem);
        if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
            throw new Error('FCM key must be RSA-2048 or stronger');
        }
        const fingerprint = createHash('sha256')
            .update(privateKeyPem)
            .update(config.clientEmail)
            .update(config.projectId)
            .digest('base64url');
        const issuedAt = Math.floor(now.getTime() / 1_000);
        const header = base64urlJson({ alg: 'RS256', typ: 'JWT' });
        const claims = base64urlJson({
            iss: config.clientEmail,
            scope: FCM_SCOPE,
            aud: config.tokenUri,
            iat: issuedAt,
            exp: issuedAt + 3_600,
        });
        const signingInput = `${header}.${claims}`;
        const signature = sign('RSA-SHA256', Buffer.from(signingInput), key).toString('base64url');
        return { value: `${signingInput}.${signature}`, fingerprint };
    } catch (error) {
        if (isMobilePushProviderError(error)) throw error;
        throw new MobilePushProviderError('MOBILE_PUSH_FCM_CREDENTIAL_INVALID', 'NOT_READY', 'FCM provider credential is invalid');
    }
}

function fcmErrorCode(body: string): string | undefined {
    const parsed = parseProviderJson(body);
    const error = parsed?.error;
    if (!error || typeof error !== 'object' || Array.isArray(error)) return undefined;
    const record = error as Record<string, unknown>;
    const details = Array.isArray(record.details) ? record.details : [];
    for (const detail of details) {
        if (!detail || typeof detail !== 'object' || Array.isArray(detail)) continue;
        const code = (detail as Record<string, unknown>).errorCode;
        if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)) return code;
    }
    return typeof record.status === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(record.status)
        ? record.status
        : undefined;
}

function classifyProviderResponse(
    status: number,
    headers: Record<string, string>,
    body: string,
    now: Date,
    phase: 'OAuth' | 'send',
): never {
    const errorCode = fcmErrorCode(body);
    if (phase === 'send' && ['UNREGISTERED', 'INVALID_ARGUMENT', 'SENDER_ID_MISMATCH'].includes(errorCode ?? '')) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_TOKEN_TERMINAL',
            'TERMINAL_TOKEN',
            'FCM token is no longer registered',
            { providerStatus: status },
        );
    }
    if (status === 429 || errorCode === 'QUOTA_EXCEEDED') {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_RATE_LIMITED',
            'RETRYABLE',
            `FCM ${phase} request was rate limited`,
            { providerStatus: status, retryAfterMs: parseRetryAfter(headers['retry-after'], now) },
        );
    }
    if ((status >= 500 && status <= 599) || ['UNAVAILABLE', 'INTERNAL'].includes(errorCode ?? '')) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_UNAVAILABLE',
            'RETRYABLE',
            `FCM ${phase} provider is unavailable`,
            { providerStatus: status, retryAfterMs: parseRetryAfter(headers['retry-after'], now) },
        );
    }
    if (status === 401 || status === 403 || errorCode === 'THIRD_PARTY_AUTH_ERROR') {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_NOT_READY',
            'NOT_READY',
            `FCM ${phase} authentication is not ready`,
            { providerStatus: status },
        );
    }
    if (!errorCode) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
            'NOT_READY',
            `FCM ${phase} returned a malformed response`,
            { providerStatus: status },
        );
    }
    throw new MobilePushProviderError(
        'MOBILE_PUSH_PROVIDER_REJECTED',
        'PERMANENT',
        `FCM ${phase} rejected the request`,
        { providerStatus: status },
    );
}

export function createFcmMobilePushAdapter(dependencies: {
    config: FcmMobilePushConfig;
    secretResolver: MobilePushSecretResolver;
    transport: MobilePushHttpTransport;
    now?: () => Date;
}): MobilePushProviderAdapter & { readonly platform: 'FCM' } {
    assertConfig(dependencies.config);
    const now = dependencies.now ?? (() => new Date());
    let cachedAccessToken: AccessToken | undefined;
    let refreshFlight: RefreshFlight | undefined;

    async function exchangeAccessToken(assertion: { value: string; fingerprint: string }, at: Date): Promise<AccessToken> {
        let response;
        try {
            response = await dependencies.transport.request({
                url: dependencies.config.tokenUri,
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                    assertion: assertion.value,
                }).toString(),
                timeoutMs: dependencies.config.requestTimeoutMs,
            });
        } catch (error) {
            if (isMobilePushProviderError(error)) throw error;
            throw classifyTransportError(error, 'FCM', 'OAuth request');
        }
        if (response.status !== 200) {
            return classifyProviderResponse(response.status, response.headers, response.body, at, 'OAuth');
        }
        const parsed = parseProviderJson(response.body);
        const value = parsed?.access_token;
        const tokenType = parsed?.token_type;
        const expiresIn = parsed?.expires_in;
        if (typeof value !== 'string' || value.length < 8 || value.length > 8_192 || /\s/.test(value)
            || tokenType !== 'Bearer' || typeof expiresIn !== 'number'
            || !Number.isInteger(expiresIn) || expiresIn < 120 || expiresIn > 3_600) {
            throw new MobilePushProviderError(
                'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
                'NOT_READY',
                'FCM OAuth returned a malformed response',
                { providerStatus: response.status },
            );
        }
        return {
            value,
            fingerprint: assertion.fingerprint,
            expiresAtMs: at.getTime() + expiresIn * 1_000,
        };
    }

    async function accessToken(privateKey: string, at: Date): Promise<AccessToken> {
        const assertion = serviceAccountAssertion(privateKey, dependencies.config, at);
        if (cachedAccessToken
            && cachedAccessToken.fingerprint === assertion.fingerprint
            && cachedAccessToken.expiresAtMs - 60_000 > at.getTime()) {
            return cachedAccessToken;
        }
        if (refreshFlight?.fingerprint === assertion.fingerprint) return refreshFlight.promise;

        const flight = {} as RefreshFlight;
        flight.fingerprint = assertion.fingerprint;
        flight.promise = exchangeAccessToken(assertion, at)
            .then((token) => {
                if (refreshFlight === flight) cachedAccessToken = token;
                return token;
            })
            .finally(() => {
                if (refreshFlight === flight) refreshFlight = undefined;
            });
        refreshFlight = flight;
        return flight.promise;
    }

    return {
        platform: 'FCM',
        async send(intent: MobilePushDeliveryIntent) {
            const payload = validateOpaqueMobilePushPayload(intent.payload);
            let registrationToken: string;
            let privateKey: string;
            try {
                [registrationToken, privateKey] = await Promise.all([
                    dependencies.secretResolver.resolvePushToken(intent.tokenCiphertext, { platform: 'FCM', pushTokenId: intent.pushTokenId }),
                    dependencies.secretResolver.resolveProviderPrivateKey('FCM'),
                ]);
            } catch (error) {
                if (isMobilePushProviderError(error)) throw error;
                throw new MobilePushProviderError('MOBILE_PUSH_PROVIDER_NOT_READY', 'NOT_READY', 'FCM secrets are not ready');
            }
            if (registrationToken.length < 32 || registrationToken.length > 4_096 || !/^[A-Za-z0-9_:.-]+$/.test(registrationToken)) {
                throw new MobilePushProviderError('MOBILE_PUSH_TOKEN_TERMINAL', 'TERMINAL_TOKEN', 'FCM token is invalid');
            }

            const at = now();
            const token = await accessToken(privateKey, at);
            const requestBody = JSON.stringify({
                message: {
                    token: registrationToken,
                    data: { neryth: JSON.stringify(payload) },
                    android: { restricted_package_name: dependencies.config.packageName, priority: 'normal' },
                },
            });
            assertProviderPayloadSize(requestBody, 'FCM');

            let response;
            try {
                response = await dependencies.transport.request({
                    url: `${dependencies.config.origin}/v1/projects/${dependencies.config.projectId}/messages:send`,
                    headers: { authorization: `Bearer ${token.value}`, 'content-type': 'application/json' },
                    body: requestBody,
                    timeoutMs: dependencies.config.requestTimeoutMs,
                });
            } catch (error) {
                if (isMobilePushProviderError(error)) throw error;
                throw classifyTransportError(error, 'FCM', 'send request');
            }

            if (response.status === 200) {
                const parsed = parseProviderJson(response.body);
                const name = parsed?.name;
                const expectedPrefix = `projects/${dependencies.config.projectId}/messages/`;
                if (typeof name === 'string' && name.startsWith(expectedPrefix)
                    && name.length > expectedPrefix.length && name.length <= 512 && !/\s/.test(name)) {
                    return { providerMessageId: name };
                }
                throw new MobilePushProviderError(
                    'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
                    'NOT_READY',
                    'FCM send returned a malformed response',
                    { providerStatus: response.status },
                );
            }
            if (response.status === 401 || response.status === 403) cachedAccessToken = undefined;
            return classifyProviderResponse(response.status, response.headers, response.body, at, 'send');
        },
    };
}
