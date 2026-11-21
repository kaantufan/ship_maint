import { describe, expect, it, vi } from 'vitest';
import express, { type Response } from 'express';
import { createMockReq, createMockRes } from '../__tests__/helpers';
import { _setMobileMutationAuthorizerForTesting, csrfProtection, csrfTokenSetter, mobileMutationAuthPolicy } from './csrf';
import { MobileApiError } from '../services/mobileAuthService';

const PUBLIC_POST_PATHS = [
    '/api/auth/login',
    '/api/v1/auth/login',
    '/api/auth/admin/login',
    '/api/v1/auth/admin/login',
    '/api/auth/verify-email',
    '/api/v1/auth/verify-email',
    '/api/auth/set-password',
    '/api/v1/auth/set-password',
    '/api/auth/forgot-password',
    '/api/v1/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/v1/auth/reset-password',
    '/api/register',
    '/api/v1/register',
    '/api/error-report',
    '/api/v1/mobile/auth/workspace',
    '/api/v1/mobile/auth/challenge',
    '/api/v1/mobile/auth/login',
    '/api/v1/mobile/auth/refresh',
    // Inbound integration webhook: cookie-less machine caller, authenticated by HMAC signature.
    '/api/integrations/webhook/receive',
    '/api/v1/integrations/webhook/receive',
] as const;

function expressResponse(response: ReturnType<typeof createMockRes>): Response {
    const adapter: Response = Object.create(express.response);
    adapter.status = (code) => {
        response.status(code);
        return adapter;
    };
    adapter.json = (body) => {
        response.json(body);
        return adapter;
    };
    return adapter;
}

describe('csrfTokenSetter', () => {
    it('sets one readable, strict CSRF cookie when the request has none', () => {
        const req = createMockReq({ cookies: {} });
        const res = createMockRes() as any;
        res.cookie = vi.fn();
        const next = vi.fn();

        csrfTokenSetter(req, res, next);

        expect(res.cookie).toHaveBeenCalledOnce();
        expect(res.cookie).toHaveBeenCalledWith(
            'csrf-token',
            expect.stringMatching(/^[a-f0-9]{64}$/),
            expect.objectContaining({
                httpOnly: false,
                sameSite: 'strict',
                path: '/',
            }),
        );
        expect(next).toHaveBeenCalledOnce();
    });

    it('does not replace an existing CSRF cookie', () => {
        const req = createMockReq({ cookies: { 'csrf-token': 'existing-token' } });
        const res = createMockRes() as any;
        res.cookie = vi.fn();
        const next = vi.fn();

        csrfTokenSetter(req, res, next);

        expect(res.cookie).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledOnce();
    });
});

describe('csrfProtection', () => {
    it.each(PUBLIC_POST_PATHS)('allows fresh-cookie public POST %s', (path) => {
        const req = createMockReq({ method: 'POST', path, cookies: {}, headers: {} });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, expressResponse(res), next);

        expect(next).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(200);
    });

    it('allows Express-compatible trailing slashes without prefix matching', () => {
        const req = createMockReq({
            method: 'POST',
            path: '/api/v1/auth/reset-password/',
            cookies: {},
            headers: {},
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, expressResponse(res), next);

        expect(next).toHaveBeenCalledOnce();
    });

    it.each([
        '/api/auth/refresh',
        '/api/v1/auth/refresh',
    ])('requires double-submit CSRF for web refresh: %s', (path) => {
        const req = createMockReq({ method: 'POST', path, cookies: {}, headers: {} });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, expressResponse(res), next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ success: false, error: 'CSRF token missing' });
    });

    it.each([
        '/api/auth/login-audit',
        '/api/auth/login/extra',
        '/api/v1/auth/reset-password/extra',
        '/api/register-company',
        '/api/error-reporting',
        '/api/v1/integrations/webhook/receive/extra',
        '/api/v1/integrations/webhook',
        '/api/v1/integrations/facilities/f1/integrations',
    ])('does not exempt a similarly prefixed path: %s', (path) => {
        const req = createMockReq({ method: 'POST', path, cookies: {}, headers: {} });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error).toBe('CSRF token missing');
    });

    it('does not exempt another HTTP method on a public path', () => {
        const req = createMockReq({
            method: 'DELETE',
            path: '/api/auth/login',
            cookies: {},
            headers: {},
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
    });

    it('rejects a protected mutation without a double-submit token', () => {
        const req = createMockReq({
            method: 'PATCH',
            path: '/api/v1/work-orders/work-order-1/status',
            cookies: {},
            headers: {},
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ success: false, error: 'CSRF token missing' });
    });

    it('allows a protected mutation when cookie and header tokens match', () => {
        const token = 'a'.repeat(64);
        const req = createMockReq({
            method: 'POST',
            path: '/api/v1/facilities',
            cookies: { 'csrf-token': token },
            headers: { 'x-csrf-token': token },
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(200);
    });

    it('rejects a protected mutation when cookie and header tokens differ', () => {
        const req = createMockReq({
            method: 'POST',
            path: '/api/v1/facilities',
            cookies: { 'csrf-token': 'a'.repeat(64) },
            headers: { 'x-csrf-token': 'b'.repeat(64) },
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error).toBe('CSRF token invalid');
    });

    it('allows safe methods without a token', () => {
        const req = createMockReq({
            method: 'GET',
            path: '/api/v1/facilities',
            cookies: {},
            headers: {},
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
    });

    it('allows the exact external API router boundary without a browser CSRF token', () => {
        const req = createMockReq({
            method: 'POST',
            path: '/api/external/work-orders',
            cookies: {},
            headers: { authorization: 'Bearer gemi_test-key' },
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
    });

    it.each([
        '/api/auth/refresh',
        '/api/v1/auth/refresh',
        '/api/externality/work-orders',
    ])('does not trust an API-key-shaped header outside the external API router: %s', (path) => {
        const req = createMockReq({
            method: 'POST',
            path,
            cookies: {},
            headers: { authorization: 'Bearer gemi_attacker-controlled-prefix' },
        });
        const res = createMockRes();
        const next = vi.fn();

        csrfProtection(req, expressResponse(res), next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ success: false, error: 'CSRF token missing' });
    });

    it('allows a native mutation only after active device-bound mobile authorization', async () => {
        const authorizer = vi.fn().mockResolvedValue({ accessToken: 'verified-mobile-token' });
        _setMobileMutationAuthorizerForTesting(authorizer);
        const req = createMockReq({
            method: 'POST',
            path: '/api/v1/mobile/bootstrap',
            cookies: {},
            headers: { authorization: 'Bearer verified-mobile-token' },
        });
        const res = createMockRes();
        const next = vi.fn();

        await csrfProtection(req, expressResponse(res), next);

        expect(authorizer).toHaveBeenCalledWith(req, 'STANDARD');
        expect(next).toHaveBeenCalledOnce();
        _setMobileMutationAuthorizerForTesting();
    });

    it('authorizes device revocation with the DEVICE_RECOVERY policy its route uses', async () => {
        const authorizer = vi.fn().mockResolvedValue({ accessToken: 'verified-mobile-token' });
        _setMobileMutationAuthorizerForTesting(authorizer);
        for (const path of [
            '/api/v1/mobile/devices/00000000-0000-4000-8000-000000000001',
            '/api/v1/mobile/devices/00000000-0000-4000-8000-000000000001/',
            '/API/V1/Mobile/Devices/00000000-0000-4000-8000-000000000001',
        ]) {
            authorizer.mockClear();
            const req = createMockReq({ method: 'DELETE', path, cookies: {}, headers: { authorization: 'Bearer t' } });
            const next = vi.fn();
            await csrfProtection(req, expressResponse(createMockRes()), next);
            expect(authorizer).toHaveBeenCalledWith(req, 'DEVICE_RECOVERY');
            expect(next).toHaveBeenCalledOnce();
        }
        _setMobileMutationAuthorizerForTesting();
    });

    it('keeps every other mobile mutation on the STANDARD policy', () => {
        expect(mobileMutationAuthPolicy('DELETE', '/api/v1/mobile/devices/abc')).toBe('DEVICE_RECOVERY');
        expect(mobileMutationAuthPolicy('delete', '/api/v1/mobile/devices/abc')).toBe('DEVICE_RECOVERY');
        expect(mobileMutationAuthPolicy('POST', '/api/v1/mobile/devices')).toBe('STANDARD');
        expect(mobileMutationAuthPolicy('PUT', '/api/v1/mobile/devices/abc/push-token')).toBe('STANDARD');
        expect(mobileMutationAuthPolicy('DELETE', '/api/v1/mobile/devices/abc/push-token')).toBe('STANDARD');
        expect(mobileMutationAuthPolicy('DELETE', '/api/v1/mobile/attachments/abc')).toBe('STANDARD');
        expect(mobileMutationAuthPolicy('POST', '/api/v1/mobile/devices/abc')).toBe('STANDARD');
    });

    it('preserves the classified mobile authorization status so the client can refresh or retry', async () => {
        for (const [status, code] of [[401, 'MOBILE_TOKEN_INVALID'], [403, 'MOBILE_ACCESS_DISABLED'], [503, 'MOBILE_AUTH_UNAVAILABLE']] as const) {
            _setMobileMutationAuthorizerForTesting(vi.fn().mockRejectedValue(new MobileApiError(status, code, 'classified')));
            const req = createMockReq({ method: 'POST', path: '/api/v1/mobile/bootstrap', cookies: {}, headers: { authorization: 'Bearer t' } });
            const res = createMockRes();
            const next = vi.fn();
            await csrfProtection(req, expressResponse(res), next);
            expect(next).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(status);
            expect(res.body).toEqual({ error: { code, message: 'classified' } });
        }
        _setMobileMutationAuthorizerForTesting();
    });

    it('rejects browser, impersonation, or unbound bearer shapes at the mobile mutation boundary', async () => {
        _setMobileMutationAuthorizerForTesting(vi.fn().mockRejectedValue(new Error('not mobile')));
        const req = createMockReq({
            method: 'DELETE',
            path: '/api/v1/mobile/devices/00000000-0000-4000-8000-000000000001',
            cookies: {},
            headers: { authorization: 'Bearer browser-or-impersonation-token' },
        });
        const res = createMockRes();
        const next = vi.fn();

        await csrfProtection(req, expressResponse(res), next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            error: {
                code: 'MOBILE_CSRF_BOUNDARY_REJECTED',
                message: 'Verified mobile device authorization is required',
            },
        });
        _setMobileMutationAuthorizerForTesting();
    });
});
