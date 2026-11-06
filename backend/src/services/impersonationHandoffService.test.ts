import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    config: { nodeEnv: 'development', jwtSecret: 'test-secret-key-at-least-16-chars', appUrl: 'https://app.neryth.test/' },
    redis: null as null | { status: string; set: ReturnType<typeof vi.fn>; getdel: ReturnType<typeof vi.fn> },
}));

vi.mock('../config', () => ({ config: mocks.config }));
vi.mock('../queues', () => ({ getRedisConnection: () => mocks.redis }));

import {
    IMPERSONATION_HANDOFF_TTL_MS,
    ImpersonationHandoffUnavailableError,
    consumeImpersonationHandoff,
    impersonationHandoffUrl,
    issueImpersonationHandoff,
    signImpersonationToken,
    type ImpersonationGrant,
} from './impersonationHandoffService';

const grant: ImpersonationGrant = {
    godAdminId: 'god-1',
    godSecurityVersion: 3,
    companyId: 'company-1',
    companyName: 'Acme',
    user: { id: 'user-1', email: 'admin@acme.test', name: 'Acme Admin', role: 'ADMIN', companyId: 'company-1' },
};

afterEach(() => {
    vi.useRealTimers();
    mocks.redis = null;
    mocks.config.nodeEnv = 'development';
});

describe('impersonation handoff', () => {
    it('hands the grant out exactly once', async () => {
        const { code } = await issueImpersonationHandoff(grant);

        await expect(consumeImpersonationHandoff(code)).resolves.toEqual(grant);
        await expect(consumeImpersonationHandoff(code)).resolves.toBeNull();
    });

    it('expires an unused code after the handoff window', async () => {
        vi.useFakeTimers();
        const { code } = await issueImpersonationHandoff(grant);
        vi.advanceTimersByTime(IMPERSONATION_HANDOFF_TTL_MS + 1);

        await expect(consumeImpersonationHandoff(code)).resolves.toBeNull();
    });

    it.each([undefined, '', 'short', 'x'.repeat(43) + '!', { code: 'object' }])('rejects malformed code %j', async (code) => {
        await expect(consumeImpersonationHandoff(code)).resolves.toBeNull();
    });

    it('stores only a hash of the code in Redis and takes it atomically', async () => {
        mocks.redis = { status: 'ready', set: vi.fn().mockResolvedValue('OK'), getdel: vi.fn().mockResolvedValue(JSON.stringify(grant)) };
        const { code } = await issueImpersonationHandoff(grant);

        const [key, , mode, ttl] = mocks.redis.set.mock.calls[0];
        expect(key).toMatch(/^impersonation:handoff:[0-9a-f]{64}$/);
        expect(key).not.toContain(code);
        expect([mode, ttl]).toEqual(['PX', IMPERSONATION_HANDOFF_TTL_MS]);

        await expect(consumeImpersonationHandoff(code)).resolves.toEqual(grant);
        expect(mocks.redis.getdel).toHaveBeenCalledWith(key);
    });

    it('fails closed in production when Redis is unavailable', async () => {
        mocks.config.nodeEnv = 'production';
        await expect(issueImpersonationHandoff(grant)).rejects.toBeInstanceOf(ImpersonationHandoffUnavailableError);
    });

    it('signs an impersonation token bound to the admin security version', () => {
        const claims = jwt.verify(signImpersonationToken(grant), mocks.config.jwtSecret) as Record<string, unknown>;

        expect(claims).toMatchObject({
            type: 'impersonation', isGodSession: true, userId: 'user-1', companyId: 'company-1', godAdminId: 'god-1', godSecurityVersion: 3,
        });
        expect((claims.exp as number) - (claims.iat as number)).toBe(15 * 60);
    });

    it('carries the code in the URL fragment of the tenant app', () => {
        expect(impersonationHandoffUrl('abc')).toBe('https://app.neryth.test/impersonate#code=abc');
    });
});
