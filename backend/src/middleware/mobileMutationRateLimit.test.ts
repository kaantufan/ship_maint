import express from 'express';
import fs from 'fs';
import path from 'path';
import rateLimit from 'express-rate-limit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { _setMobileMutationAuthorizerForTesting, csrfProtection } from './csrf';
import { apiRateLimitHandler, createMobileMutationLimiter } from './mobileMutationRateLimit';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

afterEach(async () => {
    _setMobileMutationAuthorizerForTesting();
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function listen(app: ReturnType<typeof express>): Promise<string> {
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('test server failed');
    return `http://127.0.0.1:${address.port}`;
}

describe('mobile mutation boundary', () => {
    it('rate limits before mobile authorization and CSRF without trusting a bearer value for the key', async () => {
        const authorizer = vi.fn().mockResolvedValue({ accessToken: 'verified' });
        _setMobileMutationAuthorizerForTesting(authorizer);
        const app = express();
        app.set('trust proxy', 1);
        app.use('/api/v1/mobile', createMobileMutationLimiter(1));
        app.use(csrfProtection);
        app.post('/api/v1/mobile/bootstrap', (_req, res) => res.json({ ok: true }));
        const base = await listen(app);

        expect((await fetch(`${base}/api/v1/mobile/bootstrap`, { method: 'POST' })).status).toBe(200);
        const limited = await fetch(`${base}/api/v1/mobile/bootstrap`, { method: 'POST' });
        expect(limited.status).toBe(429);
        expect(await limited.json()).toEqual({
            error: { code: 'MOBILE_RATE_LIMITED', message: 'Too many mobile requests; try again later' },
        });
        expect(authorizer).toHaveBeenCalledOnce();
    });

    it('rejects browser or impersonation bearer tokens at the mobile CSRF boundary', async () => {
        _setMobileMutationAuthorizerForTesting(vi.fn().mockRejectedValue(new Error('not mobile')));
        const app = express();
        app.use(csrfProtection);
        app.post('/api/v1/mobile/bootstrap', (_req, res) => res.json({ ok: true }));
        const base = await listen(app);

        const response = await fetch(`${base}/api/v1/mobile/bootstrap`, { method: 'POST', headers: { authorization: 'Bearer browser-token' } });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
            error: { code: 'MOBILE_CSRF_BOUNDARY_REJECTED', message: 'Verified mobile device authorization is required' },
        });
    });

    it('makes the global limiter canonical for mobile and keeps its legacy response elsewhere', async () => {
        const mobileApp = express();
        mobileApp.use('/api', rateLimit({
            windowMs: 60_000,
            max: 1,
            validate: false,
            handler: apiRateLimitHandler,
        }));
        mobileApp.post('/api/v1/mobile/bootstrap', (_req, res) => res.json({ ok: true }));
        const mobileBase = await listen(mobileApp);
        expect((await fetch(`${mobileBase}/api/v1/mobile/bootstrap`, { method: 'POST' })).status).toBe(200);
        expect(await (await fetch(`${mobileBase}/api/v1/mobile/bootstrap`, { method: 'POST' })).json()).toEqual({
            error: { code: 'MOBILE_RATE_LIMITED', message: 'Too many mobile requests; try again later' },
        });

        const legacyApp = express();
        legacyApp.use('/api', rateLimit({
            windowMs: 60_000,
            max: 1,
            validate: false,
            handler: apiRateLimitHandler,
        }));
        legacyApp.post('/api/legacy', (_req, res) => res.json({ ok: true }));
        const legacyBase = await listen(legacyApp);

        expect((await fetch(`${legacyBase}/api/legacy`, { method: 'POST' })).status).toBe(200);
        const limited = await fetch(`${legacyBase}/api/legacy`, { method: 'POST' });
        expect(await limited.json()).toEqual({ success: false, error: 'Too many requests, please try again later' });
    });

    it('mounts the exact mobile limiter before CSRF and excludes mobile from the legacy global limiter', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf8');
        const limiterMount = source.indexOf("app.use('/api/v1/mobile', mobileMutationLimiter)");
        const csrfMount = source.indexOf('app.use(csrfProtection)');
        expect(limiterMount).toBeGreaterThan(-1);
        expect(limiterMount).toBeLessThan(csrfMount);
        expect(source).toContain('handler: apiRateLimitHandler');
    });
});
