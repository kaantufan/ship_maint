import { describe, expect, it, vi } from 'vitest';
import { requireAdminPermission, requireAdminStepUp } from './adminAuthorization';

function response() {
    return { status: vi.fn().mockReturnThis(), json: vi.fn() } as any;
}

describe('adminAuthorization', () => {
    it('denies permissions not assigned to the role', () => {
        const res = response();
        const next = vi.fn();
        requireAdminPermission('security.manage')({ adminUser: { role: 'PLATFORM_ADMIN' } } as any, res, next);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
    });

    it('requires a fresh non-recovery WebAuthn step-up', () => {
        const res = response();
        const next = vi.fn();
        requireAdminStepUp()({ adminAuthLevel: 'PASSWORD_WEBAUTHN', adminStepUpAt: new Date(Date.now() - 11 * 60_000) } as any, res, next);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
    });
});
