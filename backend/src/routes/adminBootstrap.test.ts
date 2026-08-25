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
                passkeyEnrollmentRequired: false,
                recoveryCodeEnrollmentRequired: false,
                minimumPasskeys: 0,
                recoveryCodeCount: 0,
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

    it('opens the control plane for an authenticated password session without enrollment factors', async () => {
        const db = {
            adminWebAuthnCredential: { count: vi.fn().mockResolvedValue(1) },
            adminRecoveryCode: { count: vi.fn().mockResolvedValue(0) },
        };
        const response = responseDouble();
        const next = vi.fn();
        await createAdminBootstrapEnrollmentGuard(db as never)(
            { adminUser: { id: 'admin-1' } } as never,
            response as never,
            next,
        );
        expect(next).toHaveBeenCalledOnce();
        expect(response.status).not.toHaveBeenCalled();
        expect(db.adminWebAuthnCredential.count).not.toHaveBeenCalled();
        expect(db.adminRecoveryCode.count).not.toHaveBeenCalled();
    });

    it('allows the authenticated recovery identity bootstrap through this compatibility guard', async () => {
        const db = {
            adminWebAuthnCredential: { count: vi.fn() },
            adminRecoveryCode: { count: vi.fn() },
        };
        const next = vi.fn();
        await createAdminBootstrapEnrollmentGuard(db as never)(
            {
                path: '/me',
                adminAuthLevel: 'RECOVERY',
                adminUser: { id: 'admin-1' },
            } as never,
            responseDouble() as never,
            next,
        );
        expect(next).toHaveBeenCalledOnce();
        expect(db.adminWebAuthnCredential.count).not.toHaveBeenCalled();
        expect(db.adminRecoveryCode.count).not.toHaveBeenCalled();
    });

    it('does not consult passkey storage for ordinary authenticated sessions', async () => {
        const db = {
            adminWebAuthnCredential: { count: vi.fn().mockResolvedValue(1) },
            adminRecoveryCode: { count: vi.fn().mockResolvedValue(10) },
        };
        const next = vi.fn();
        await createAdminBootstrapEnrollmentGuard(db as never)(
            { adminUser: { id: 'admin-1' } } as never,
            responseDouble() as never,
            next,
        );
        expect(next).toHaveBeenCalledOnce();
        expect(db.adminWebAuthnCredential.count).not.toHaveBeenCalled();
        expect(db.adminRecoveryCode.count).not.toHaveBeenCalled();
    });
});
