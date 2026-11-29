import { AddressInfo } from 'net';
import http from 'http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    prisma: { errorTrackingLog: { create: vi.fn() } },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import { Prisma } from '@prisma/client';
import {
    boundErrorReportMetadata,
    createErrorReportRouter,
    ERROR_REPORT_MAX_BODY_BYTES,
} from './errorReport';
import { redactSensitiveQueryParams } from '../utils/errorTextRedaction';

let server: http.Server | undefined;

async function start(options: Parameters<typeof createErrorReportRouter>[0] = {}): Promise<string> {
    const app = express();
    app.set('trust proxy', 'loopback');
    // Mirrors the global parser in index.ts, which accepts far larger bodies.
    app.use(express.json({ limit: '10mb' }));
    app.use('/api/error-report', createErrorReportRouter(options));
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/error-report`;
}

function post(url: string, body: unknown, ip = '203.0.113.10') {
    return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify(body),
    });
}

describe('POST /api/error-report', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.prisma.errorTrackingLog.create.mockResolvedValue({ id: 'log-1' });
    });

    afterEach(async () => {
        if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
        server = undefined;
    });

    it('stores a normal report with bounded fields', async () => {
        const url = await start();
        const res = await post(url, {
            type: 'FRONTEND_ERROR', severity: 'error', message: 'boom',
            endpoint: '/reset-password?token=abc123&lang=tr',
            metadata: { componentStack: 'at App', url: 'https://app.neryth.com/verify-email?token=secret' },
        });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });
        const data = mocks.prisma.errorTrackingLog.create.mock.calls[0][0].data;
        expect(data.endpoint).toBe('/reset-password?token=[REDACTED]&lang=tr');
        expect(data.metadata).toEqual({
            componentStack: 'at App',
            url: 'https://app.neryth.com/verify-email?token=[REDACTED]',
        });
    });

    it('redacts a token in the URL, a JWT in the message and an e-mail in the stack before storing', async () => {
        const url = await start();
        const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJ1LTEifQ.c2lnbmF0dXJlLXZhbHVl';
        const resetToken = 'Zq8xLmN3pR7sT1vW5yA9bC2dE6fG0hJ4kQ';
        await post(url, {
            message: `Request failed with ${jwt}`,
            stackTrace: 'Error: boom\n    at submit (profile for ada@acme.test)',
            endpoint: `/invite/${resetToken}?access_token=at-secret-1&lang=tr`,
            metadata: { url: `https://app.neryth.com/reset-password?token=meta-secret-2#code=frag-secret-3`, note: `owner ada@acme.test sent ${jwt}` },
        });

        const data = mocks.prisma.errorTrackingLog.create.mock.calls[0][0].data;
        expect(data.message).toBe('Request failed with [REDACTED]');
        expect(data.stackTrace).toBe('Error: boom\n    at submit (profile for [email])');
        expect(data.endpoint).toBe('/invite/[REDACTED]?access_token=[REDACTED]&lang=tr');
        expect(data.metadata).toEqual({
            url: 'https://app.neryth.com/reset-password?token=[REDACTED]#[REDACTED]',
            note: 'owner [email] sent [REDACTED]',
        });
        const stored = JSON.stringify(data);
        for (const secret of [jwt, resetToken, 'at-secret-1', 'meta-secret-2', 'frag-secret-3', 'ada@acme.test']) {
            expect(stored).not.toContain(secret);
        }
    });

    it('keeps client-chosen types in the FRONTEND_ namespace so a report cannot pose as a server error', async () => {
        const url = await start();
        for (const [type, stored] of [['SERVER_ERROR', 'FRONTEND_ERROR'], ['LOGIN_FAILED', 'FRONTEND_ERROR'], [42, 'FRONTEND_ERROR'], ['FRONTEND_CHUNK_LOAD', 'FRONTEND_CHUNK_LOAD'], ['frontend_error', 'FRONTEND_ERROR']] as const) {
            mocks.prisma.errorTrackingLog.create.mockClear();
            await post(url, { type, message: 'boom' });
            expect(mocks.prisma.errorTrackingLog.create.mock.calls[0][0].data.type).toBe(stored);
        }
    });

    it('rejects a body above the route limit before touching the database', async () => {
        const url = await start();
        const res = await post(url, { message: 'x'.repeat(ERROR_REPORT_MAX_BODY_BYTES + 1) });

        expect(res.status).toBe(413);
        expect(await res.json()).toEqual({
            success: false, error: { code: 'PAYLOAD_TOO_LARGE', message: 'Error report is too large' },
        });
        expect(mocks.prisma.errorTrackingLog.create).not.toHaveBeenCalled();
    });

    it('returns the standard error envelope when message is missing', async () => {
        const url = await start();
        const res = await post(url, { type: 'FRONTEND_ERROR' });

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({
            success: false, error: { code: 'VALIDATION_ERROR', message: 'message is required' },
        });
    });

    it('drops oversized or deeply nested metadata instead of storing it', async () => {
        const url = await start();
        await post(url, { message: 'a', metadata: { blob: 'y'.repeat(5 * 1024) } });
        await post(url, { message: 'b', metadata: { a: { b: { c: { d: 1 } } } } });
        await post(url, { message: 'c', metadata: ['not', 'an', 'object'] });

        for (const call of mocks.prisma.errorTrackingLog.create.mock.calls) {
            expect(call[0].data.metadata).toBe(Prisma.DbNull);
        }
        expect(mocks.prisma.errorTrackingLog.create).toHaveBeenCalledTimes(3);
    });

    it('enforces the per-IP limit', async () => {
        const url = await start({ perIpLimit: 2, globalLimit: 100 });
        expect((await post(url, { message: '1' })).status).toBe(200);
        expect((await post(url, { message: '2' })).status).toBe(200);
        const limited = await post(url, { message: '3' });
        expect(limited.status).toBe(429);
        expect(await limited.json()).toMatchObject({ error: { code: 'RATE_LIMIT_EXCEEDED' } });
        expect((await post(url, { message: '4' }, '198.51.100.7')).status).toBe(200);
    });

    it('enforces a global cap across distinct source IPs', async () => {
        const url = await start({ perIpLimit: 10, globalLimit: 3 });
        const statuses: number[] = [];
        for (let i = 0; i < 5; i += 1) {
            statuses.push((await post(url, { message: `m${i}` }, `192.0.2.${i + 1}`)).status);
        }
        expect(statuses).toEqual([200, 200, 200, 429, 429]);
        expect(mocks.prisma.errorTrackingLog.create).toHaveBeenCalledTimes(3);
    });

    it('does not leak internals when the write fails', async () => {
        mocks.prisma.errorTrackingLog.create.mockRejectedValueOnce(new Error('db down'));
        const url = await start();
        const res = await post(url, { message: 'x' });
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({
            success: false, error: { code: 'ERROR_REPORT_FAILED', message: 'Could not record error report' },
        });
    });
});

describe('error report helpers', () => {
    it('keeps shallow metadata within limits', () => {
        expect(boundErrorReportMetadata({ a: { b: { c: 1 } } })).toEqual({ a: { b: { c: 1 } } });
        expect(boundErrorReportMetadata({ a: { b: { c: { d: 1 } } } })).toBeNull();
        expect(boundErrorReportMetadata('string')).toBeNull();
        expect(boundErrorReportMetadata(null)).toBeNull();
    });

    it('redacts only token-like query parameters and keeps the fragment', () => {
        expect(redactSensitiveQueryParams('/auth/callback?code=xyz&state=s1&next=%2Fhome#top'))
            .toBe('/auth/callback?code=[REDACTED]&state=[REDACTED]&next=%2Fhome#top');
        expect(redactSensitiveQueryParams('/plain/path')).toBe('/plain/path');
        expect(redactSensitiveQueryParams('/x?Token=1')).toBe('/x?Token=[REDACTED]');
    });
});
