import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createMobileLocalAttachmentProvider } from '../services/mobileLocalAttachmentProvider';
import { mountMobilePrivateUploads } from './mobilePrivateUploads';

const roots: string[] = [];
const servers: http.Server[] = [];
const bytes = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex');
async function fixture(disabled = false) {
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
    const app = express();
    mountMobilePrivateUploads(app, disabled ? null : { ...runtime,
        scanner: { scan: async () => 'UNAVAILABLE' }, allowedUploadHosts: ['mobile-upload.example.com'] });
    app.use(express.json());
    app.get('/ordinary', (_req, res) => res.status(204).end());
    const server = app.listen(0, '127.0.0.1'); servers.push(server);
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('listen failed');
    const part = initialized.parts[0]; const url = new URL(part.url);
    return { root, target: `http://127.0.0.1:${address.port}`, pathname: url.pathname + url.search,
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
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
        });
        req.once('error', reject); req.end(body);
    });
}
afterEach(async () => {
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
});
