import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({ config: { nodeEnv: 'test' } }));

import {
    ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL,
    ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL_IP,
    ADMIN_LOGIN_WINDOW_MS,
    ADMIN_MFA_MAX_FAILURES_PER_ADMIN,
    ADMIN_MFA_MAX_FAILURES_PER_CHALLENGE,
    ADMIN_MFA_MAX_ATTEMPTS_PER_SESSION,
    ADMIN_MFA_MAX_SESSION_FAILURES_PER_DAY,
    AdminAuthAttemptStoreUnavailableError,
    INCREMENT_WITH_TTL_SCRIPT,
    READ_COUNTERS_SCRIPT,
    RELEASE_ONE_SCRIPT,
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

/** Minimal Redis double that understands the Lua scripts the store sends. */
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
            if (script === RELEASE_ONE_SCRIPT) {
                const existing = values.get(keys[0]);
                if (existing && Number(existing.value) > 0) existing.value = String(Number(existing.value) - 1);
                return 0;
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

describe('admin MFA attempt reservation (count first, then decide)', () => {
    const challenge = (jti: string, adminId = 'admin-1') => ({ adminId, jti, expiresAtMs: 1_000_000 + 5 * 60_000 });

    it('lets exactly the budget through when 30 attempts arrive at once', async () => {
        const { service } = memoryService();
        const decisions = await Promise.all(Array.from({ length: 30 }, () => service.reserveAdminMfaAttempt({ adminId: 'admin-1' })));
        expect(decisions.filter((decision) => decision.allowed)).toHaveLength(ADMIN_MFA_MAX_FAILURES_PER_ADMIN);
        expect(decisions.find((decision) => !decision.allowed)).toMatchObject({ reason: 'ADMIN_LOCKED' });
        expect(decisions.find((decision) => !decision.allowed)!.retryAfterMs).toBeGreaterThan(0);

        const inSession = await Promise.all(Array.from({ length: 30 }, () => service.reserveAdminMfaSessionAttempt('admin-1', 'session-a')));
        expect(inSession.filter((decision) => decision.allowed)).toHaveLength(ADMIN_MFA_MAX_ATTEMPTS_PER_SESSION);
        expect(inSession.find((decision) => !decision.allowed)).toMatchObject({ reason: 'SESSION_EXHAUSTED' });
    });

    it('does the same through the shared Redis store', async () => {
        const { client } = fakeRedis();
        const service = createAdminRateLimitService(() => createRedisAdminAttemptStore(client as unknown as RedisAttemptClient));
        const decisions = await Promise.all(Array.from({ length: 30 }, () => service.reserveAdminMfaAttempt({ adminId: 'admin-1' })));
        expect(decisions.filter((decision) => decision.allowed)).toHaveLength(ADMIN_MFA_MAX_FAILURES_PER_ADMIN);
    });

    it('keeps the in-session budget apart from the sign-in budget, both ways', async () => {
        const { service } = memoryService();
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_ATTEMPTS_PER_SESSION; attempt += 1) {
            await service.reserveAdminMfaSessionAttempt('admin-1', 'session-a');
        }
        expect((await service.reserveAdminMfaSessionAttempt('admin-1', 'session-a')).allowed).toBe(false);
        // A stolen session spending its guesses does not lock the real administrator's TOTP sign-in.
        expect((await service.reserveAdminMfaAttempt(challenge('challenge-a'))).allowed).toBe(true);
        expect((await service.checkAdminMfaAttempt({ adminId: 'admin-1' })).allowed).toBe(true);

        for (let attempt = 0; attempt < ADMIN_MFA_MAX_FAILURES_PER_ADMIN; attempt += 1) {
            await service.reserveAdminMfaAttempt({ adminId: 'admin-2' });
        }
        expect((await service.reserveAdminMfaSessionAttempt('admin-2', 'session-b')).allowed).toBe(true);
    });

    it('Y-4: a stolen session cannot block another session, nor regain guesses from its successes', async () => {
        const { service } = memoryService();
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_ATTEMPTS_PER_SESSION; attempt += 1) {
            await service.reserveAdminMfaSessionAttempt('admin-1', 'stolen');
        }
        expect(await service.reserveAdminMfaSessionAttempt('admin-1', 'stolen')).toEqual({ allowed: false, reason: 'SESSION_EXHAUSTED', retryAfterMs: 0 });
        expect((await service.reserveAdminMfaSessionAttempt('admin-1', 'real')).allowed).toBe(true);

        // The real session's success frees only itself.
        await service.releaseAdminMfaSessionAttempt('admin-1', 'real');
        expect(await service.reserveAdminMfaSessionAttempt('admin-1', 'stolen')).toMatchObject({ reason: 'SESSION_EXHAUSTED' });
    });

    it('Y-4: wrong codes across sessions hit a 24-hour cap that no success resets', async () => {
        const { service } = memoryService();
        for (let failure = 0; failure < ADMIN_MFA_MAX_SESSION_FAILURES_PER_DAY; failure += 1) {
            expect((await service.reserveAdminMfaSessionAttempt('admin-1', `session-${failure % 3}`)).allowed).toBe(true);
        }
        // Clearing the sign-in budget (a TOTP sign-in) does not touch the cap.
        await service.clearAdminMfaFailures('admin-1');
        const refused = await service.reserveAdminMfaSessionAttempt('admin-1', 'fresh');
        expect(refused).toMatchObject({ allowed: false, reason: 'ADMIN_LOCKED' });
        expect(refused.retryAfterMs).toBeGreaterThan(15 * 60_000);
        // Another administrator, and this administrator's sign-in, are untouched.
        expect((await service.reserveAdminMfaSessionAttempt('admin-2', 'other')).allowed).toBe(true);
        expect((await service.reserveAdminMfaAttempt(challenge('challenge-c'))).allowed).toBe(true);
    });

    it('spends a challenge after its own budget and refuses a completed one without counting', async () => {
        const { service } = memoryService();
        const context = challenge('challenge-a');
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_FAILURES_PER_CHALLENGE; attempt += 1) {
            expect((await service.reserveAdminMfaAttempt(context)).allowed).toBe(true);
        }
        expect(await service.reserveAdminMfaAttempt(context)).toEqual({ allowed: false, reason: 'CHALLENGE_SPENT', retryAfterMs: 0 });

        const completed = challenge('challenge-b');
        expect(await service.consumeAdminMfaChallenge(completed, 1_000_000)).toBe(true);
        expect(await service.reserveAdminMfaAttempt(completed)).toMatchObject({ allowed: false, reason: 'CHALLENGE_SPENT' });
    });

    it('a success clears only the budget it used', async () => {
        const { service } = memoryService();
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_FAILURES_PER_ADMIN; attempt += 1) {
            await service.reserveAdminMfaAttempt({ adminId: 'admin-1' });
            await service.reserveAdminMfaSessionAttempt('admin-1', 'session-a');
        }
        await service.clearAdminMfaFailures('admin-1');
        expect((await service.reserveAdminMfaAttempt({ adminId: 'admin-1' })).allowed).toBe(true);
        expect((await service.reserveAdminMfaSessionAttempt('admin-1', 'session-a')).allowed).toBe(false);
        await service.releaseAdminMfaSessionAttempt('admin-1', 'session-a');
        expect((await service.reserveAdminMfaSessionAttempt('admin-1', 'session-a')).allowed).toBe(true);
    });

    it.each([
        ['memory', () => memoryService().service],
        ['Redis', () => {
            const { client } = fakeRedis();
            return createAdminRateLimitService(() => createRedisAdminAttemptStore(client as unknown as RedisAttemptClient));
        }],
    ])('Y-7: the 24-hour cap holds when codes arrive at once across sessions (%s store)', async (_store, make) => {
        const service = make();
        // Five sessions fire their whole budget at once: 50 codes in flight, none checked yet.
        const decisions = await Promise.all(Array.from({ length: 5 * ADMIN_MFA_MAX_ATTEMPTS_PER_SESSION }, (_, index) => (
            service.reserveAdminMfaSessionAttempt('admin-1', `session-${index % 5}`)
        )));
        expect(decisions.filter((decision) => decision.allowed)).toHaveLength(ADMIN_MFA_MAX_SESSION_FAILURES_PER_DAY);
        expect(decisions.filter((decision) => !decision.allowed).every((decision) => !decision.allowed && decision.reason === 'ADMIN_LOCKED')).toBe(true);
    });

    it('Y-7: one session bursting past its budget spends only its own budget of the cap', async () => {
        const { service } = memoryService();
        await Promise.all(Array.from({ length: 50 }, () => service.reserveAdminMfaSessionAttempt('admin-1', 'stolen')));
        const allowedElsewhere = await Promise.all(Array.from({ length: 50 }, (_, index) => (
            service.reserveAdminMfaSessionAttempt('admin-1', `other-${index % 5}`)
        )));
        expect(allowedElsewhere.filter((decision) => decision.allowed)).toHaveLength(ADMIN_MFA_MAX_SESSION_FAILURES_PER_DAY - ADMIN_MFA_MAX_ATTEMPTS_PER_SESSION);
    });

    it('Y-7: a success gives its cap slot back, a wrong code does not', async () => {
        const { service } = memoryService();
        for (let attempt = 0; attempt < ADMIN_MFA_MAX_SESSION_FAILURES_PER_DAY - 1; attempt += 1) {
            await service.reserveAdminMfaSessionAttempt('admin-1', `wrong-${attempt % 3}`);
        }
        // Many real step-ups in one day: each reserves and then returns its slot.
        for (let success = 0; success < 3 * ADMIN_MFA_MAX_SESSION_FAILURES_PER_DAY; success += 1) {
            expect((await service.reserveAdminMfaSessionAttempt('admin-1', 'real')).allowed).toBe(true);
            await service.releaseAdminMfaSessionAttempt('admin-1', 'real');
        }
        expect((await service.reserveAdminMfaSessionAttempt('admin-1', 'real')).allowed).toBe(true);
        expect(await service.reserveAdminMfaSessionAttempt('admin-1', 'next')).toMatchObject({ allowed: false, reason: 'ADMIN_LOCKED' });
    });

    it('Y-10: retrying after the cap refuses keeps the session open and its counter unchanged', async () => {
        const store = createMemoryAdminAttemptStore(() => 1_000_000);
        const service = createAdminRateLimitService(() => store);
        // The real session made one wrong attempt; others then filled the cap.
        await service.reserveAdminMfaSessionAttempt('admin-1', 'real');
        for (let attempt = 1; attempt < ADMIN_MFA_MAX_SESSION_FAILURES_PER_DAY; attempt += 1) {
            await service.reserveAdminMfaSessionAttempt('admin-1', `spent-${attempt % 3}`);
        }
        const sessionKey = 'admin:auth:mfa:session:real:attempts';
        const [before] = await store.read([sessionKey]);
        const retries = [];
        for (let retry = 0; retry < 15; retry += 1) retries.push(await service.reserveAdminMfaSessionAttempt('admin-1', 'real'));

        expect(retries.every((decision) => !decision.allowed && decision.reason === 'ADMIN_LOCKED')).toBe(true);
        expect(before.count).toBe(1);
        expect(await store.read([sessionKey])).toEqual([before]);
    });

    it('Y-7: releasing a slot keeps the window and never goes below zero', async () => {
        const { client, values } = fakeRedis();
        const store = createRedisAdminAttemptStore(client as unknown as RedisAttemptClient);
        await store.release('admin:auth:missing');
        expect(values.has('admin:auth:missing')).toBe(false);
        await store.increment('admin:auth:day', 86_400_000);
        await store.release('admin:auth:day');
        await store.release('admin:auth:day');
        expect(await store.read(['admin:auth:day'])).toEqual([{ count: 0, ttlMs: 86_400_000 }]);

        let now = 0;
        const memory = createMemoryAdminAttemptStore(() => now);
        await memory.increment('k', 1_000);
        now = 400;
        await memory.release('k');
        await memory.release('k');
        expect(await memory.read(['k'])).toEqual([{ count: 0, ttlMs: 600 }]);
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
