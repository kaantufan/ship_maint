import { beforeEach, describe, expect, it, vi } from 'vitest';

const { credentialModel } = vi.hoisted(() => ({
    credentialModel: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        updateMany: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({
    prisma: {
        adminWebAuthnCredential: credentialModel,
        $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({ adminWebAuthnCredential: credentialModel })),
    },
}));

vi.mock('../config', () => ({
    config: {
        adminWebAuthnRpId: 'admin.example.test',
        adminWebAuthnOrigin: 'https://admin.example.test',
    },
}));

import {
    ADMIN_PASSKEY_INTERNALS,
    createAdminAuthenticationChallenge,
    resetAdminPasskeyChallengesForTesting,
} from './adminPasskeyService';

describe('adminPasskeyService', () => {
    beforeEach(() => {
        resetAdminPasskeyChallengesForTesting();
        credentialModel.findMany.mockReset();
        credentialModel.findUnique.mockReset();
        credentialModel.updateMany.mockReset();
    });

    it('requires user verification and creates a five-minute one-time challenge', async () => {
        credentialModel.findMany.mockResolvedValue([
            { credentialId: Buffer.from('credential-1'), transports: ['internal'] },
        ]);

        const result = await createAdminAuthenticationChallenge('admin-1');

        expect(result.loginId).toMatch(/^[0-9a-f-]{36}$/);
        expect(result.options.userVerification).toBe('required');
        expect(result.options.rpId).toBe('admin.example.test');
        expect(result.options.allowCredentials?.[0].id).toBe(Buffer.from('credential-1').toString('base64url'));

        const stored = await ADMIN_PASSKEY_INTERNALS.consumeChallenge(result.loginId);
        expect(stored?.adminUserId).toBe('admin-1');
        expect(await ADMIN_PASSKEY_INTERNALS.consumeChallenge(result.loginId)).toBeNull();
    });

    it('does not issue options when the admin has no enrolled passkey', async () => {
        credentialModel.findMany.mockResolvedValue([]);
        await expect(createAdminAuthenticationChallenge('admin-1')).rejects.toThrow('ADMIN_PASSKEY_NOT_ENROLLED');
    });
});
