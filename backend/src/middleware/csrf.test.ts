import { describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';
import { csrfProtection, csrfTokenSetter } from './csrf';

const PUBLIC_POST_PATHS = [
    '/api/auth/login',
    '/api/v1/auth/login',
    '/api/auth/admin/login',
    '/api/v1/auth/admin/login',
    '/api/auth/refresh',
    '/api/v1/auth/refresh',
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
] as const;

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

        csrfProtection(req, res as any, next);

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

        csrfProtection(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
    });

    it.each([
        '/api/auth/login-audit',
        '/api/auth/login/extra',
        '/api/v1/auth/reset-password/extra',
        '/api/register-company',
        '/api/error-reporting',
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

    it('allows API-key authenticated mutations without a browser CSRF token', () => {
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
});
