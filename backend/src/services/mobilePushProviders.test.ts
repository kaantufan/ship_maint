import { createCipheriv, randomBytes } from 'crypto';
import { EventEmitter } from 'events';
import http2 from 'http2';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    assertProviderPayloadSize,
    classifyTransportError,
    createNodeMobilePushHttp2Transport,
    createNodeMobilePushHttpTransport,
    decryptMobilePushToken,
    isMobilePushProviderError,
    MobilePushProviderError,
    parseProviderJson,
    parseRetryAfter,
    pushTokenDecryptionKey,
    validateOpaqueMobilePushPayload,
} from './mobilePushProviders';

describe('mobile push provider primitives', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('decrypts the exact mobile-auth AES-GCM token format and fails closed on key rotation', () => {
        const secret = 'mobile-push-test-jwt-secret-at-least-32-characters';
        const token = 'ab'.repeat(32);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', pushTokenDecryptionKey(secret), iv);
        const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
        const stored = ['v1', iv.toString('base64url'), ciphertext.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');

        expect(decryptMobilePushToken(stored, secret)).toBe(token);
        expect(() => decryptMobilePushToken(stored, `${secret}-rotated`)).toThrowError(expect.objectContaining({
            code: 'MOBILE_PUSH_TOKEN_DECRYPTION_FAILED',
            disposition: 'NOT_READY',
        }));
    });

    it('enforces provider byte limits and bounds Retry-After values', () => {
        expect(() => assertProviderPayloadSize('x'.repeat(4_097), 'APNs')).toThrowError(expect.objectContaining({
            code: 'MOBILE_PUSH_PAYLOAD_TOO_LARGE',
            disposition: 'PERMANENT',
        }));
        expect(parseRetryAfter('12', new Date('2026-08-10T12:00:00Z'))).toBe(12_000);
        expect(parseRetryAfter('999999999999999999', new Date('2026-08-10T12:00:00Z'))).toBe(3_600_000);
        expect(parseRetryAfter(undefined, new Date('2026-08-10T12:00:00Z'))).toBeUndefined();
        expect(parseRetryAfter('Wed, 10 Aug 2026 12:00:03 GMT', new Date('2026-08-10T12:00:00Z'))).toBe(3_000);
        expect(parseRetryAfter('Wed, 10 Aug 2026 11:59:00 GMT', new Date('2026-08-10T12:00:00Z'))).toBe(0);
        expect(parseRetryAfter('not-a-date', new Date('2026-08-10T12:00:00Z'))).toBeUndefined();
    });

    it('validates opaque payloads, parses only bounded JSON objects, and classifies transport failures', () => {
        const payload = {
            protocolVersion: 2,
            eventId: '33333333-3333-4333-8333-333333333333',
            eventType: 'RECORD_CHANGED',
        };
        expect(validateOpaqueMobilePushPayload(payload)).toEqual(payload);
        expect(() => validateOpaqueMobilePushPayload({ ...payload, personName: 'Crew' }))
            .toThrowError(expect.objectContaining({ code: 'MOBILE_PUSH_PAYLOAD_INVALID' }));
        expect(parseProviderJson('{"reason":"Unregistered"}')).toEqual({ reason: 'Unregistered' });
        expect(parseProviderJson('[]')).toBeNull();
        expect(parseProviderJson('not-json')).toBeNull();
        expect(parseProviderJson('x'.repeat(16 * 1_024 + 1))).toBeNull();

        const timeout = classifyTransportError(Object.assign(new Error('late'), { code: 'ETIMEDOUT' }), 'FCM', 'request');
        expect(timeout).toMatchObject({ code: 'MOBILE_PUSH_PROVIDER_TIMEOUT', disposition: 'RETRYABLE' });
        const unavailable = classifyTransportError(new Error('dns'), 'APNs', 'request');
        expect(unavailable).toMatchObject({ code: 'MOBILE_PUSH_PROVIDER_UNAVAILABLE', disposition: 'RETRYABLE' });
        expect(isMobilePushProviderError(timeout)).toBe(true);
        expect(isMobilePushProviderError(new Error('ordinary'))).toBe(false);
        expect(new MobilePushProviderError('CODE', 'RETRYABLE', 'message', { retryAfterMs: 5, providerStatus: 503 }))
            .toMatchObject({ name: 'MobilePushProviderError', retryAfterMs: 5, providerStatus: 503 });
    });

    it('rejects malformed encrypted token envelopes before attempting decryption', () => {
        const secret = 'mobile-push-test-jwt-secret-at-least-32-characters';
        for (const stored of [
            'v2.iv.cipher.tag',
            'v1.invalid!.cipher.tag',
            `v1.${Buffer.alloc(11).toString('base64url')}.YQ.${Buffer.alloc(16).toString('base64url')}`,
            `v1.${Buffer.alloc(12).toString('base64url')}..${Buffer.alloc(16).toString('base64url')}`,
        ]) {
            expect(() => decryptMobilePushToken(stored, secret)).toThrowError(expect.objectContaining({
                code: 'MOBILE_PUSH_TOKEN_DECRYPTION_FAILED',
            }));
        }
    });

    it('aborts the Node HTTP transport within its injected timeout without exposing the underlying error', async () => {
        vi.stubGlobal('fetch', vi.fn((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () => reject(options.signal?.reason));
        })));
        const transport = createNodeMobilePushHttpTransport();
        await expect(transport.request({
            url: 'https://oauth2.googleapis.com/token',
            headers: {},
            body: '',
            timeoutMs: 5,
        })).rejects.toMatchObject({ code: 'MOBILE_PUSH_TIMEOUT', message: 'Provider request timed out' });
    });

    it('rejects oversized provider responses instead of buffering them without a limit', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x'.repeat(16 * 1_024 + 1), { status: 200 })));
        const transport = createNodeMobilePushHttpTransport();
        await expect(transport.request({
            url: 'https://oauth2.googleapis.com/token',
            headers: {},
            body: '',
            timeoutMs: 1_000,
        })).rejects.toMatchObject({ code: 'MOBILE_PUSH_RESPONSE_TOO_LARGE' });
    });

    it('normalizes successful fetch responses and preserves ordinary network failures', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"ok":true}', {
            status: 202,
            headers: { 'X-Request-ID': 'request-1' },
        })));
        const transport = createNodeMobilePushHttpTransport();
        await expect(transport.request({
            url: 'https://fcm.googleapis.com/v1/projects/test/messages:send',
            headers: { authorization: 'Bearer token' },
            body: '{}',
            timeoutMs: 1_000,
        })).resolves.toEqual({ status: 202, headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-request-id': 'request-1' }, body: '{"ok":true}' });

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network unavailable')));
        await expect(transport.request({
            url: 'https://fcm.googleapis.com/v1/projects/test/messages:send',
            headers: {},
            body: '{}',
            timeoutMs: 1_000,
        })).rejects.toThrow('network unavailable');
    });

    it('completes a bounded HTTP/2 response and normalizes non-pseudo headers', async () => {
        const stream = Object.assign(new EventEmitter(), {
            close: vi.fn(),
            end: vi.fn(function end(this: EventEmitter) {
                this.emit('response', { ':status': 201, 'apns-id': 'message-1', warning: ['one', 'two'] });
                this.emit('data', Buffer.from('{"accepted":true}'));
                this.emit('end');
            }),
        });
        const session = Object.assign(new EventEmitter(), {
            request: vi.fn().mockReturnValue(stream),
            close: vi.fn(),
            destroy: vi.fn(),
        });
        vi.spyOn(http2, 'connect').mockReturnValue(session as never);
        const pending = createNodeMobilePushHttp2Transport().request({
            origin: 'https://api.push.apple.com',
            path: '/3/device/token',
            headers: { authorization: 'bearer token' },
            body: '{}',
            connectTimeoutMs: 1_000,
            requestTimeoutMs: 2_000,
        });
        session.emit('connect');

        await expect(pending).resolves.toEqual({
            status: 201,
            headers: { 'apns-id': 'message-1', warning: 'one,two' },
            body: '{"accepted":true}',
        });
        expect(session.request).toHaveBeenCalledWith(expect.objectContaining({ ':method': 'POST', ':path': '/3/device/token' }), { endStream: false });
        expect(session.close).toHaveBeenCalledOnce();
        expect(session.destroy).not.toHaveBeenCalled();
    });

    it('cancels oversized HTTP/2 responses and fails closed on connection timeout', async () => {
        const stream = Object.assign(new EventEmitter(), {
            close: vi.fn(),
            end: vi.fn(function end(this: EventEmitter) {
                this.emit('response', { ':status': 500 });
                this.emit('data', Buffer.alloc(16 * 1_024 + 1));
                this.emit('end');
            }),
        });
        const session = Object.assign(new EventEmitter(), {
            request: vi.fn().mockReturnValue(stream),
            close: vi.fn(),
            destroy: vi.fn(),
        });
        vi.spyOn(http2, 'connect').mockReturnValue(session as never);
        const oversized = createNodeMobilePushHttp2Transport().request({
            origin: 'https://api.push.apple.com',
            path: '/3/device/token',
            headers: {},
            body: '{}',
            connectTimeoutMs: 1_000,
            requestTimeoutMs: 2_000,
        });
        session.emit('connect');
        await expect(oversized).rejects.toMatchObject({ code: 'MOBILE_PUSH_RESPONSE_TOO_LARGE' });
        expect(stream.close).toHaveBeenCalledWith(http2.constants.NGHTTP2_CANCEL);
        expect(session.destroy).toHaveBeenCalledOnce();

        vi.useFakeTimers();
        const waitingSession = Object.assign(new EventEmitter(), {
            request: vi.fn(),
            close: vi.fn(),
            destroy: vi.fn(),
        });
        vi.spyOn(http2, 'connect').mockReturnValue(waitingSession as never);
        const timedOut = createNodeMobilePushHttp2Transport().request({
            origin: 'https://api.push.apple.com',
            path: '/3/device/token',
            headers: {},
            body: '{}',
            connectTimeoutMs: 10,
            requestTimeoutMs: 20,
        });
        const timeoutRejection = expect(timedOut).rejects.toMatchObject({
            code: 'MOBILE_PUSH_TIMEOUT',
            message: 'APNs connection timed out',
        });
        await vi.advanceTimersByTimeAsync(10);
        await timeoutRejection;
        expect(waitingSession.destroy).toHaveBeenCalledOnce();
    });
});
