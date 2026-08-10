import { createCipheriv, randomBytes } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    assertProviderPayloadSize,
    createNodeMobilePushHttpTransport,
    decryptMobilePushToken,
    parseRetryAfter,
    pushTokenDecryptionKey,
} from './mobilePushProviders';

describe('mobile push provider primitives', () => {
    afterEach(() => vi.unstubAllGlobals());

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
        expect(parseRetryAfter('not-a-date', new Date('2026-08-10T12:00:00Z'))).toBeUndefined();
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
});
