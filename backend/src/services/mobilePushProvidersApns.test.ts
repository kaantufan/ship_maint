import { generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { describe, expect, it, vi } from 'vitest';

import { createApnsMobilePushAdapter } from './mobilePushProvidersApns';
import { MobilePushProviderError, type MobilePushHttp2Transport, type MobilePushSecretResolver } from './mobilePushProviders';

const intent = {
    companyId: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    pushTokenId: 'push-1',
    tokenCiphertext: 'v1.encrypted',
    payload: {
        protocolVersion: 2,
        eventId: '33333333-3333-4333-8333-333333333333',
        eventType: 'RECORD_CHANGED' as const,
        deepLinkHint: { target: 'WORK_ORDER' as const, recordId: '44444444-4444-4444-8444-444444444444' },
    },
};

function ecPrivateKey(): string {
    return generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

function fixture(response: { status: number; headers?: Record<string, string>; body?: string } = {
    status: 200,
    headers: { 'apns-id': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    body: '',
}) {
    let key = ecPrivateKey();
    const signer = vi.fn((input: Buffer, signingKey: KeyObject) => sign(
        'sha256',
        input,
        { key: signingKey, dsaEncoding: 'ieee-p1363' },
    ));
    const secretResolver: MobilePushSecretResolver = {
        resolvePushToken: vi.fn().mockResolvedValue('ab'.repeat(32)),
        resolveProviderPrivateKey: vi.fn(async () => key),
    };
    const request = vi.fn().mockResolvedValue({ headers: {}, body: '', ...response });
    const transport: MobilePushHttp2Transport = { request };
    const adapter = createApnsMobilePushAdapter({
        config: {
            origin: 'https://api.push.apple.com',
            teamId: 'TEAMID1234',
            keyId: 'KEYID12345',
            bundleId: 'com.neryth.mobile',
            connectTimeoutMs: 1_000,
            requestTimeoutMs: 2_000,
        },
        secretResolver,
        transport,
        now: () => new Date('2026-08-10T12:00:00.000Z'),
        signer,
    });
    return {
        adapter,
        request,
        secretResolver,
        signer,
        rotateKey: () => { key = ecPrivateKey(); },
        replaceKey: (value: string) => { key = value; },
    };
}

function decodeJwtPart(value: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('APNs mobile push adapter', () => {
    it('rejects unsafe configuration before resolving any credential', () => {
        expect(() => createApnsMobilePushAdapter({
            config: {
                origin: 'https://api.push.apple.com.evil.test' as 'https://api.push.apple.com',
                teamId: 'short',
                keyId: 'KEYID12345',
                bundleId: 'com.neryth.mobile',
                connectTimeoutMs: 1_000,
                requestTimeoutMs: 2_000,
            },
            secretResolver: {
                resolvePushToken: vi.fn(),
                resolveProviderPrivateKey: vi.fn(),
            },
            transport: { request: vi.fn() },
        })).toThrowError(expect.objectContaining({
            code: 'MOBILE_PUSH_APNS_CONFIG_INVALID',
            disposition: 'NOT_READY',
        }));
    });

    it('sends a generic visible alert plus the opaque payload with ES256 token auth', async () => {
        const { adapter, request } = fixture();

        await expect(adapter.send(intent)).resolves.toEqual({ providerMessageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
        expect(request).toHaveBeenCalledOnce();
        const outbound = request.mock.calls[0][0];
        expect(outbound).toMatchObject({
            origin: 'https://api.push.apple.com',
            path: `/3/device/${'ab'.repeat(32)}`,
            connectTimeoutMs: 1_000,
            requestTimeoutMs: 2_000,
            headers: {
                'apns-topic': 'com.neryth.mobile',
                'apns-push-type': 'alert',
                'apns-priority': '10',
            },
        });
        const body = JSON.parse(outbound.body);
        expect(body).toEqual({
            aps: { alert: { title: 'Neryth CMMS', body: 'You have a new work update.' }, sound: 'default' },
            body: { neryth: intent.payload },
        });
        expect(JSON.stringify(body)).not.toMatch(/person|facility|defect|cost|maintenance/i);
        const jwt = outbound.headers.authorization.replace('bearer ', '').split('.');
        expect(decodeJwtPart(jwt[0])).toEqual({ alg: 'ES256', kid: 'KEYID12345' });
        expect(decodeJwtPart(jwt[1])).toEqual({ iss: 'TEAMID1234', iat: 1786363200 });
        expect(Buffer.from(jwt[2], 'base64url')).toHaveLength(64);
    });

    it.each([
        [410, 'Unregistered'],
        [400, 'BadDeviceToken'],
        [400, 'DeviceTokenNotForTopic'],
    ])('classifies APNs %s/%s as a terminal token rejection', async (status, reason) => {
        const { adapter } = fixture({ status, body: JSON.stringify({ reason }) });
        await expect(adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_TOKEN_TERMINAL',
            disposition: 'TERMINAL_TOKEN',
        });
    });

    it('honors Retry-After for 429 and classifies 5xx and transport timeout as retryable', async () => {
        const limited = fixture({ status: 429, headers: { 'retry-after': '12' }, body: JSON.stringify({ reason: 'TooManyRequests' }) });
        await expect(limited.adapter.send(intent)).rejects.toMatchObject({ disposition: 'RETRYABLE', retryAfterMs: 12_000 });

        const unavailable = fixture({ status: 503, body: JSON.stringify({ reason: 'ServiceUnavailable' }) });
        await expect(unavailable.adapter.send(intent)).rejects.toMatchObject({ disposition: 'RETRYABLE' });

        const timedOut = fixture();
        timedOut.request.mockRejectedValueOnce(Object.assign(new Error('socket included a token=user@example.test'), { code: 'MOBILE_PUSH_TIMEOUT' }));
        await expect(timedOut.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_PROVIDER_TIMEOUT',
            disposition: 'RETRYABLE',
            message: 'APNs request timed out',
        });
    });

    it.each([401, 403])('classifies APNs auth status %s as hard not-ready', async (status) => {
        const { adapter } = fixture({ status, body: JSON.stringify({ reason: 'InvalidProviderToken' }) });
        await expect(adapter.send(intent)).rejects.toMatchObject({ disposition: 'NOT_READY' });
    });

    it('fails closed on malformed success, PII payloads, oversize payloads, and invalid device tokens', async () => {
        const malformed = fixture({ status: 200, body: '' });
        await expect(malformed.adapter.send(intent)).rejects.toMatchObject({ disposition: 'NOT_READY' });

        const invalidPayload = fixture();
        await expect(invalidPayload.adapter.send({ ...intent, payload: { ...intent.payload, personName: 'Crew' } as typeof intent.payload }))
            .rejects.toMatchObject({ code: 'MOBILE_PUSH_PAYLOAD_INVALID', disposition: 'PERMANENT' });
        expect(invalidPayload.request).not.toHaveBeenCalled();

        const oversized = fixture();
        await expect(oversized.adapter.send({ ...intent, payload: { ...intent.payload, eventId: 'x'.repeat(5_000) } }))
            .rejects.toMatchObject({ code: 'MOBILE_PUSH_PAYLOAD_INVALID', disposition: 'PERMANENT' });
        expect(oversized.request).not.toHaveBeenCalled();

        const badToken = fixture();
        vi.mocked(badToken.secretResolver.resolvePushToken).mockResolvedValueOnce('https://metadata.internal/token');
        await expect(badToken.adapter.send(intent)).rejects.toMatchObject({ disposition: 'TERMINAL_TOKEN' });
        expect(badToken.request).not.toHaveBeenCalled();
    });

    it('reuses provider JWTs within the safe window and invalidates them on private-key rotation', async () => {
        const state = fixture();
        await state.adapter.send(intent);
        expect(state.signer).toHaveBeenCalledOnce();
        await state.adapter.send(intent);
        const first = state.request.mock.calls[0][0].headers.authorization;
        expect(state.request.mock.calls[1][0].headers.authorization).toBe(first);
        expect(state.signer).toHaveBeenCalledOnce();

        state.rotateKey();
        await state.adapter.send(intent);
        expect(state.request.mock.calls[2][0].headers.authorization).not.toBe(first);
        expect(state.signer).toHaveBeenCalledTimes(2);
    });

    it('validates the provider key before invoking an injected signer', async () => {
        const state = fixture();
        const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
            .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        state.replaceKey(rsaKey);

        await expect(state.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_APNS_CREDENTIAL_INVALID',
            disposition: 'NOT_READY',
        });
        expect(state.signer).not.toHaveBeenCalled();
        expect(state.request).not.toHaveBeenCalled();
    });

    it('sanitizes secret resolution and signing failures while preserving canonical provider errors', async () => {
        const missing = fixture();
        vi.mocked(missing.secretResolver.resolveProviderPrivateKey).mockRejectedValueOnce(new Error('vault secret leaked'));
        await expect(missing.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_PROVIDER_NOT_READY',
            disposition: 'NOT_READY',
            message: 'APNs secrets are not ready',
        });

        const canonical = fixture();
        vi.mocked(canonical.secretResolver.resolvePushToken).mockRejectedValueOnce(
            new MobilePushProviderError('MOBILE_PUSH_TOKEN_KEY_NOT_READY', 'NOT_READY', 'key unavailable'),
        );
        await expect(canonical.adapter.send(intent)).rejects.toMatchObject({ code: 'MOBILE_PUSH_TOKEN_KEY_NOT_READY' });

        const invalidSignature = fixture();
        invalidSignature.signer.mockReturnValueOnce(Buffer.alloc(8));
        await expect(invalidSignature.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_APNS_CREDENTIAL_INVALID',
            disposition: 'NOT_READY',
        });
        expect(invalidSignature.request).not.toHaveBeenCalled();
    });

    it('rejects malformed and permanent provider responses without leaking their bodies', async () => {
        const malformed = fixture({ status: 400, body: '{"reason":"bad reason with spaces","secret":"credential"}' });
        await expect(malformed.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
            disposition: 'NOT_READY',
            providerStatus: 400,
        });

        const rejected = fixture({ status: 400, body: JSON.stringify({ reason: 'PayloadEmpty' }) });
        await expect(rejected.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_PROVIDER_REJECTED',
            disposition: 'PERMANENT',
            providerStatus: 400,
        });
    });
});
