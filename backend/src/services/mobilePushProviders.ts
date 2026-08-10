import { createDecipheriv, createHash } from 'crypto';
import http2 from 'http2';

import { MobilePushPayloadSchema, type MobilePushPayload } from '@neryth/shared/mobile';

export type MobilePushProviderDisposition = 'TERMINAL_TOKEN' | 'RETRYABLE' | 'NOT_READY' | 'PERMANENT';

export class MobilePushProviderError extends Error {
    readonly code: string;
    readonly disposition: MobilePushProviderDisposition;
    readonly retryAfterMs?: number;
    readonly providerStatus?: number;

    constructor(
        code: string,
        disposition: MobilePushProviderDisposition,
        message: string,
        details: { retryAfterMs?: number; providerStatus?: number } = {},
    ) {
        super(message);
        this.name = 'MobilePushProviderError';
        this.code = code;
        this.disposition = disposition;
        this.retryAfterMs = details.retryAfterMs;
        this.providerStatus = details.providerStatus;
    }
}

export function isMobilePushProviderError(error: unknown): error is MobilePushProviderError {
    return error instanceof MobilePushProviderError;
}

export interface MobilePushSecretResolver {
    resolvePushToken(ciphertext: string, context: { platform: 'APNS' | 'FCM'; pushTokenId: string }): Promise<string>;
    resolveProviderPrivateKey(platform: 'APNS' | 'FCM'): Promise<string>;
}

export type MobilePushHttpResponse = {
    status: number;
    headers: Record<string, string>;
    body: string;
};

export interface MobilePushHttpTransport {
    request(input: {
        url: string;
        headers: Record<string, string>;
        body: string;
        timeoutMs: number;
    }): Promise<MobilePushHttpResponse>;
}

export interface MobilePushHttp2Transport {
    request(input: {
        origin: string;
        path: string;
        headers: Record<string, string>;
        body: string;
        connectTimeoutMs: number;
        requestTimeoutMs: number;
    }): Promise<MobilePushHttpResponse>;
}

const PROVIDER_RESPONSE_LIMIT_BYTES = 16 * 1024;

function transportTimeout(message: string): Error {
    return Object.assign(new Error(message), { code: 'MOBILE_PUSH_TIMEOUT' });
}

function normalizeHeaders(headers: Headers | http2.IncomingHttpHeaders): Record<string, string> {
    const normalized: Record<string, string> = {};
    if (headers instanceof Headers) {
        headers.forEach((value, key) => { normalized[key.toLowerCase()] = value; });
        return normalized;
    }
    for (const [key, value] of Object.entries(headers)) {
        if (key.startsWith(':') || value === undefined) continue;
        normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(',') : String(value);
    }
    return normalized;
}

async function readBoundedFetchBody(response: Response, controller: AbortController): Promise<string> {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let length = 0;
    while (true) {
        const part = await reader.read();
        if (part.done) break;
        length += part.value.byteLength;
        if (length > PROVIDER_RESPONSE_LIMIT_BYTES) {
            controller.abort();
            throw Object.assign(new Error('Provider response exceeded limit'), { code: 'MOBILE_PUSH_RESPONSE_TOO_LARGE' });
        }
        chunks.push(Buffer.from(part.value));
    }
    return Buffer.concat(chunks).toString('utf8');
}

export function createNodeMobilePushHttpTransport(): MobilePushHttpTransport {
    return {
        async request(input) {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(transportTimeout('Provider request timed out')), input.timeoutMs);
            try {
                const response = await fetch(input.url, {
                    method: 'POST',
                    headers: input.headers,
                    body: input.body,
                    signal: controller.signal,
                    redirect: 'error',
                });
                return {
                    status: response.status,
                    headers: normalizeHeaders(response.headers),
                    body: await readBoundedFetchBody(response, controller),
                };
            } catch (error) {
                if (error && typeof error === 'object' && 'code' in error && error.code === 'MOBILE_PUSH_RESPONSE_TOO_LARGE') {
                    throw error;
                }
                if (controller.signal.aborted) throw transportTimeout('Provider request timed out');
                throw error;
            } finally {
                clearTimeout(timeout);
            }
        },
    };
}

export function createNodeMobilePushHttp2Transport(): MobilePushHttp2Transport {
    return {
        request(input) {
            return new Promise<MobilePushHttpResponse>((resolve, reject) => {
                const session = http2.connect(input.origin, { rejectUnauthorized: true, ALPNProtocols: ['h2'] });
                let stream: http2.ClientHttp2Stream | undefined;
                let settled = false;
                const timers: { connect?: NodeJS.Timeout; request?: NodeJS.Timeout } = {};

                const cleanup = (destroy: boolean) => {
                    if (timers.connect) clearTimeout(timers.connect);
                    if (timers.request) clearTimeout(timers.request);
                    session.removeListener('error', fail);
                    if (destroy) {
                        stream?.close(http2.constants.NGHTTP2_CANCEL);
                        session.destroy();
                    } else {
                        session.close();
                    }
                };
                const fail = (error: unknown) => {
                    if (settled) return;
                    settled = true;
                    cleanup(true);
                    reject(error);
                };
                const succeed = (response: MobilePushHttpResponse) => {
                    if (settled) return;
                    settled = true;
                    cleanup(false);
                    resolve(response);
                };

                session.once('error', fail);
                timers.connect = setTimeout(() => fail(transportTimeout('APNs connection timed out')), input.connectTimeoutMs);
                session.once('connect', () => {
                    if (settled) return;
                    if (timers.connect) clearTimeout(timers.connect);
                    timers.request = setTimeout(() => fail(transportTimeout('APNs request timed out')), input.requestTimeoutMs);
                    try {
                        stream = session.request({
                            ':method': 'POST',
                            ':path': input.path,
                            ...input.headers,
                        }, { endStream: false });
                        let status = 0;
                        let responseHeaders: Record<string, string> = {};
                        const chunks: Buffer[] = [];
                        let length = 0;
                        stream.once('response', (headers) => {
                            status = Number(headers[':status'] ?? 0);
                            responseHeaders = normalizeHeaders(headers);
                        });
                        stream.on('data', (chunk: Buffer) => {
                            if (settled) return;
                            length += chunk.length;
                            if (length > PROVIDER_RESPONSE_LIMIT_BYTES) {
                                fail(Object.assign(new Error('Provider response exceeded limit'), { code: 'MOBILE_PUSH_RESPONSE_TOO_LARGE' }));
                                return;
                            }
                            chunks.push(Buffer.from(chunk));
                        });
                        stream.once('error', fail);
                        stream.once('end', () => succeed({ status, headers: responseHeaders, body: Buffer.concat(chunks).toString('utf8') }));
                        stream.end(input.body);
                    } catch (error) {
                        fail(error);
                    }
                });
            });
        },
    };
}

export function validateOpaqueMobilePushPayload(payload: unknown): MobilePushPayload {
    const parsed = MobilePushPayloadSchema.safeParse(payload);
    if (!parsed.success) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PAYLOAD_INVALID',
            'PERMANENT',
            'Mobile push payload must be opaque and PII-free',
        );
    }
    return parsed.data;
}

export function assertProviderPayloadSize(body: string, provider: 'APNs' | 'FCM', maximumBytes = 4096): void {
    if (Buffer.byteLength(body, 'utf8') > maximumBytes) {
        throw new MobilePushProviderError(
            'MOBILE_PUSH_PAYLOAD_TOO_LARGE',
            'PERMANENT',
            `${provider} payload exceeds the provider limit`,
        );
    }
}

export function parseRetryAfter(value: string | undefined, now: Date): number | undefined {
    if (!value) return undefined;
    if (/^\d+$/.test(value.trim())) {
        return Math.min(Number(value.trim()) * 1_000, 60 * 60_000);
    }
    const target = Date.parse(value);
    if (!Number.isFinite(target)) return undefined;
    return Math.min(Math.max(0, target - now.getTime()), 60 * 60_000);
}

export function parseProviderJson(body: string): Record<string, unknown> | null {
    if (!body || Buffer.byteLength(body, 'utf8') > PROVIDER_RESPONSE_LIMIT_BYTES) return null;
    try {
        const value: unknown = JSON.parse(body);
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

export function classifyTransportError(error: unknown, provider: 'APNs' | 'FCM', phase: string): MobilePushProviderError {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    const timeout = code === 'MOBILE_PUSH_TIMEOUT' || code === 'ETIMEDOUT' || (error instanceof Error && error.name === 'AbortError');
    return new MobilePushProviderError(
        timeout ? 'MOBILE_PUSH_PROVIDER_TIMEOUT' : 'MOBILE_PUSH_PROVIDER_UNAVAILABLE',
        'RETRYABLE',
        timeout ? `${provider} ${phase} timed out` : `${provider} ${phase} is unavailable`,
    );
}

export function pushTokenDecryptionKey(jwtSecret: string): Buffer {
    return createHash('sha256').update(`neryth-mobile-push-token:${jwtSecret}`).digest();
}

export function decryptMobilePushToken(ciphertext: string, jwtSecret: string): string {
    const parts = ciphertext.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1' || parts.slice(1).some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
        throw new MobilePushProviderError('MOBILE_PUSH_TOKEN_DECRYPTION_FAILED', 'NOT_READY', 'Stored mobile push token cannot be resolved');
    }
    try {
        const iv = Buffer.from(parts[1], 'base64url');
        const encrypted = Buffer.from(parts[2], 'base64url');
        const tag = Buffer.from(parts[3], 'base64url');
        if (iv.length !== 12 || tag.length !== 16 || encrypted.length === 0) throw new Error('invalid encrypted token');
        const decipher = createDecipheriv('aes-256-gcm', pushTokenDecryptionKey(jwtSecret), iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    } catch {
        throw new MobilePushProviderError('MOBILE_PUSH_TOKEN_DECRYPTION_FAILED', 'NOT_READY', 'Stored mobile push token cannot be resolved');
    }
}
