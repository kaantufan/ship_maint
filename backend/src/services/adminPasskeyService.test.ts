import { beforeEach, describe, expect, it, vi } from 'vitest';

const { credentialModel, getRedisConnection } = vi.hoisted(() => ({
    credentialModel: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        updateMany: vi.fn(),
    },
    getRedisConnection: vi.fn(),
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

vi.mock('../queues', () => ({ getRedisConnection }));

import {
    ADMIN_PASSKEY_INTERNALS,
    createAdminAuthenticationChallenge,
    createAdminPasskeyRegistrationOptions,
    resetAdminPasskeyChallengesForTesting,
} from './adminPasskeyService';

describe('adminPasskeyService', () => {
    beforeEach(() => {
        resetAdminPasskeyChallengesForTesting();
        credentialModel.findMany.mockReset();
        credentialModel.findUnique.mockReset();
        credentialModel.updateMany.mockReset();
        getRedisConnection.mockReset();
        getRedisConnection.mockReturnValue(null);
    });

    it('requires user verification and creates a five-minute one-time challenge', async () => {
        credentialModel.findMany.mockResolvedValue([
            { credentialId: Buffer.from('credential-1'), transports: ['internal'] },
        ]);

        const auditGate = vi.fn().mockResolvedValue(undefined);
        const result = await createAdminAuthenticationChallenge('admin-1', auditGate);

        expect(auditGate).toHaveBeenCalledOnce();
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
        await expect(createAdminAuthenticationChallenge('admin-1', vi.fn())).rejects.toThrow('ADMIN_PASSKEY_NOT_ENROLLED');
    });

    it('never stores a login challenge when its durable audit gate fails', async () => {
        credentialModel.findMany.mockResolvedValue([
            { credentialId: Buffer.from('credential-1'), transports: ['internal'] },
        ]);

        await expect(createAdminAuthenticationChallenge(
            'admin-1',
            vi.fn().mockRejectedValue(new Error('audit unavailable')),
        )).rejects.toThrow('audit unavailable');

        expect(ADMIN_PASSKEY_INTERNALS.authenticationChallengeCount()).toBe(0);
    });

    it('never stores a registration challenge when its durable audit gate fails', async () => {
        credentialModel.findMany.mockResolvedValue([]);

        await expect(createAdminPasskeyRegistrationOptions(
            { id: 'admin-1', email: 'admin@example.test', name: 'Admin' },
            'session-1',
            vi.fn().mockRejectedValue(new Error('audit unavailable')),
        )).rejects.toThrow('audit unavailable');

        expect(ADMIN_PASSKEY_INTERNALS.registrationChallengeCount()).toBe(0);
    });

    it('rejects after the durable request audit when Redis challenge storage fails', async () => {
        credentialModel.findMany.mockResolvedValue([
            { credentialId: Buffer.from('credential-1'), transports: ['internal'] },
        ]);
        const redisSet = vi.fn().mockRejectedValue(new Error('redis unavailable'));
        getRedisConnection.mockReturnValue({ set: redisSet });
        const auditGate = vi.fn().mockResolvedValue(undefined);

        await expect(createAdminAuthenticationChallenge('admin-1', auditGate))
            .rejects.toThrow('redis unavailable');

        expect(auditGate).toHaveBeenCalledOnce();
        expect(redisSet).toHaveBeenCalledOnce();
    });
});
