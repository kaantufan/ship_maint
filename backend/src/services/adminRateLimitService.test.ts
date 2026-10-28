import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({ config: { nodeEnv: 'test' } }));

import {
    ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL,
    ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL_IP,
    ADMIN_LOGIN_WINDOW_MS,
    ADMIN_MFA_MAX_FAILURES_PER_ADMIN,
    ADMIN_MFA_MAX_FAILURES_PER_CHALLENGE,
    AdminAuthAttemptStoreUnavailableError,
    INCREMENT_WITH_TTL_SCRIPT,
    READ_COUNTERS_SCRIPT,
    createAdminAttemptStoreResolver,
    createAdminRateLimitService,
    createMemoryAdminAttemptStore,
    createRedisAdminAttemptStore,
    type RedisAttemptClient,
} from './adminRateLimitService';

function memoryService() {
    let now = 1_000_000;
    const store = createMemoryAdminAttemptStore(() => now);
    return {
        service: createAdminRateLimitService(() => store),
        advance: (ms: number) => { now += ms; },
        now: () => now,
    };
}

/** Minimal Redis double that understands the two Lua scripts the store sends. */
function fakeRedis(status = 'ready') {
    const values = new Map<string, { value: string; expiresAt: number | null }>();
    const client = {
        status,
        eval: vi.fn(async (script: string, numKeys: number, ...rest: Array<string | number>) => {
            const keys = rest.slice(0, numKeys) as string[];
            if (script === INCREMENT_WITH_TTL_SCRIPT) {
                const existing = values.get(keys[0]);
                const next = existing ? Number(existing.value) + 1 : 1;
                values.set(keys[0], { value: String(next), expiresAt: existing?.expiresAt ?? Number(rest[numKeys]) });
                return next;
            }
            if (script === READ_COUNTERS_SCRIPT) {
                return keys.flatMap((key) => {
                    const entry = values.get(key);
                    return entry ? [Number(entry.value), entry.expiresAt ?? -1] : [0, -2];
                });
            }
            throw new Error('unexpected script');
        }),
        set: vi.fn(async (key: string, value: string, _px: string, ttl: number, nx: string) => {
            if (nx === 'NX' && values.has(key)) return null;
            values.set(key, { value, expiresAt: ttl });
            return 'OK';
        }),
        del: vi.fn(async (...keys: string[]) => {
            keys.forEach((key) => values.delete(key));
            return keys.length;
        }),
    };
    return { client, values };
}

describe('admin password login attempt limits', () => {
    it('locks one email+IP pair after the pair budget and reports the remaining window', async () => {
        const { service, advance } = memoryService();
        for (let attempt = 0; attempt < ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL_IP; attempt += 1) {
            expect((await service.checkAdminLoginLimit('admin@example.test', '203.0.113.1')).allowed).toBe(true);
            await service.recordAdminLoginFailure('admin@example.test', '203.0.113.1');
        }
        advance(60_000);
        const blocked = await service.checkAdminLoginLimit('Admin@Example.test', '203.0.113.1');
        expect(blocked).toEqual({ allowed: false, retryAfterMs: ADMIN_LOGIN_WINDOW_MS - 60_000 });
        expect((await service.checkAdminLoginLimit('admin@example.test', '203.0.113.2')).allowed).toBe(true);

        advance(ADMIN_LOGIN_WINDOW_MS);
        expect((await service.checkAdminLoginLimit('admin@example.test', '203.0.113.1')).allowed).toBe(true);
    });

    it('caps credential failures per administrator email across IP addresses', async () => {
        const { service } = memoryService();
        for (let index = 0; index < ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL; index += 1) {
            await service.recordAdminLoginFailure('admin@example.test', `198.51.100.${index}`);
        }
        const fresh = await service.checkAdminLoginLimit('admin@example.test', '192.0.2.200');
        expect(fresh.allowed).toBe(false);
        expect(fresh.retryAfterMs).toBeGreaterThan(0);
        expect((await service.checkAdminLoginLimit('other@example.test', '192.0.2.200')).allowed).toBe(true);
    });

    it('does not let bot-verification failures lock the administrator out across IPs', async () => {
        const { service } = memoryService();
        for (let index = 0; index < ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL * 3; index += 1) {
            await service.recordAdminLoginFailure('admin@example.test', `198.51.100.${index}`, 'bot');
        }
        expect((await service.checkAdminLoginLimit('admin@example.test', '192.0.2.200')).allowed).toBe(true);
    });

    it('clears only the email+IP pair on success and keeps the cross-IP budget', async () => {
        const { service } = memoryService();
        for (let index = 0; index < ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL - 1; index += 1) {
            await service.recordAdminLoginFailure('admin@example.test', `198.51.100.${index}`);
        }
        await service.recordAdminLoginFailure('admin@example.test', '203.0.113.1');
        await service.clearAdminLoginFailures('admin@example.test', '203.0.113.1');
        expect((await service.checkAdminLoginLimit('admin@example.test', '203.0.113.1')).allowed).toBe(false);
    });
});

describe('admin MFA attempt limits', () => {
    const challenge = (jti: string, adminId = 'admin-1', expiresInMs = 5 * 60_000) => ({
        adminId, jti, expiresAtMs: 1_000_000 + expiresInMs,
    });

    it('spends a challenge after the per-challenge failure budget', async () => {
        const { service } = memoryService();
        const context = challenge('challenge-a');
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_FAILURES_PER_CHALLENGE; attempt += 1) {
            expect((await service.checkAdminMfaAttempt(context)).allowed).toBe(true);
            await service.recordAdminMfaFailure(context, 1_000_000);
        }
        expect(await service.checkAdminMfaAttempt(context)).toEqual({ allowed: false, reason: 'CHALLENGE_SPENT', retryAfterMs: 0 });
        expect((await service.checkAdminMfaAttempt(challenge('challenge-b'))).allowed).toBe(true);
    });

    it('locks the administrator across challenges after the per-admin budget', async () => {
        const { service } = memoryService();
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_FAILURES_PER_ADMIN; attempt += 1) {
            await service.recordAdminMfaFailure(challenge(`challenge-${attempt}`), 1_000_000);
        }
        const decision = await service.checkAdminMfaAttempt(challenge('challenge-new'));
        expect(decision).toMatchObject({ allowed: false, reason: 'ADMIN_LOCKED' });
        expect(decision.retryAfterMs).toBeGreaterThan(0);
        expect((await service.checkAdminMfaAttempt({ adminId: 'admin-1' })).allowed).toBe(false);
        expect((await service.checkAdminMfaAttempt(challenge('challenge-other', 'admin-2'))).allowed).toBe(true);

        await service.clearAdminMfaFailures('admin-1');
        expect((await service.checkAdminMfaAttempt(challenge('challenge-new'))).allowed).toBe(true);
    });

    it('lets exactly one completion claim a challenge and then reports it spent', async () => {
        const { service } = memoryService();
        const context = challenge('challenge-a');
        const claims = await Promise.all([
            service.consumeAdminMfaChallenge(context, 1_000_000),
            service.consumeAdminMfaChallenge(context, 1_000_000),
        ]);
        expect(claims.filter(Boolean)).toHaveLength(1);
        expect(await service.checkAdminMfaAttempt(context)).toMatchObject({ allowed: false, reason: 'CHALLENGE_SPENT' });
    });

    it('keeps the completion marker until the challenge token itself has expired', async () => {
        const { service, advance } = memoryService();
        const context = challenge('challenge-a', 'admin-1', 60_000);
        expect(await service.consumeAdminMfaChallenge(context, 1_000_000)).toBe(true);
        advance(59_000);
        expect(await service.consumeAdminMfaChallenge(context, 1_059_000)).toBe(false);
    });

    it('rejects identifiers that are not safe Redis key segments', async () => {
        const { service } = memoryService();
        await expect(service.checkAdminMfaAttempt({ adminId: 'admin-1', jti: 'bad key*' }))
            .rejects.toBeInstanceOf(AdminAuthAttemptStoreUnavailableError);
    });
});

describe('admin attempt store selection', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('fails closed in production when Redis is not connected', async () => {
        const resolve = createAdminAttemptStoreResolver({ connection: () => null, production: () => true });
        const service = createAdminRateLimitService(resolve);
        await expect(service.checkAdminLoginLimit('admin@example.test', '203.0.113.1'))
            .rejects.toBeInstanceOf(AdminAuthAttemptStoreUnavailableError);
        await expect(service.consumeAdminMfaChallenge({ adminId: 'admin-1', jti: 'challenge-a' }))
            .rejects.toBeInstanceOf(AdminAuthAttemptStoreUnavailableError);
    });

    it('fails closed in production when the Redis client is not ready', async () => {
        const { client } = fakeRedis('reconnecting');
        const resolve = createAdminAttemptStoreResolver({ connection: () => client as RedisAttemptClient, production: () => true });
        expect(() => resolve()).toThrow(AdminAuthAttemptStoreUnavailableError);
        expect(client.eval).not.toHaveBeenCalled();
    });

    it('falls back to a process-local store outside production when Redis is absent', async () => {
        const memory = createMemoryAdminAttemptStore();
        const resolve = createAdminAttemptStoreResolver({ connection: () => null, production: () => false, memory });
        expect(resolve()).toBe(memory);
    });

    it('shares counters through Redis so separate instances enforce one budget', async () => {
        const { client } = fakeRedis();
        const instanceA = createAdminRateLimitService(createAdminAttemptStoreResolver({
            connection: () => client as RedisAttemptClient, production: () => true,
        }));
        const instanceB = createAdminRateLimitService(createAdminAttemptStoreResolver({
            connection: () => client as RedisAttemptClient, production: () => true,
        }));
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_FAILURES_PER_ADMIN / 2; attempt += 1) {
            await instanceA.recordAdminMfaFailure({ adminId: 'admin-1' });
            await instanceB.recordAdminMfaFailure({ adminId: 'admin-1' });
        }
        expect(await instanceA.checkAdminMfaAttempt({ adminId: 'admin-1' })).toMatchObject({ allowed: false, reason: 'ADMIN_LOCKED' });
        expect(await instanceA.consumeAdminMfaChallenge({ adminId: 'admin-1', jti: 'challenge-a' })).toBe(true);
        expect(await instanceB.consumeAdminMfaChallenge({ adminId: 'admin-1', jti: 'challenge-a' })).toBe(false);
        expect(client.set).toHaveBeenCalledWith('admin:auth:mfa:challenge:challenge-a:used', '1', 'PX', expect.any(Number), 'NX');
    });

    it('never stores raw email addresses in Redis keys', async () => {
        const { client, values } = fakeRedis();
        const service = createAdminRateLimitService(() => createRedisAdminAttemptStore(client as RedisAttemptClient));
        await service.recordAdminLoginFailure('admin@example.test', '203.0.113.1');
        expect([...values.keys()].join(' ')).not.toContain('admin@example.test');
        expect([...values.keys()]).toEqual([
            expect.stringMatching(/^admin:auth:login:pair:[a-f0-9]{64}$/),
            expect.stringMatching(/^admin:auth:login:email:[a-f0-9]{64}$/),
        ]);
    });

    it('maps Redis command failures and malformed replies to the unavailable error', async () => {
        const { client } = fakeRedis();
        const store = createRedisAdminAttemptStore(client as RedisAttemptClient);
        client.eval.mockRejectedValueOnce(new Error('connection reset'));
        await expect(store.increment('admin:auth:test', 1_000)).rejects.toBeInstanceOf(AdminAuthAttemptStoreUnavailableError);
        client.eval.mockResolvedValueOnce(['1'] as never);
        await expect(store.read(['a', 'b'])).rejects.toBeInstanceOf(AdminAuthAttemptStoreUnavailableError);
        client.set.mockResolvedValueOnce('QUEUED' as never);
        await expect(store.claim('admin:auth:test', 1_000)).rejects.toBeInstanceOf(AdminAuthAttemptStoreUnavailableError);
    });

    it('times out a hung Redis command instead of waiting indefinitely', async () => {
        vi.useFakeTimers();
        const { client } = fakeRedis();
        client.eval.mockImplementationOnce(() => new Promise(() => undefined));
        const pending = createRedisAdminAttemptStore(client as RedisAttemptClient).read(['admin:auth:test']);
        const assertion = expect(pending).rejects.toBeInstanceOf(AdminAuthAttemptStoreUnavailableError);
        await vi.advanceTimersByTimeAsync(1_001);
        await assertion;
    });
});
