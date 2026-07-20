import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    credentialModel: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        updateMany: vi.fn(),
        create: vi.fn(),
    },
    generateRegistrationOptions: vi.fn(),
    verifyRegistrationResponse: vi.fn(),
    verifyAuthenticationResponse: vi.fn(),
}));

vi.mock('@simplewebauthn/server', () => ({
    generateRegistrationOptions: mocks.generateRegistrationOptions,
    generateAuthenticationOptions: vi.fn(),
    verifyRegistrationResponse: mocks.verifyRegistrationResponse,
    verifyAuthenticationResponse: mocks.verifyAuthenticationResponse,
}));
vi.mock('../config/database', () => ({
    prisma: { adminWebAuthnCredential: mocks.credentialModel },
}));
vi.mock('../config', () => ({
    config: {
        nodeEnv: 'test',
        adminWebAuthnRpId: 'admin.example.test',
        adminWebAuthnOrigin: 'https://admin.example.test',
    },
}));
vi.mock('../queues', () => ({ getRedisConnection: vi.fn(() => null) }));

import {
    ADMIN_PASSKEY_INTERNALS,
    createAdminPasskeyRegistrationOptions,
    resetAdminPasskeyChallengesForTesting,
    verifyAdminAuthentication,
    verifyAdminPasskeyRegistration,
} from './adminPasskeyService';

describe('admin passkey registration transaction client', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetAdminPasskeyChallengesForTesting();
        mocks.credentialModel.findMany.mockResolvedValue([]);
        mocks.generateRegistrationOptions.mockResolvedValue({ challenge: 'registration-challenge' });
        mocks.verifyRegistrationResponse.mockResolvedValue({
            verified: true,
            registrationInfo: {
                credential: {
                    id: Buffer.from('credential-id').toString('base64url'),
                    publicKey: new Uint8Array([1, 2, 3]),
                    counter: 0,
                },
                credentialDeviceType: 'singleDevice',
                credentialBackedUp: false,
            },
        });
        mocks.verifyAuthenticationResponse.mockResolvedValue({
            verified: true,
            authenticationInfo: { userVerified: true, newCounter: 7 },
        });
        mocks.credentialModel.create.mockResolvedValue({ id: 'global-credential-row' });
    });

    it('uses the provided transaction client for the credential mutation', async () => {
        const registration = await createAdminPasskeyRegistrationOptions({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin',
        }, 'session-1');
        const transactionCreate = vi.fn().mockResolvedValue({ id: 'transaction-credential-row' });
        const response = { response: { transports: ['internal'] } } as any;

        const result = await verifyAdminPasskeyRegistration(
            registration.loginId,
            'session-1',
            response,
            'Laptop key',
            { adminWebAuthnCredential: { create: transactionCreate } } as any,
        );

        expect(result).toEqual({ id: 'transaction-credential-row' });
        expect(transactionCreate).toHaveBeenCalledOnce();
        expect(mocks.credentialModel.create).not.toHaveBeenCalled();
    });

    it('preserves the global Prisma client as the default', async () => {
        const registration = await createAdminPasskeyRegistrationOptions({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin',
        }, 'session-1');

        const result = await verifyAdminPasskeyRegistration(
            registration.loginId,
            'session-1',
            { response: { transports: [] } } as any,
            'Admin passkey',
        );

        expect(result).toEqual({ id: 'global-credential-row' });
        expect(mocks.credentialModel.create).toHaveBeenCalledOnce();
    });

    it('uses the provided transaction client for authentication counter advancement', async () => {
        const loginId = 'login-1';
        await ADMIN_PASSKEY_INTERNALS.storeChallenge(loginId, 'admin-1', 'authentication-challenge');
        const credentialId = Buffer.from('credential-id');
        const transactionFind = vi.fn().mockResolvedValue({
            id: 'credential-row', adminUserId: 'admin-1', credentialId,
            publicKey: Buffer.from([1, 2, 3]), counter: BigInt(6), transports: ['internal'],
        });
        const transactionUpdate = vi.fn().mockResolvedValue({ count: 1 });

        const result = await verifyAdminAuthentication(loginId, {
            rawId: credentialId.toString('base64url'),
        } as any, {
            adminWebAuthnCredential: { findUnique: transactionFind, updateMany: transactionUpdate },
        } as any);

        expect(result).toEqual({ adminUserId: 'admin-1', credentialId: 'credential-row', newCounter: 7 });
        expect(transactionFind).toHaveBeenCalledOnce();
        expect(transactionUpdate).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'credential-row', counter: BigInt(6) },
            data: expect.objectContaining({ counter: 7 }),
        }));
        expect(mocks.credentialModel.findUnique).not.toHaveBeenCalled();
        expect(mocks.credentialModel.updateMany).not.toHaveBeenCalled();
    });

    it('preserves the global client default for pre-authentication counter advancement', async () => {
        const loginId = 'login-global';
        await ADMIN_PASSKEY_INTERNALS.storeChallenge(loginId, 'admin-1', 'authentication-challenge');
        const credentialId = Buffer.from('global-credential-id');
        mocks.credentialModel.findUnique.mockResolvedValue({
            id: 'global-row', adminUserId: 'admin-1', credentialId,
            publicKey: Buffer.from([1, 2, 3]), counter: BigInt(6), transports: ['internal'],
        });
        mocks.credentialModel.updateMany.mockResolvedValue({ count: 1 });

        const result = await verifyAdminAuthentication(loginId, {
            rawId: credentialId.toString('base64url'),
        } as any);

        expect(result.credentialId).toBe('global-row');
        expect(mocks.credentialModel.findUnique).toHaveBeenCalledOnce();
        expect(mocks.credentialModel.updateMany).toHaveBeenCalledOnce();
    });
});
