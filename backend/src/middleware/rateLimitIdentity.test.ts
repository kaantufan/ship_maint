import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const secrets = vi.hoisted(() => ({
    user: 'u'.repeat(64),
    admin: 'a'.repeat(64),
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: secrets.user,
        adminJwtSecret: secrets.admin,
    },
}));

import { tenantIpRateLimitKey, tenantRateLimitKey } from './rateLimitIdentity';

function request(overrides: Partial<Request> & { tenantId?: string } = {}): Request {
    return {
        headers: {},
        cookies: {},
        ip: '203.0.113.40',
        ...overrides,
    } as Request;
}

describe('tenantRateLimitKey', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('uses tenant-scoped IPv4 fallback for anonymous requests', () => {
        expect(tenantRateLimitKey(request({ tenantId: 'company-1' })))
            .toBe('company-1:ip:203.0.113.40');
        expect(tenantRateLimitKey(request()))
            .toBe('global:ip:203.0.113.40');
    });

    it('normalizes anonymous IPv6 addresses into a shared subnet bucket', () => {
        const first = tenantRateLimitKey(request({
            tenantId: 'company-1',
            ip: '2001:db8:abcd:12::1',
        }));
        const second = tenantRateLimitKey(request({
            tenantId: 'company-1',
            ip: '2001:db8:abcd:12::ffff',
        }));
        expect(first).toBe('company-1:ip:2001:db8:abcd::/56');
        expect(second).toBe(first);
    });

    it('separates valid users behind the same tenant and IP', () => {
        const tokenA = jwt.sign({
            userId: 'user-a',
            companyId: 'company-1',
            type: 'user',
        }, secrets.user, { algorithm: 'HS256', expiresIn: '5m' });
        const tokenB = jwt.sign({
            userId: 'user-b',
            companyId: 'company-1',
            type: 'impersonation',
        }, secrets.user, { algorithm: 'HS256', expiresIn: '5m' });

        expect(tenantRateLimitKey(request({
            tenantId: 'company-1',
            cookies: { access_token: tokenA },
        }))).toBe('company-1:user:user-a');
        expect(tenantRateLimitKey(request({
            tenantId: 'company-1',
            headers: { authorization: `Bearer ${tokenB}` },
        }))).toBe('company-1:user:user-b');
    });

    it('uses a verified admin identity without confusing user and admin secrets', () => {
        const token = jwt.sign({
            adminId: 'admin-1',
            type: 'admin',
        }, secrets.admin, {
            algorithm: 'HS256',
            issuer: 'neryth-admin',
            audience: 'neryth-admin-api',
            expiresIn: '5m',
        });

        expect(tenantRateLimitKey(request({
            cookies: { admin_access_token: token },
        }))).toBe('global:admin:admin-1');
    });

    it('keeps forged, malformed, expired and incomplete tokens in the IP bucket', () => {
        const forged = jwt.sign({
            userId: 'attacker',
            companyId: 'company-1',
            type: 'user',
        }, 'f'.repeat(64), { algorithm: 'HS256' });
        const expired = jwt.sign({
            userId: 'user-1',
            companyId: 'company-1',
            type: 'user',
            exp: 1,
        }, secrets.user, { algorithm: 'HS256' });
        const incomplete = jwt.sign({
            userId: 'user-1',
            type: 'user',
        }, secrets.user, { algorithm: 'HS256' });

        for (const token of [forged, expired, incomplete, 'not-a-jwt']) {
            expect(tenantRateLimitKey(request({
                tenantId: 'company-1',
                headers: { authorization: `Bearer ${token}` },
            }))).toBe('company-1:ip:203.0.113.40');
        }
    });

    it('deduplicates cookie/header candidates and ignores non-bearer authorization', () => {
        const token = jwt.sign({
            userId: 'user-1',
            companyId: 'company-1',
            type: 'user',
        }, secrets.user, { algorithm: 'HS256' });
        expect(tenantRateLimitKey(request({
            tenantId: 'company-1',
            cookies: { access_token: token },
            headers: { authorization: `Bearer ${token}` },
        }))).toBe('company-1:user:user-1');
        expect(tenantRateLimitKey(request({
            headers: { authorization: 'Basic abc' },
        }))).toBe('global:ip:203.0.113.40');
    });

    it('keeps authentication buckets IP-scoped even when a valid token is supplied', () => {
        const token = jwt.sign({
            userId: 'user-a',
            companyId: 'company-1',
            type: 'user',
        }, secrets.user, { algorithm: 'HS256', expiresIn: '5m' });

        expect(tenantIpRateLimitKey(request({
            tenantId: 'company-1',
            headers: { authorization: `Bearer ${token}` },
        }))).toBe('company-1:ip:203.0.113.40');
    });
});
