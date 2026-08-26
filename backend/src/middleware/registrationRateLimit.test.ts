import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    registrationEmailRateLimitKey,
    registrationIpRateLimitKey,
    registrationRateLimitHandler,
} from './registrationRateLimit';

describe('registration rate limit', () => {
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
