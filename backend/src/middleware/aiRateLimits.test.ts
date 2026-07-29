import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
    aiRateLimitBurst,
    aiRateLimitDaily,
} from './aiRateLimits';

async function listen(app: express.Express): Promise<{
    server: Server;
    origin: string;
}> {
    return new Promise((resolve) => {
        const server = app.listen(0, '127.0.0.1', () => {
            const address = server.address() as AddressInfo;
            resolve({
                server,
                origin: `http://127.0.0.1:${address.port}`,
            });
        });
    });
}

async function close(server: Server): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        server.close((error) => {
            if (error) reject(error);
            else resolve();
        });
    });
}

describe('shared cost-bearing AI rate limits', () => {
    const servers: Server[] = [];

    afterEach(async () => {
        await Promise.all(servers.splice(0).map(close));
    });

    it('rejects the sixth request even when the actor alternates AI routes', async () => {
        const app = express();
        let key = '';
        app.use((req, _res, next) => {
            key = req.ip || 'anon';
            next();
        });
        const ok = (_req: express.Request, res: express.Response) =>
            res.json({ success: true });
        app.get('/ai/embed-document', aiRateLimitBurst, aiRateLimitDaily, ok);
        app.get('/manuals/manual-1/rag-retry', aiRateLimitBurst, aiRateLimitDaily, ok);
        const { server, origin } = await listen(app);
        servers.push(server);

        const statuses: number[] = [];
        for (let index = 0; index < 6; index += 1) {
            const path = index % 2 === 0
                ? '/ai/embed-document'
                : '/manuals/manual-1/rag-retry';
            statuses.push((await fetch(`${origin}${path}`)).status);
        }
        const limited = await fetch(`${origin}/manuals/manual-1/rag-retry`);

        // The loop's sixth request is the first denial. The extra request lets
        // us assert the stable public error contract as well.
        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
        expect(limited.status).toBe(429);
        await expect(limited.json()).resolves.toEqual({
            error: {
                code: 'AI_BURST_LIMIT',
                message: 'Too many AI requests. Please try again shortly.',
            },
        });

        await aiRateLimitBurst.resetKey(key);
        await aiRateLimitDaily.resetKey(key);
    });

    it('rejects the 101st daily cost-bearing request', async () => {
        const app = express();
        let key = '';
        app.use((req, _res, next) => {
            key = req.ip || 'anon';
            next();
        });
        app.get('/cost-bearing', aiRateLimitDaily, (_req, res) => {
            res.json({ success: true });
        });
        const { server, origin } = await listen(app);
        servers.push(server);

        for (let index = 0; index < 100; index += 1) {
            expect((await fetch(`${origin}/cost-bearing`)).status).toBe(200);
        }
        const limited = await fetch(`${origin}/cost-bearing`);

        expect(limited.status).toBe(429);
        await expect(limited.json()).resolves.toEqual({
            error: {
                code: 'AI_DAILY_LIMIT',
                message: 'Daily AI request limit reached. Please try again tomorrow.',
            },
        });

        await aiRateLimitDaily.resetKey(key);
    });
});
