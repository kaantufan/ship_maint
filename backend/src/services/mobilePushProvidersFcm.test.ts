import { generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { describe, expect, it, vi } from 'vitest';

import { createFcmMobilePushAdapter } from './mobilePushProvidersFcm';
import { type MobilePushHttpTransport, type MobilePushSecretResolver } from './mobilePushProviders';

type MobilePushHttpRequest = Parameters<MobilePushHttpTransport['request']>[0];

const intent = {
    companyId: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    pushTokenId: 'push-1',
    tokenCiphertext: 'v1.encrypted',
    payload: {
        protocolVersion: 2,
        eventId: '33333333-3333-4333-8333-333333333333',
        eventType: 'RECORD_CHANGED' as const,
        deepLinkHint: { target: 'INBOX' as const },
    },
};

const FCM_ERROR_DETAIL_TYPE = 'type.googleapis.com/google.firebase.fcm.v1.FcmError';

function providerError(status: number, rpcStatus: string, errorCode: string, details?: unknown[]): string {
    return JSON.stringify({
        error: {
            code: status,
            status: rpcStatus,
            details: details ?? [{ '@type': FCM_ERROR_DETAIL_TYPE, errorCode }],
        },
    });
}

function rsaPrivateKey(): string {
    return generateKeyPairSync('rsa', { modulusLength: 2048 })
        .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

function fixture() {
    let key = rsaPrivateKey();
    const signer = vi.fn((input: Buffer, signingKey: KeyObject) => sign('RSA-SHA256', input, signingKey));
    const secretResolver: MobilePushSecretResolver = {
        resolvePushToken: vi.fn().mockResolvedValue('fcm-registration-token-value-1234567890'),
        resolveProviderPrivateKey: vi.fn(async () => key),
    };
    const request = vi.fn(async (input: MobilePushHttpRequest) => input.url === 'https://oauth2.googleapis.com/token'
        ? { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) }
        : { status: 200, headers: {}, body: JSON.stringify({ name: 'projects/neryth-prod/messages/message-1' }) });
    const transport: MobilePushHttpTransport = { request };
    const adapter = createFcmMobilePushAdapter({
        config: {
            origin: 'https://fcm.googleapis.com',
            tokenUri: 'https://oauth2.googleapis.com/token',
            projectId: 'neryth-prod',
            clientEmail: 'push@neryth-prod.iam.gserviceaccount.com',
            packageName: 'com.neryth.mobile',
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
        rotateKey: () => { key = rsaPrivateKey(); },
        replaceKey: (value: string) => { key = value; },
    };
}

function decodeJwtPart(value: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('FCM HTTP v1 mobile push adapter', () => {
    it('exchanges a RS256 service-account JWT and sends only an opaque package-bound data message', async () => {
        const { adapter, request } = fixture();

        await expect(adapter.send(intent)).resolves.toEqual({ providerMessageId: 'projects/neryth-prod/messages/message-1' });
        const tokenRequest = request.mock.calls[0][0];
        expect(tokenRequest.url).toBe('https://oauth2.googleapis.com/token');
        expect(tokenRequest.timeoutMs).toBe(2_000);
        const assertion = new URLSearchParams(tokenRequest.body).get('assertion')!.split('.');
        expect(decodeJwtPart(assertion[0])).toEqual({ alg: 'RS256', typ: 'JWT' });
        expect(decodeJwtPart(assertion[1])).toMatchObject({
            iss: 'push@neryth-prod.iam.gserviceaccount.com',
            aud: 'https://oauth2.googleapis.com/token',
            scope: 'https://www.googleapis.com/auth/firebase.messaging',
            iat: 1786363200,
            exp: 1786366800,
        });

        const sendRequest = request.mock.calls[1][0];
        expect(sendRequest).toMatchObject({
            url: 'https://fcm.googleapis.com/v1/projects/neryth-prod/messages:send',
            headers: { authorization: 'Bearer oauth-token', 'content-type': 'application/json' },
        });
        const body = JSON.parse(sendRequest.body);
        expect(body).toEqual({ message: {
            token: 'fcm-registration-token-value-1234567890',
            data: { neryth: JSON.stringify(intent.payload) },
            android: { restricted_package_name: 'com.neryth.mobile', priority: 'normal' },
        } });
        expect(JSON.stringify(body)).not.toMatch(/person|facility|defect|cost|maintenance/i);
    });

    it('single-flights concurrent OAuth refreshes and reuses the cached access token', async () => {
        const state = fixture();
        let release!: () => void;
        const wait = new Promise<void>((resolve) => { release = resolve; });
        state.request.mockImplementation(async (input: MobilePushHttpRequest) => {
            if (input.url.endsWith('/token')) {
                await wait;
                return { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) };
            }
            return { status: 200, headers: {}, body: JSON.stringify({ name: 'projects/neryth-prod/messages/message-1' }) };
        });

        const sends = [state.adapter.send(intent), state.adapter.send({ ...intent, pushTokenId: 'push-2' })];
        await vi.waitFor(() => expect(state.request).toHaveBeenCalledTimes(1));
        release();
        await Promise.all(sends);
        await state.adapter.send({ ...intent, pushTokenId: 'push-3' });
        expect(state.request.mock.calls.filter(([input]) => input.url.endsWith('/token'))).toHaveLength(1);
        expect(state.signer).toHaveBeenCalledOnce();
    });

    it('invalidates cached OAuth on key rotation and after provider auth revocation', async () => {
        const state = fixture();
        await state.adapter.send(intent);
        state.rotateKey();
        await state.adapter.send(intent);
        expect(state.request.mock.calls.filter(([input]) => input.url.endsWith('/token'))).toHaveLength(2);
        expect(state.signer).toHaveBeenCalledTimes(2);

        state.request.mockResolvedValueOnce({ status: 401, headers: {}, body: JSON.stringify({ error: { status: 'UNAUTHENTICATED' } }) });
        await expect(state.adapter.send(intent)).rejects.toMatchObject({ disposition: 'NOT_READY' });
        await state.adapter.send(intent);
        expect(state.request.mock.calls.filter(([input]) => input.url.endsWith('/token'))).toHaveLength(3);
        expect(state.signer).toHaveBeenCalledTimes(3);
    });

    it.each([
        [404, 'NOT_FOUND', 'UNREGISTERED'],
        [400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT'],
        [403, 'PERMISSION_DENIED', 'SENDER_ID_MISMATCH'],
    ])('classifies canonical FCM %s/%s as a terminal token rejection', async (status, rpcStatus, errorCode) => {
        const state = fixture();
        state.request.mockImplementation(async (input: MobilePushHttpRequest) => input.url.endsWith('/token')
            ? { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) }
            : {
                status,
                headers: {},
                body: providerError(status, rpcStatus, errorCode),
            });
        await expect(state.adapter.send(intent)).rejects.toMatchObject({ disposition: 'TERMINAL_TOKEN' });
    });

    it('gives 429/5xx status precedence over hostile terminal-looking bodies', async () => {
        for (const status of [429, 503]) {
            const state = fixture();
        state.request.mockImplementation(async (input: MobilePushHttpRequest) => input.url.endsWith('/token')
                ? { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) }
                : {
                    status,
                    headers: { 'retry-after': '7' },
                    body: providerError(status, status === 429 ? 'RESOURCE_EXHAUSTED' : 'UNAVAILABLE', 'UNREGISTERED'),
                });
            await expect(state.adapter.send(intent)).rejects.toMatchObject({
                disposition: 'RETRYABLE',
                ...(status === 429 ? { retryAfterMs: 7_000 } : {}),
            });
        }
    });

    it('never revokes for generic BadRequest INVALID_ARGUMENT or malformed mixed FCM details', async () => {
        const generic = fixture();
        generic.request.mockImplementation(async (input: MobilePushHttpRequest) => input.url.endsWith('/token')
            ? { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) }
            : {
                status: 400,
                headers: {},
                body: providerError(400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT', [{
                    '@type': 'type.googleapis.com/google.rpc.BadRequest',
                    errorCode: 'INVALID_ARGUMENT',
                    fieldViolations: [{ field: 'message.data', description: 'invalid' }],
                }]),
            });
        await expect(generic.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_PROVIDER_REJECTED',
            disposition: 'PERMANENT',
        });

        const mixed = fixture();
        mixed.request.mockImplementation(async (input: MobilePushHttpRequest) => input.url.endsWith('/token')
            ? { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) }
            : {
                status: 400,
                headers: {},
                body: providerError(400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT', [
                    { '@type': FCM_ERROR_DETAIL_TYPE, errorCode: 'INVALID_ARGUMENT' },
                    { '@type': FCM_ERROR_DETAIL_TYPE, errorCode: 'UNREGISTERED' },
                ]),
            });
        await expect(mixed.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
            disposition: 'NOT_READY',
        });
    });

    it('keeps generic 401/403 as hard not-ready and malformed 400 as not-ready', async () => {
        for (const status of [401, 403]) {
            const state = fixture();
        state.request.mockImplementation(async (input: MobilePushHttpRequest) => input.url.endsWith('/token')
                ? { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) }
                : { status, headers: {}, body: providerError(status, status === 401 ? 'UNAUTHENTICATED' : 'PERMISSION_DENIED', 'UNREGISTERED') });
            await expect(state.adapter.send(intent)).rejects.toMatchObject({ disposition: 'NOT_READY' });
        }

        const malformed = fixture();
        malformed.request.mockImplementation(async (input: MobilePushHttpRequest) => input.url.endsWith('/token')
            ? { status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) }
            : { status: 400, headers: {}, body: '{"error":{"code":400,"status":"INVALID_ARGUMENT","details":"wrong-shape"}}' });
        await expect(malformed.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_PROVIDER_RESPONSE_INVALID',
            disposition: 'NOT_READY',
        });
    });

    it('validates the provider key before invoking an injected signer', async () => {
        const state = fixture();
        const ecKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
            .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        state.replaceKey(ecKey);

        await expect(state.adapter.send(intent)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_FCM_CREDENTIAL_INVALID',
            disposition: 'NOT_READY',
        });
        expect(state.signer).not.toHaveBeenCalled();
        expect(state.request).not.toHaveBeenCalled();
    });

    it('classifies 429, 5xx, timeout, and auth failures without leaking provider bodies', async () => {
        const limited = fixture();
        limited.request.mockResolvedValueOnce({ status: 429, headers: { 'retry-after': '20' }, body: '{"error":{"message":"person@example.test"}}' });
        await expect(limited.adapter.send(intent)).rejects.toMatchObject({ disposition: 'RETRYABLE', retryAfterMs: 20_000 });

        const unavailable = fixture();
        unavailable.request.mockResolvedValueOnce({ status: 503, headers: {}, body: '{}' });
        await expect(unavailable.adapter.send(intent)).rejects.toMatchObject({ disposition: 'RETRYABLE' });

        const timeout = fixture();
        timeout.request.mockRejectedValueOnce(Object.assign(new Error('password=secret person@example.test'), { code: 'MOBILE_PUSH_TIMEOUT' }));
        await expect(timeout.adapter.send(intent)).rejects.toMatchObject({
            disposition: 'RETRYABLE',
            message: 'FCM OAuth request timed out',
        });

        const forbidden = fixture();
        forbidden.request.mockResolvedValueOnce({ status: 403, headers: {}, body: '{}' });
        await expect(forbidden.adapter.send(intent)).rejects.toMatchObject({ disposition: 'NOT_READY' });
    });

    it('fails closed on malformed OAuth/provider responses and invalid payloads before sending', async () => {
        const badOauth = fixture();
        badOauth.request.mockResolvedValueOnce({ status: 200, headers: {}, body: '{"token_type":"Bearer"}' });
        await expect(badOauth.adapter.send(intent)).rejects.toMatchObject({ disposition: 'NOT_READY' });

        const badSend = fixture();
        badSend.request.mockResolvedValueOnce({ status: 200, headers: {}, body: JSON.stringify({ access_token: 'oauth-token', token_type: 'Bearer', expires_in: 3600 }) });
        badSend.request.mockResolvedValueOnce({ status: 200, headers: {}, body: '{}' });
        await expect(badSend.adapter.send(intent)).rejects.toMatchObject({ disposition: 'NOT_READY' });

        const poison = fixture();
        await expect(poison.adapter.send({ ...intent, payload: { ...intent.payload, facilityName: 'Bridge' } as typeof intent.payload }))
            .rejects.toMatchObject({ code: 'MOBILE_PUSH_PAYLOAD_INVALID', disposition: 'PERMANENT' });
        expect(poison.request).not.toHaveBeenCalled();
    });
});
