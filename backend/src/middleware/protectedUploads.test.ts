import express from 'express';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
    denyLegacyUploadAccess,
    protectedMediaHeaders,
    protectedSignedFileHeaders,
} from './protectedUploads';

async function fetchPath(requestPath: string) {
    const app = express();
    app.use('/uploads', denyLegacyUploadAccess);
    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });

    try {
        const { port } = server.address() as AddressInfo;
        return await fetch(`http://127.0.0.1:${port}${requestPath}`);
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    }
}

async function fetchSignedBytes(key: string) {
    const app = express();
    app.get('/api/files/download', protectedSignedFileHeaders, (_req, res) => {
        res.type('application/pdf').send(Buffer.from('private-bytes'));
    });
    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });

    try {
        const { port } = server.address() as AddressInfo;
        return await fetch(
            `http://127.0.0.1:${port}/api/files/download?key=${encodeURIComponent(key)}`
        );
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    }
}

describe('denyLegacyUploadAccess', () => {
    it('marks authenticated media responses private before authentication runs', () => {
        const res = { setHeader: vi.fn() } as any;
        const next = vi.fn();

        protectedMediaHeaders({} as any, res, next);

        expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
        expect(res.setHeader).toHaveBeenCalledWith('Pragma', 'no-cache');
        expect(next).toHaveBeenCalledOnce();
    });

    it.each([
        '/uploads/photos/known-photo.jpg',
        '/uploads/manuals/known-manual.pdf',
    ])('never serves a legacy protected upload at %s', async (requestPath) => {
        const response = await fetchPath(requestPath);

        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(await response.json()).toEqual({
            error: {
                code: 'NOT_FOUND',
                message: 'Protected media is available only through authenticated API endpoints',
            },
        });
    });

    it('marks the final local signed-file byte response private and non-cacheable', async () => {
        const response = await fetchSignedBytes('tenant-1/documents/private.pdf');

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(response.headers.get('pragma')).toBe('no-cache');
        expect(await response.text()).toBe('private-bytes');
    });

    it('does not force protected cache headers onto signed branding bytes', async () => {
        const response = await fetchSignedBytes('tenant-1/branding/logo.png');

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBeNull();
        expect(response.headers.get('pragma')).toBeNull();
    });

    it.each([
        'tenant-1/reports/sensitive.pdf',
        'tenant-1/future-category/file.bin',
        'malformed-key',
    ])('fails closed with private headers for %s', async (key) => {
        const response = await fetchSignedBytes(key);

        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(response.headers.get('pragma')).toBe('no-cache');
    });
});
