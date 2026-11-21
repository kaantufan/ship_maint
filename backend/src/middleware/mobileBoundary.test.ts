import express from 'express';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import * as sharedMobile from '@neryth/shared/mobile';
import {
    MOBILE_MAX_BATCH_OPERATIONS,
    MOBILE_MAX_PAYLOAD_BYTES,
    MOBILE_MAX_REQUEST_BODY_BYTES,
    inspectMobileJsonStructure,
    isMobileApiRequest,
    mobileJsonBody,
    mobileResponseBoundary,
    toCanonicalMobileErrorBody,
} from './mobileBoundary';

const shared = sharedMobile as unknown as Record<string, unknown>;
const CanonicalApiErrorSchema = shared.CanonicalApiErrorSchema as { safeParse(value: unknown): { success: boolean } };
const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function listen(app: ReturnType<typeof express>): Promise<string> {
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('mobile boundary helpers', () => {
    it('derives its limits from the shared mobile contract', () => {
        expect(MOBILE_MAX_PAYLOAD_BYTES).toBe(shared.MOBILE_MAX_PAYLOAD_BYTES);
        expect(MOBILE_MAX_BATCH_OPERATIONS).toBe(shared.MOBILE_MAX_BATCH_OPERATIONS);
        expect(MOBILE_MAX_REQUEST_BODY_BYTES).toBe(1_048_576 + 50 * 8_192 + 16_384);
    });

    it('recognizes exactly the paths Express dispatches to the mobile router', () => {
        const req = (originalUrl: string) => ({ originalUrl }) as express.Request;
        expect(isMobileApiRequest(req('/api/v1/mobile'))).toBe(true);
        expect(isMobileApiRequest(req('/api/v1/mobile/'))).toBe(true);
        expect(isMobileApiRequest(req('/api/v1/mobile/sync/batches?x=1'))).toBe(true);
        expect(isMobileApiRequest(req('/API/V1/MOBILE/me'))).toBe(true);
        expect(isMobileApiRequest(req('/api/v1/mobilex'))).toBe(false);
        expect(isMobileApiRequest(req('/api/mobile/me'))).toBe(false);
        expect(isMobileApiRequest(req('/mobile-private/x'))).toBe(false);
    });

    it('canonicalizes every legacy error shape into the strict mobile schema', () => {
        const cases: Array<[number, unknown, string]> = [
            [403, { success: false, error: 'CSRF token missing' }, 'MOBILE_FORBIDDEN'],
            [404, { success: false, error: { code: 'NOT_FOUND', message: 'Company not found' } }, 'NOT_FOUND'],
            [403, { success: false, error: 'Suspended', code: 'TENANT_SUSPENDED' }, 'TENANT_SUSPENDED'],
            [413, { success: false, error: 'Payload too large' }, 'MOBILE_PAYLOAD_TOO_LARGE'],
            [429, { success: false, error: 'Too many requests' }, 'MOBILE_RATE_LIMITED'],
            [500, { error: { code: 'lower-case', message: '' } }, 'MOBILE_INTERNAL_ERROR'],
            [400, 'plain text', 'MOBILE_REQUEST_INVALID'],
            [400, null, 'MOBILE_REQUEST_INVALID'],
            [418, { error: { code: 'X', message: 'm'.repeat(5_000), details: 'not-an-object' } }, 'X'],
        ];
        for (const [status, body, code] of cases) {
            const canonical = toCanonicalMobileErrorBody(status, body) as { error: { code: string; message: string } };
            expect(CanonicalApiErrorSchema.safeParse(canonical).success).toBe(true);
            expect(canonical.error.code).toBe(code);
            expect(canonical.error.message.length).toBeLessThanOrEqual(1_000);
        }
        const already = { error: { code: 'MOBILE_DEVICE_REVOKED', message: 'Revoked', details: { a: 1 } } };
        expect(toCanonicalMobileErrorBody(401, already)).toBe(already);
    });

    it('detects depth and prototype keys iteratively without mutating input', () => {
        let deep: unknown = 1;
        for (let i = 0; i < 100_000; i++) deep = [deep];
        expect(inspectMobileJsonStructure(deep, 32)).toBe('TOO_DEEP');
        expect(inspectMobileJsonStructure({ a: [{ b: { c: 1 } }] }, 3)).toBe('OK');
        expect(inspectMobileJsonStructure({ a: [{ b: { c: {} } }] }, 3)).toBe('TOO_DEEP');
        for (const key of ['__proto__', 'constructor', 'prototype']) {
            expect(inspectMobileJsonStructure(JSON.parse(`{"x":[{"${key}":{}}]}`))).toBe('FORBIDDEN_KEY');
        }
    });

    it('adds contract headers and canonical bodies only on mobile paths, leaving success bodies intact', async () => {
        const app = express();
        app.use(mobileResponseBoundary);
        app.use(mobileJsonBody);
        app.use(express.json({ limit: '10mb' }));
        app.post('/api/v1/mobile/ok', (req, res) => res.status(201).json({ echoed: req.body }));
        app.post('/api/v1/mobile/legacy', (_req, res) => res.status(403).json({ success: false, error: 'CSRF token missing' }));
        app.post('/api/other', (_req, res) => res.status(403).json({ success: false, error: 'CSRF token missing' }));
        const base = await listen(app);
        const headers = { 'content-type': 'application/json', 'x-neryth-mobile-contract-version': '2' };

        const ok = await fetch(`${base}/api/v1/mobile/ok`, { method: 'POST', headers, body: '{"a":"<b>"}' });
        expect(ok.status).toBe(201);
        expect(ok.headers.get('x-neryth-mobile-contract-version')).toBe('2');
        expect(await ok.json()).toEqual({ echoed: { a: '<b>' } });

        const legacy = await fetch(`${base}/api/v1/mobile/legacy`, { method: 'POST', headers, body: '{}' });
        expect(legacy.headers.get('x-neryth-mobile-contract-version')).toBe('2');
        expect(await legacy.json()).toEqual({ error: { code: 'MOBILE_FORBIDDEN', message: 'CSRF token missing' } });

        const other = await fetch(`${base}/api/other`, { method: 'POST', headers, body: '{}' });
        expect(other.headers.get('x-neryth-mobile-contract-version')).toBeNull();
        expect(await other.json()).toEqual({ success: false, error: 'CSRF token missing' });

        const tooLarge = await fetch(`${base}/api/v1/mobile/ok`, {
            method: 'POST', headers, body: JSON.stringify({ p: 'x'.repeat(MOBILE_MAX_REQUEST_BODY_BYTES) }),
        });
        expect(tooLarge.status).toBe(413);
        expect(((await tooLarge.json()) as { error: { code: string } }).error.code).toBe('MOBILE_PAYLOAD_TOO_LARGE');

        // Non-mobile routes keep the generic 10mb parser.
        const nonMobileLarge = await fetch(`${base}/api/other`, {
            method: 'POST', headers, body: JSON.stringify({ p: 'x'.repeat(MOBILE_MAX_REQUEST_BODY_BYTES) }),
        });
        expect(nonMobileLarge.status).toBe(403);
    });
});
