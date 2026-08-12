import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { _setMobileMutationAuthorizerForTesting, csrfProtection } from './csrf';
import { createMobileMutationLimiter } from './mobileMutationRateLimit';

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
});
