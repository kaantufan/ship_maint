import { describe, expect, it, vi } from 'vitest';
import { createAdminBootstrapEnrollmentGuard, getAdminBootstrapPolicy } from './adminBootstrap';

describe('admin bootstrap policy', () => {
    it('is static and non-enumerating', () => {
        const status = vi.fn();
        const json = vi.fn();
        const response = { status, json };
        getAdminBootstrapPolicy({} as never, response as never);
        expect(status).not.toHaveBeenCalled();
        expect(json).toHaveBeenCalledWith({
            success: true,
            data: {
                authenticatorEnrollmentRequired: true,
                recoveryCodeEnrollmentRequired: true,
                recoveryCodeCount: 16,
            },
        });
        expect(JSON.stringify(json.mock.calls)).not.toMatch(/adminExists|email|configured/i);
    });
});

describe('admin bootstrap enrollment gate', () => {
    function responseDouble() {
        const response = { status: vi.fn(), json: vi.fn() };
        response.status.mockReturnValue(response);
        return response;
    }

    it('blocks password-only bootstrap sessions from the control plane', async () => {
        const db = {
            adminUser: { findFirst: vi.fn().mockResolvedValue({ totpEnabled: false, totpSecret: null }) },
            adminRecoveryCode: { count: vi.fn().mockResolvedValue(0) },
        };
        const response = responseDouble();
        const next = vi.fn();
        await createAdminBootstrapEnrollmentGuard(db as never)(
            { adminUser: { id: 'admin-1' }, adminAuthLevel: 'PASSWORD' } as never,
            response as never,
            next,
        );
        expect(next).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(403);
        expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
            error: expect.objectContaining({ code: 'ADMIN_MFA_ENROLLMENT_REQUIRED' }),
        }));
    });

    it('allows the authenticated recovery identity bootstrap through this compatibility guard', async () => {
        const db = {
            adminUser: { findFirst: vi.fn() },
            adminRecoveryCode: { count: vi.fn() },
        };
        const response = responseDouble();
        const next = vi.fn();
        await createAdminBootstrapEnrollmentGuard(db as never)(
            {
                path: '/me',
                adminAuthLevel: 'RECOVERY',
                adminUser: { id: 'admin-1' },
            } as never,
            response as never,
            next,
        );
        expect(next).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(403);
        expect(db.adminRecoveryCode.count).not.toHaveBeenCalled();
    });

    it('allows a completed TOTP session only when 16 active recovery codes exist', async () => {
        const db = {
            adminUser: { findFirst: vi.fn().mockResolvedValue({ totpEnabled: true, totpSecret: 'enc:v1:value' }) },
            adminRecoveryCode: { count: vi.fn().mockResolvedValue(16) },
        };
        const next = vi.fn();
        await createAdminBootstrapEnrollmentGuard(db as never)(
            { adminUser: { id: 'admin-1' }, adminAuthLevel: 'PASSWORD_TOTP' } as never,
            responseDouble() as never,
            next,
        );
        expect(next).toHaveBeenCalledOnce();
        expect(db.adminUser.findFirst).toHaveBeenCalled();
        expect(db.adminRecoveryCode.count).toHaveBeenCalled();
    });
});
