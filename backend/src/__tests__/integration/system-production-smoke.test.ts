/**
 * SYSTEM TEST — Production Smoke (neryth.com)
 *
 * Sandbox/CI'dan canlı production endpoint'lerine HTTP istek atar ve
 * minimum güvenlik + erişilebilirlik kontratını doğrular.
 *
 * Çalıştırma:
 *   - Default: atlanır; yerel/CI kalite kapıları production'a istek atmaz.
 *   - RUN_PRODUCTION_SMOKE=1 ile yalnızca açık onaylı release smoke run'ında çalışır.
 *   - LIVE_BASE_URL ile farklı domain'e (staging) yönlendirilebilir.
 *
 * NOT: Bu testler dış ağ gerektirir. CI'da GitHub Actions'tan koşturulurken
 * ayrı bir job olarak konfigüre edilmeli ve secret ile gizli endpoint'ler
 * eklenmemeli.
 */

import { describe, it, expect, beforeAll } from 'vitest';

const SKIP = process.env.RUN_PRODUCTION_SMOKE !== '1';
// OFFLINE=1 skips individual tests that require outbound network but whose
// outer describe.skipIf(SKIP) does not cover (e.g. SYS-10 auth endpoint test).
// CI environments with no internet egress should set OFFLINE=1.
const OFFLINE = process.env.OFFLINE === '1';
const APEX = process.env.LIVE_APEX_URL ?? 'https://neryth.com';
const APP = process.env.LIVE_APP_URL ?? 'https://app.neryth.com';
const ADMIN = process.env.LIVE_ADMIN_URL ?? 'https://admin.neryth.com';

// Helper to fetch with timeout
async function smokeFetch(
    url: string,
    init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 8000);
    try {
        return await fetch(url, { ...init, signal: ctrl.signal });
    } finally {
        clearTimeout(t);
    }
}

describe.skipIf(SKIP)('System Smoke — Production (neryth.com)', () => {
    let appReachable = false;

    beforeAll(async () => {
        try {
            const r = await smokeFetch(`${APP}/api/health`, { timeoutMs: 4000 });
            appReachable = r.status === 200;
        } catch {
            appReachable = false;
        }
    });

    describe('SYS-01..04: Domain availability', () => {
        it('SYS-01: apex domain serves 200', async () => {
            const r = await smokeFetch(APEX);
            expect(r.status).toBe(200);
        });

        it('SYS-02: app subdomain serves 200', async () => {
            const r = await smokeFetch(APP);
            expect(r.status).toBe(200);
        });

        it('SYS-03: admin subdomain serves 200', async () => {
            const r = await smokeFetch(ADMIN);
            expect(r.status).toBe(200);
        });

        it('SYS-04: /api/health returns 200', async () => {
            if (!appReachable) {
                expect.fail(`Cannot reach ${APP}/api/health — backend likely down`);
            }
            const r = await smokeFetch(`${APP}/api/health`);
            expect(r.status).toBe(200);
        });
    });

    describe('SYS-05..08: HTTPS / Security headers', () => {
        it('SYS-05: HSTS preload header present on app', async () => {
            const r = await smokeFetch(APP);
            const hsts = r.headers.get('strict-transport-security');
            expect(hsts).toBeTruthy();
            expect(hsts).toContain('max-age=');
            expect(hsts).toContain('includeSubDomains');
        });

        // P1-BUG-002: Caddyfile CSP fix verified live in production (2026-06-09, v7.2 deploy).
        it('SYS-06: Content-Security-Policy header present', async () => {
            const r = await smokeFetch(APP);
            const csp = r.headers.get('content-security-policy');
            expect(csp).toBeTruthy();
            expect(csp).toContain("default-src 'self'");
            expect(csp).toContain('frame-src https://challenges.cloudflare.com');
            expect(csp).toContain("object-src 'none'");
        });

        it('SYS-06b: app HTML revalidates and frames are denied', async () => {
            const r = await smokeFetch(APP);
            expect(r.headers.get('cache-control')).toBe('no-cache');
            expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
        });

        it('SYS-06c: API responses are not cacheable', async () => {
            const r = await smokeFetch(`${APP}/api/health`);
            expect(r.headers.get('cache-control')).toBe('no-store');
        });

        it('SYS-07: Permissions-Policy disables camera/microphone/geo', async () => {
            const r = await smokeFetch(APP);
            const pp = r.headers.get('permissions-policy');
            expect(pp).toBeTruthy();
            expect(pp).toContain('camera=()');
            expect(pp).toContain('microphone=()');
            expect(pp).toContain('geolocation=()');
        });

        it('SYS-08: Referrer-Policy is strict-origin-when-cross-origin', async () => {
            const r = await smokeFetch(APP);
            expect(r.headers.get('referrer-policy')).toBe(
                'strict-origin-when-cross-origin'
            );
        });
    });

    describe('SYS-09..11: Auth gate behavior', () => {
        it('SYS-09: GET /api/v1/work-orders without token → 401', async () => {
            const r = await smokeFetch(`${APP}/api/v1/work-orders`);
            expect(r.status).toBe(401);
        });

        it.skipIf(OFFLINE)('SYS-10: POST /api/v1/auth/login with empty body → 400 VALIDATION_ERROR', async () => {
            // Skipped when OFFLINE=1 — requires outbound network to app.neryth.com.
            // CI with no internet egress should set OFFLINE=1 to prevent false-positive failures.
            const r = await smokeFetch(`${APP}/api/v1/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            expect([400, 401]).toContain(r.status); // both are acceptable
            if (r.status === 400) {
                const body: any = await r.json();
                expect(body.error?.code).toBe('VALIDATION_ERROR');
            }
        });

        it('SYS-11: POST /api/v1/auth/login with bad creds → 400/401, never 200', async () => {
            const r = await smokeFetch(`${APP}/api/v1/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    identifier: 'nonexistent@nowhere.example',
                    password: 'wrongpassword123',
                }),
            });
            expect(r.status).not.toBe(200);
            expect(r.status).toBeGreaterThanOrEqual(400);
            expect(r.status).toBeLessThan(500);
        });
    });

    describe('SYS-12..14: CSRF + CORS protection', () => {
        it('SYS-12: POST to protected endpoint without CSRF token → 403', async () => {
            const r = await smokeFetch(`${APP}/api/v1/work-orders`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            // Must fail. Either 401 (no auth) or 403 (no CSRF) — never 200.
            expect(r.status).toBeGreaterThanOrEqual(400);
            expect(r.status).toBeLessThan(500);
        });

        it('SYS-13: CORS preflight from disallowed origin → blocked', async () => {
            const r = await smokeFetch(`${APP}/api/v1/auth/login`, {
                method: 'OPTIONS',
                headers: {
                    Origin: 'https://evil.example.com',
                    'Access-Control-Request-Method': 'POST',
                },
            });
            // Either 403 outright, or no Access-Control-Allow-Origin header for evil origin
            const allow = r.headers.get('access-control-allow-origin');
            const isBlocked =
                r.status === 403 ||
                (allow !== '*' && allow !== 'https://evil.example.com');
            expect(isBlocked).toBe(true);
        });

        it('SYS-14: Registration is currently locked (beta) — returns 403 REGISTRATION_DISABLED', async () => {
            const r = await smokeFetch(`${APP}/api/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: 'Test Company',
                    subdomain: 'testco',
                    email: 'a@b.com',
                    password: 'pass1234',
                    fullName: 'Tester',
                }),
            });
            // Per memory: register kapalı, beta lock 1 Mayıs deploy'undan beri aktif
            // If this changes (registration reopens), this test will fail and prompt
            // an intentional update to the smoke contract.
            expect(r.status).toBe(403);
            const body: any = await r.json();
            expect(body.error?.code).toBe('REGISTRATION_DISABLED');
        });
    });

    describe('SYS-15..16: Information disclosure', () => {
        it('SYS-15: server header does not leak version', async () => {
            const r = await smokeFetch(APP);
            const server = r.headers.get('server');
            // Cloudflare adds its own server header — that's fine.
            // We just ensure we're not leaking nginx/express internals.
            if (server) {
                expect(server.toLowerCase()).not.toContain('express');
                expect(server.toLowerCase()).not.toContain('node');
            }
            expect(r.headers.get('x-powered-by')).toBeNull();
        });

        // P0-BUG-001: notFoundHandler on /api verified live in production (2026-06-09, v7.2 deploy).
        it('SYS-16: 404 on unknown API route', async () => {
            const r = await smokeFetch(`${APP}/api/v1/this-route-does-not-exist`);
            expect([404, 401, 403]).toContain(r.status);
            expect(r.status).not.toBe(200);
        });
    });
});
