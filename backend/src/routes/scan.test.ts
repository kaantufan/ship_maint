import { AddressInfo } from 'net';
import http from 'http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({ config: { appUrl: 'https://app.neryth.test' } }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import scanRouter from './scan';

const ID = '3f2b8c1e-6a4d-4e9b-9c1a-2b7d5e8f0a11';
let server: http.Server;
let base: string;

beforeAll(async () => {
    const app = express();
    app.use('/api/scan', scanRouter);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/scan`;
});

afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('GET /api/scan/:entityType/:entityId', () => {
    it.each(['facility', 'system', 'part'])('redirects %s scans to the SPA scan resolver', async (type) => {
        const res = await fetch(`${base}/${type}/${ID}`, { redirect: 'manual' });

        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe(`https://app.neryth.test/scan/${type}/${ID}`);
    });

    it('never maps a system or part id onto a facility route', async () => {
        for (const type of ['system', 'part']) {
            const res = await fetch(`${base}/${type}/${ID}`, { redirect: 'manual' });
            expect(res.headers.get('location')).not.toContain('/facilities/');
        }
    });

    it.each([
        ['an unknown entity type', `/workorder/${ID}`],
        ['a non-UUID id', '/facility/not-a-uuid'],
        ['an id carrying a query injection', `/facility/${ID}%3Fnext%3Devil`],
    ])('returns the standard JSON error envelope for %s', async (_label, path) => {
        const res = await fetch(`${base}${path}`, { redirect: 'manual' });

        expect(res.status).toBe(400);
        expect(res.headers.get('content-type')).toMatch(/application\/json/);
        expect(await res.json()).toEqual({
            success: false,
            error: { code: 'INVALID_QR_CODE', message: 'Invalid QR code' },
        });
    });
});
