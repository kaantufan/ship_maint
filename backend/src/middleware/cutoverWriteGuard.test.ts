import { describe, expect, it, vi } from 'vitest';
import { createCutoverWriteGuard } from './cutoverWriteGuard';

function responseDouble() {
    const response = {
        status: vi.fn(),
        setHeader: vi.fn(),
        json: vi.fn(),
    };
    response.status.mockReturnValue(response);
    return response;
}

describe('cutoverWriteGuard', () => {
    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('returns the canonical retryable 503 for %s', (method) => {
        const guard = createCutoverWriteGuard(() => 'blocked');
        const response = responseDouble();
        const next = vi.fn();

        guard({ method } as never, response as never, next);

        expect(next).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(503);
        expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '60');
        expect(response.json).toHaveBeenCalledWith({
            error: {
                code: 'CUTOVER_WRITES_BLOCKED',
                message: 'Writes are temporarily blocked during production cutover.',
            },
        });
    });

    it.each(['GET', 'HEAD', 'OPTIONS'])('allows %s health and read probes', (method) => {
        const guard = createCutoverWriteGuard(() => 'blocked');
        const next = vi.fn();
        guard({ method } as never, responseDouble() as never, next);
        expect(next).toHaveBeenCalledOnce();
    });

    it('allows writes only in enabled mode', () => {
        const next = vi.fn();
        createCutoverWriteGuard(() => 'enabled')({ method: 'POST' } as never, responseDouble() as never, next);
        expect(next).toHaveBeenCalledOnce();
    });

    it.each([
        '/api/auth/admin/login',
        '/api/v1/auth/admin/login/passkey/verify',
        '/api/v1/auth/admin/login/recovery',
        '/api/v1/auth/admin/session/refresh',
        '/api/v1/auth/admin/session/step-up/options',
        '/api/v1/auth/admin/session/step-up/verify',
        '/api/v1/auth/admin/passkeys/options',
        '/api/v1/auth/admin/passkeys/verify',
        '/api/v1/auth/admin/recovery-codes/regenerate',
    ])('allows exact control-plane commissioning endpoint %s while blocked', (path) => {
        const next = vi.fn();
        createCutoverWriteGuard(() => 'blocked', () => true)(
            { method: 'POST', path } as never,
            responseDouble() as never,
            next,
        );
        expect(next).toHaveBeenCalledOnce();
    });

    it.each([
        '/api/auth/login', '/api/tenant-access', '/api/auth/forgot-password',
        '/api/register', '/api/personnel',
        '/api/auth/verify-email', '/api/auth/set-password', '/api/auth/change-password',
        '/api/auth/reset-password',
    ])('allows only an exact tenant commissioning POST %s while blocked', (path) => {
        const next = vi.fn();
        createCutoverWriteGuard(() => 'blocked', () => true)(
            { method: 'POST', path } as never, responseDouble() as never, next,
        );
        expect(next).toHaveBeenCalledOnce();
    });

    it.each(['PUT', 'PATCH', 'DELETE'])('keeps tenant commissioning path blocked for %s', (method) => {
        const response = responseDouble();
        createCutoverWriteGuard(() => 'blocked', () => true)(
            { method, path: '/api/auth/login' } as never, response as never, vi.fn(),
        );
        expect(response.status).toHaveBeenCalledWith(503);
    });

    it.each([
        '/api/v1/auth/login',
        '/api/v1/auth/admin/logout',
        '/api/v1/auth/admin/passkeys/credential-1',
        '/api/v1/email-delivery/events',
        '/api/v1/work-orders',
    ])('keeps non-commissioning mutation %s blocked', (path) => {
        const response = responseDouble();
        const next = vi.fn();
        createCutoverWriteGuard(() => 'blocked')(
            { method: 'POST', path } as never,
            response as never,
            next,
        );
        expect(next).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(503);
    });

    it('keeps admin authentication blocked when target commissioning is not explicitly enabled', () => {
        const response = responseDouble();
        const next = vi.fn();
        createCutoverWriteGuard(() => 'blocked', () => false)(
            { method: 'POST', path: '/api/v1/auth/admin/login' } as never,
            response as never,
            next,
        );
        expect(next).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(503);
    });
});
