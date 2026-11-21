import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const SECRET = 's'.repeat(40);
vi.mock('../config', () => ({ config: { jwtSecret: 's'.repeat(40) } }));

import {
    FORGOT_PASSWORD_GENERIC_MESSAGE,
    clientIpKey,
    forgotPasswordEmailLimiter,
    generalKeyGenerator,
    tenantKeyGenerator,
} from './rateLimitHelpers';

type ReqInit = { ip?: string; tenantId?: string; cookie?: string; bearer?: string; remote?: string };
const req = ({ ip = '203.0.113.7', tenantId, cookie, bearer, remote }: ReqInit = {}) => ({
    ip,
    tenantId,
    socket: { remoteAddress: remote },
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
    cookies: cookie ? { access_token: cookie } : {},
}) as unknown as Request;

const sign = (claims: object, secret = SECRET, options: jwt.SignOptions = { expiresIn: 900 }) =>
    jwt.sign(claims, secret, { algorithm: 'HS256', ...options });

describe('IP-based keys', () => {
    it('shares one bucket across an IPv6 /56 and splits different /56s; IPv4 is untouched', () => {
        const a = clientIpKey(req({ ip: '2001:db8:aaaa:bb01::1' }));
        expect(clientIpKey(req({ ip: '2001:db8:aaaa:bb02:ffff::9' }))).toBe(a);
        expect(clientIpKey(req({ ip: '2001:db8:aaaa:bc01::1' }))).not.toBe(a);
        expect(clientIpKey(req({ ip: '203.0.113.7' }))).toBe('203.0.113.7');
    });

    it('falls back to the socket address and then to a fixed token', () => {
        expect(clientIpKey(req({ ip: '', remote: '198.51.100.2' }))).toBe('198.51.100.2');
        expect(clientIpKey(req({ ip: '' }))).toBe('unknown');
    });

    it('prefixes the tenant, or "global" on shared hosts', () => {
        expect(tenantKeyGenerator(req({ tenantId: 't1' }))).toBe('t1:203.0.113.7');
        expect(tenantKeyGenerator(req())).toBe('global:203.0.113.7');
    });
});

describe('generalKeyGenerator', () => {
    it('keys a request with a valid access token (cookie or bearer) by user', () => {
        const token = sign({ type: 'user', userId: 'u1', companyId: 'c1' });
        expect(generalKeyGenerator(req({ tenantId: 't1', cookie: token }))).toBe('t1:user:u1');
        expect(generalKeyGenerator(req({ bearer: token }))).toBe('global:user:u1');
        const impersonation = sign({ type: 'impersonation', userId: 'u2', companyId: 'c1' });
        expect(generalKeyGenerator(req({ cookie: impersonation }))).toBe('global:user:u2');
    });

    it('gives users behind one egress IP separate budgets', () => {
        const one = generalKeyGenerator(req({ cookie: sign({ type: 'user', userId: 'u1' }) }));
        const two = generalKeyGenerator(req({ cookie: sign({ type: 'user', userId: 'u2' }) }));
        expect(one).not.toBe(two);
    });

    it.each([
        ['forged signature', () => sign({ type: 'user', userId: 'victim' }, 'x'.repeat(40))],
        ['expired', () => sign({ type: 'user', userId: 'u1' }, SECRET, { expiresIn: -10 })],
        ['unsigned (alg none)', () => jwt.sign({ type: 'user', userId: 'u1' }, '', { algorithm: 'none' })],
        ['wrong token type', () => sign({ type: 'admin', userId: 'u1' })],
        ['no user id', () => sign({ type: 'user' })],
        ['garbage', () => 'not-a-jwt'],
    ])('falls back to the IP key for a %s token', (_label, make) => {
        expect(generalKeyGenerator(req({ tenantId: 't1', cookie: make() }))).toBe('t1:203.0.113.7');
    });

    it('falls back to the IP key without a token and normalises IPv6 /56', () => {
        expect(generalKeyGenerator(req())).toBe('global:203.0.113.7');
        expect(generalKeyGenerator(req({ ip: '2001:db8:aaaa:bb01::1' })))
            .toBe(generalKeyGenerator(req({ ip: '2001:db8:aaaa:bb02::2' })));
    });
});

describe('forgotPasswordEmailLimiter', () => {
    async function start() {
        const app = express();
        app.use(express.json());
        const sent: string[] = [];
        app.post('/forgot-password', forgotPasswordEmailLimiter, (request, res) => {
            sent.push(request.body.email);
            res.json({ success: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
        });
        const server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve) => server.once('listening', resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/forgot-password`;
        const post = (email: unknown) => fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email }),
        });
        return { server, sent, post };
    }

    it('answers the 4th request for an address with the same generic body and sends nothing', async () => {
        const { server, sent, post } = await start();
        const email = `${randomUUID()}@example.com`;
        try {
            const bodies: unknown[] = [];
            for (let attempt = 0; attempt < 5; attempt++) {
                const res = await post(attempt % 2 ? email.toUpperCase() : email);
                expect(res.status).toBe(200);
                bodies.push(await res.json());
            }
            expect(sent).toHaveLength(3);
            expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
            expect(bodies[4]).toEqual({ success: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });

            const other = await post(`${randomUUID()}@example.com`);
            expect(other.status).toBe(200);
            await other.json();
            expect(sent).toHaveLength(4);
        } finally {
            server.close();
        }
    });

    it('does not count requests without a usable address', async () => {
        const { server, sent, post } = await start();
        try {
            for (let attempt = 0; attempt < 5; attempt++) {
                const res = await post(attempt % 2 ? 'not-an-email' : undefined);
                await res.json();
            }
            expect(sent).toHaveLength(5);
        } finally {
            server.close();
        }
    });
});
