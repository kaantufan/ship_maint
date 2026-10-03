import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMobileLocalAttachmentProvider } from '../services/mobileLocalAttachmentProvider';
import { mountMobilePrivateUploads } from './mobilePrivateUploads';

const roots: string[] = [];
const servers: http.Server[] = [];
const bytes = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex');
async function fixture(disabled = false, configureRuntime?: (runtime: ReturnType<typeof createMobileLocalAttachmentProvider>) => void) {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mobile-private-route-'));
    fs.chmodSync(root, 0o700); roots.push(root);
    const runtime = createMobileLocalAttachmentProvider({ storageRoot: root,
        uploadBaseUrl: 'https://mobile-upload.example.com/', capabilitySecret: 'test-only-secret-over-32-bytes-long', maxFileBytes: 10 * 1024 * 1024 });
    const initialized = await runtime.provider.initialize({
        attachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', allocationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        objectKey: `mobile-private/${'c'.repeat(64)}`, mimeType: 'image/png', byteSize: bytes.length,
        partSize: bytes.length, signal: new AbortController().signal,
        parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: bytes.length, byteLength: bytes.length }],
    });
    configureRuntime?.(runtime);
    const app = express();
    mountMobilePrivateUploads(app, disabled ? null : { ...runtime,
        scanner: { scan: async () => 'UNAVAILABLE' }, allowedUploadHosts: ['mobile-upload.example.com'] });
    app.use(express.json());
    app.get('/ordinary', (_req, res) => res.status(204).end());
    const server = app.listen(0, '127.0.0.1'); servers.push(server);
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('listen failed');
    const part = initialized.parts[0]; const url = new URL(part.url);
    return { root, server, target: `http://127.0.0.1:${address.port}`, pathname: url.pathname + url.search,
        headers: { ...part.headers, 'content-length': String(bytes.length) } };
}
async function request(target: string, pathname: string, method: string, headers: Record<string, string>, body = bytes) {
    return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
        const requestHeaders: Record<string, string> = { ...headers, connection: 'close' };
        if (method === 'GET' || method === 'HEAD') { delete requestHeaders['content-length']; body = Buffer.alloc(0); }
        const origin = new URL(target);
        const req = http.request({ hostname: origin.hostname, port: origin.port, path: pathname,
            method, headers: requestHeaders }, res => {
            const chunks: Buffer[] = []; res.on('data', chunk => chunks.push(Buffer.from(chunk)));
            res.once('error', reject);
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
        });
        req.once('error', reject); req.end(body);
    });
}
afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const server of servers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()));
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
describe('normal private multipart HTTP boundary', () => {
    it('accepts an exact capability PUT and exposes only a no-store ETag', async () => {
        const item = await fixture(); const result = await request(item.target, item.pathname, 'PUT', item.headers);
        expect(result.status).toBe(200); expect(result.headers.etag).toMatch(/^"[a-f0-9]{64}"$/);
        expect(result.headers['cache-control']).toBe('no-store'); expect(result.body).toBe('');
    });
    it('rejects bad capabilities and malformed headers before storing data', async () => {
        const item = await fixture();
        for (const pathname of [item.pathname.replace(/cap=[^&]+/, 'cap=invalid'), item.pathname + '&part=1']) {
            expect((await request(item.target, pathname, 'PUT', item.headers)).status).toBe(403);
        }
        expect((await request(item.target, item.pathname, 'PUT', { ...item.headers, 'content-range': 'bytes 0-0/1' })).status).toBe(403);
        const dirs = fs.readdirSync(path.join(item.root, 'allocations'));
        expect(fs.readdirSync(path.join(item.root, 'allocations', dirs[0]))).toEqual(['record.json']);
    });
    it('rejects encoded and oversized bodies before the raw parser', async () => {
        const item = await fixture();
        expect((await request(item.target, item.pathname, 'PUT', { ...item.headers, 'content-encoding': 'gzip' })).status).toBe(413);
        expect((await request(item.target, item.pathname, 'PUT', { ...item.headers, 'content-length': String(5 * 1024 * 1024 + 1) })).status).toBe(413);
    });
    it('never exposes a GET/HEAD download and keeps ordinary routes working', async () => {
        const item = await fixture();
        for (const method of ['GET', 'HEAD', 'POST']) expect((await request(item.target, item.pathname, method, item.headers)).status).toBe(405);
        expect((await request(item.target, '/ordinary', 'GET', {})).status).toBe(204);
        expect((await request(item.target, '/mobile-private/invalid', 'PUT', item.headers)).status).toBe(404);
    });
    it('fails closed without normal commissioning', async () => {
        const item = await fixture(true);
        const result = await request(item.target, item.pathname, 'PUT', item.headers);
        expect(result.status).toBe(503); expect(JSON.parse(result.body).error.code).toBe('MOBILE_UPLOAD_UNAVAILABLE');
    });
    it('rejects dot-segment and encoded path aliases before capability authentication', async () => {
        const item = await fixture();
        const aliases = [
            item.pathname.replace('/mobile-private/', '/mobile-private/extra/../'),
            item.pathname.replace('/mobile-private/', '/mobile-private/extra/%2e%2e/'),
            item.pathname.replace('/mobile-private/', '/mobile-private/%2f'),
            item.pathname + '#fragment',
        ];
        for (const alias of aliases) expect((await request(item.target, alias, 'PUT', item.headers)).status).toBe(404);
    });
    it('rejects oversized capability URLs and noncanonical body lengths without allocating a part', async () => {
        const item = await fixture();
        const long = await request(item.target, item.pathname + '&padding=' + 'x'.repeat(8192), 'PUT', item.headers);
        expect(long.status).toBe(400);
        expect(JSON.parse(long.body).error.code).toBe('MOBILE_UPLOAD_REJECTED');
        const empty = await request(item.target, item.pathname, 'PUT', { ...item.headers, 'content-length': '0' }, Buffer.alloc(0));
        expect(empty.status).toBe(413);
        expect(JSON.parse(empty.body).error.code).toBe('MOBILE_UPLOAD_BODY_INVALID');
        const dirs = fs.readdirSync(path.join(item.root, 'allocations'));
        expect(fs.readdirSync(path.join(item.root, 'allocations', dirs[0]))).toEqual(['record.json']);
    });
    it('returns a canonical rejection and erases buffered bytes when private storage fails after authorization', async () => {
        let body: Buffer | undefined;
        const item = await fixture(false, runtime => {
            runtime.receivePart = async input => {
                body = input.body;
                throw new Error('private storage fault that must not reach the response');
            };
        });
        const result = await request(item.target, item.pathname, 'PUT', item.headers);
        expect(result.status).toBe(403);
        expect(JSON.parse(result.body).error.code).toBe('MOBILE_UPLOAD_REJECTED');
        expect(result.body).not.toContain('private storage fault');
        expect(body?.length).toBe(bytes.length);
        expect(body?.every(value => value === 0)).toBe(true);
        const dirs = fs.readdirSync(path.join(item.root, 'allocations'));
        expect(fs.readdirSync(path.join(item.root, 'allocations', dirs[0]))).toEqual(['record.json']);
    });
    it('rate limits repeated capability failures before allowing any part write', async () => {
        const item = await fixture();
        const invalid = item.pathname.replace(/cap=[^&]+/, 'cap=invalid');
        for (let attempt = 0; attempt < 120; attempt += 1) {
            expect((await request(item.target, invalid, 'PUT', item.headers)).status).toBe(403);
        }
        const limited = await request(item.target, item.pathname, 'PUT', item.headers);
        expect(limited.status).toBe(429);
        expect(JSON.parse(limited.body).error.code).toBe('MOBILE_UPLOAD_RATE_LIMITED');
        expect(limited.headers['cache-control']).toBe('no-store');
        const dirs = fs.readdirSync(path.join(item.root, 'allocations'));
        expect(fs.readdirSync(path.join(item.root, 'allocations', dirs[0]))).toEqual(['record.json']);
    });
    it('does not invoke private storage when the client aborts a partially delivered signed body', async () => {
        let receivePart: ReturnType<typeof createMobileLocalAttachmentProvider>['receivePart'] | undefined;
        const item = await fixture(false, runtime => {
            receivePart = vi.fn(runtime.receivePart);
            runtime.receivePart = receivePart;
        });
        let sawPartial!: () => void;
        let sawAbort!: () => void;
        const partial = new Promise<void>(resolve => { sawPartial = resolve; });
        const aborted = new Promise<void>(resolve => { sawAbort = resolve; });
        item.server.once('request', incoming => {
            incoming.once('data', () => sawPartial());
            incoming.once('aborted', () => sawAbort());
        });
        const origin = new URL(item.target);
        const req = http.request({ hostname: origin.hostname, port: origin.port, path: item.pathname,
            method: 'PUT', headers: { ...item.headers, connection: 'close' } });
        req.on('error', () => undefined);
        req.write(bytes.subarray(0, 1));
        await partial;
        req.destroy();
        await aborted;
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(receivePart).not.toHaveBeenCalled();
        const dirs = fs.readdirSync(path.join(item.root, 'allocations'));
        expect(fs.readdirSync(path.join(item.root, 'allocations', dirs[0]))).toEqual(['record.json']);
    });
    it('enforces the absolute upload deadline, aborts stalled storage and erases its buffered body', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let body: Buffer | undefined;
        let signal: AbortSignal | undefined;
        let entered!: () => void;
        const providerEntered = new Promise<void>(resolve => { entered = resolve; });
        const item = await fixture(false, runtime => {
            const receivePart = runtime.receivePart;
            runtime.receivePart = async input => {
                body = input.body;
                signal = input.signal;
                if (!signal) throw new Error('Upload route must supply an abort signal');
                const aborted = new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), { once: true }));
                entered();
                await aborted;
                return receivePart(input);
            };
        });
        const response = request(item.target, item.pathname, 'PUT', item.headers)
            .then(result => ({ status: result.status, closed: false }), (error: NodeJS.ErrnoException) => {
                if (error.code !== 'ECONNRESET') throw error;
                return { status: 0, closed: true };
            });
        await providerEntered;
        await vi.advanceTimersByTimeAsync(30_000);
        const result = await response;
        expect(result.status === 408 || result.closed).toBe(true);
        expect(signal?.aborted).toBe(true);
        expect(body?.length).toBe(bytes.length);
        expect(body?.every(value => value === 0)).toBe(true);
        const dirs = fs.readdirSync(path.join(item.root, 'allocations'));
        expect(fs.readdirSync(path.join(item.root, 'allocations', dirs[0]))).toEqual(['record.json']);
    });
});
