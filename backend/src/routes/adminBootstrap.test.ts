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
                passkeyEnrollmentRequired: true,
                recoveryCodeEnrollmentRequired: true,
                minimumPasskeys: 1,
                recoveryCodeCount: 10,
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

    it('keeps the control plane closed until both enrollment factors exist', async () => {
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
        expect(next).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(403);
        expect(response.json).toHaveBeenCalledWith({ error: expect.objectContaining({ code: 'ADMIN_BOOTSTRAP_ENROLLMENT_REQUIRED' }) });
    });

    it('allows only the authenticated recovery identity bootstrap before enrollment', async () => {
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

    it('opens the control plane only after passkey and recovery codes exist', async () => {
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
    });

    it('forwards enrollment storage failures to the Express error pipeline', async () => {
        const storageError = new Error('storage unavailable');
        const db = {
            adminWebAuthnCredential: { count: vi.fn().mockRejectedValue(storageError) },
            adminRecoveryCode: { count: vi.fn().mockResolvedValue(0) },
        };
        const next = vi.fn();
        await createAdminBootstrapEnrollmentGuard(db as never)(
            { adminUser: { id: 'admin-1' } } as never,
            responseDouble() as never,
            next,
        );
        expect(next).toHaveBeenCalledWith(storageError);
    });
});
