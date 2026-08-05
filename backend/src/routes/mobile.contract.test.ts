import express from 'express';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { MobilePushRegistrationSchema } from '@neryth/shared/mobile';
import router, { createMobilePublicLimiter } from './mobile';
import { MOBILE_CHALLENGE_TOKEN_MAX_LENGTH } from '../services/mobileTokenService';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe('mobile route contract', () => {
    it('exposes the exact nineteen route/method pairs', () => {
        const routes = (router as any).stack
            .filter((entry: any) => entry.route)
            .map((entry: any) => `${Object.keys(entry.route.methods)[0].toUpperCase()} ${entry.route.path}`);
        expect(routes).toEqual([
            'POST /auth/workspace',
            'POST /auth/challenge',
            'POST /auth/login',
            'POST /auth/refresh',
            'POST /auth/logout',
            'GET /me',
            'POST /devices',
            'DELETE /devices/:deviceId',
            'PUT /devices/:deviceId/push-token',
            'POST /bootstrap',
            'POST /offline-lease/refresh',
            'POST /sync/batches',
            'GET /sync/batches/:batchId',
            'GET /sync/changes',
            'POST /attachments/init',
            'POST /attachments/:attachmentId/complete',
            'DELETE /attachments/:attachmentId',
            'POST /privacy/deletion-requests',
            'GET /privacy/deletion-requests/current',
        ]);
        const routeIndex = fs.readFileSync(path.resolve(__dirname, 'index.ts'), 'utf8');
        expect(routeIndex).toContain("router.use('/v1/mobile', mobileRoutes)");
        expect(routeIndex).not.toContain("v1.use('/mobile', mobileRoutes)");
    });

    it('keeps the privacy-status credential route-isolated from ordinary mobile authorization', () => {
        const routeSource = fs.readFileSync(path.resolve(__dirname, 'mobile.ts'), 'utf8');
        expect(routeSource).toContain("router.get('/privacy/deletion-requests/current', route(");
        expect(routeSource).not.toContain("router.get('/privacy/deletion-requests/current', authenticateMobile");
        expect(routeSource).toContain("disconnectPersonnelSockets(auth.user.companyId, [auth.user.id], 'account-deletion-requested')");
        expect(routeSource).toContain('invalidateUserCache(auth.user.id)');
        for (const routePath of ['/me', '/sync/batches/:batchId', '/sync/changes']) {
            expect(routeSource).toContain(`router.get('${routePath}', authenticateMobile`);
        }
        expect(routeSource).toContain("router.post('/auth/refresh', mobileRefreshLimiter");
    });

    it('loads and executes the real @neryth/shared/mobile runtime schema from the file dependency', () => {
        const registration = {
            protocolVersion: 1,
            schemaVersion: 1,
            deviceId: '00000000-0000-4000-8000-000000000003',
            platform: 'APNS',
            token: 'native-push-token',
            registeredAt: '2026-08-04T20:00:00.000Z',
        };
        expect(MobilePushRegistrationSchema.parse(registration)).toEqual(registration);
        expect(() => MobilePushRegistrationSchema.parse({ ...registration, companyId: 'client-authority' })).toThrow();
    });

    it('uses the token service challenge ceiling at the login route boundary', () => {
        const routeSource = fs.readFileSync(path.resolve(__dirname, 'mobile.ts'), 'utf8');
        expect(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH).toBeGreaterThan(0);
        expect(routeSource).toContain("requiredString(body, 'challengeToken', MOBILE_CHALLENGE_TOKEN_MAX_LENGTH)");
        expect(routeSource).not.toContain("requiredString(body, 'challengeToken', 12_288)");
    });

    it('enforces the dedicated limiter with a canonical error shape', async () => {
        const app = express();
        app.set('trust proxy', 1);
        app.post('/login', createMobilePublicLimiter(2), (_req, res) => res.json({ ok: true }));
        const server = app.listen(0);
        servers.push(server);
        await new Promise<void>((resolve) => server.once('listening', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed');
        const url = `http://127.0.0.1:${address.port}/login`;

        expect((await fetch(url, { method: 'POST' })).status).toBe(200);
        expect((await fetch(url, { method: 'POST' })).status).toBe(200);
        const limited = await fetch(url, { method: 'POST' });
        expect(limited.status).toBe(429);
        expect(await limited.json()).toEqual({
            error: {
                code: 'MOBILE_AUTH_RATE_LIMITED',
                message: 'Mobile authentication is temporarily unavailable',
            },
        });
    });
});
