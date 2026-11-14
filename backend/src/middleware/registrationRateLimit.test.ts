import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    registrationEmailRateLimitKey,
    registrationIpRateLimitKey,
    registrationRateLimitHandler,
    registrationEmailLimiter,
    isRegistrationConfigRead,
} from './registrationRateLimit';

describe('registration rate limit', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('limits canonical email retries while invalid addresses do not consume a shared bucket', async () => {
        vi.stubEnv('SELF_REGISTRATION_HMAC_SECRET', 'h'.repeat(32));
        const app = express();
        app.use(express.json());
        app.post('/register', registrationEmailLimiter, (_req, res) => res.status(200).json({ accepted: true }));
        const server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve, reject) => {
            server.once('listening', resolve);
            server.once('error', reject);
        });
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/register`;
        const send = (email: string) => fetch(url, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email }), signal: AbortSignal.timeout(5000),
        });
        try {
            for (let attempt = 0; attempt < 7; attempt++) {
                const invalid = await send('not-an-email');
                expect(invalid.status).toBe(200);
                await invalid.json();
            }
            const email = `${randomUUID()}@example.com`;
            for (let attempt = 0; attempt < 5; attempt++) {
                const allowed = await send(attempt % 2 ? email.toUpperCase() : email);
                expect(allowed.status).toBe(200);
                await allowed.json();
            }
            const limited = await send(email);
            expect(limited.status).toBe(429);
            expect(await limited.json()).toMatchObject({ error: { code: 'REGISTRATION_RATE_LIMITED' } });
            const independent = await send(`${randomUUID()}@example.com`);
            expect(independent.status).toBe(200);
            await independent.json();
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });
    it('exempts only the public GET /config mode lookup from the registration budget', () => {
        expect(isRegistrationConfigRead({ method: 'GET', path: '/config' } as never)).toBe(true);
        expect(isRegistrationConfigRead({ method: 'POST', path: '/config' } as never)).toBe(false);
        expect(isRegistrationConfigRead({ method: 'GET', path: '/' } as never)).toBe(false);
    });

    it('uses the same dedicated limiter on legacy and canonical aliases', () => {
        const source = readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8');
        expect(source).toContain("app.use('/api/register', registrationIpLimiter, registrationEmailLimiter);");
        expect(source).toContain("app.use('/api/v1/register', registrationIpLimiter, registrationEmailLimiter);");
    });

    it('enforces independent IP and canonical-email buckets without exposing the email', () => {
        process.env.SELF_REGISTRATION_HMAC_SECRET = 'h'.repeat(32);
        const first = registrationEmailRateLimitKey({ ip: '203.0.113.4', body: { email: 'Pilot@Example.com' } } as never);
        const second = registrationEmailRateLimitKey({ ip: '198.51.100.9', body: { email: 'pilot@example.com' } } as never);
        expect(first).toBe(second);
        expect(first).not.toContain('pilot@example.com');
        expect(first).toMatch(/^email:[a-f0-9]{64}$/);
        expect(registrationIpRateLimitKey({ ip: '203.0.113.4' } as never)).toBe('ip:203.0.113.4');
        expect(registrationEmailRateLimitKey({ ip: '203.0.113.4', body: {} } as never)).toBeNull();
        delete process.env.SELF_REGISTRATION_HMAC_SECRET;
    });

    it('fails closed on an invalid canonical email and returns the public 429 contract', () => {
        process.env.SELF_REGISTRATION_HMAC_SECRET = 'h'.repeat(32);
        expect(registrationEmailRateLimitKey({ body: { email: 'not-an-email' } } as never)).toBeNull();

        const json = vi.fn();
        const status = vi.fn(() => ({ json }));
        registrationRateLimitHandler({} as never, { status } as never);

        expect(status).toHaveBeenCalledWith(429);
        expect(json).toHaveBeenCalledWith({
            success: false,
            error: {
                code: 'REGISTRATION_RATE_LIMITED',
                message: 'Too many registration attempts. Please try again later.',
            },
        });
        delete process.env.SELF_REGISTRATION_HMAC_SECRET;
    });
});
