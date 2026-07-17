import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
        patch: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { tenantAccessAPI } from './tenantAccess';

describe('tenant access API contract', () => {
    beforeEach(() => {
        Object.values(mockApi).forEach((request) => {
            request.mockReset();
            request.mockResolvedValue({ data: { success: true, data: {} } });
        });
    });

    it('lists tenant access users from the ADMIN-only endpoint', async () => {
        await tenantAccessAPI.getAll();

        expect(mockApi.get).toHaveBeenCalledWith('/tenant-access');
    });

    it('creates a tenant user without accepting SUPER_ADMIN as a target role', async () => {
        await tenantAccessAPI.create({
            name: 'New Technician',
            email: 'tech@example.com',
            accessRole: 'TECHNICIAN',
        });

        expect(mockApi.post).toHaveBeenCalledWith('/tenant-access', {
            name: 'New Technician',
            email: 'tech@example.com',
            accessRole: 'TECHNICIAN',
        });

        if (false) {
            // @ts-expect-error Tenant SUPER_ADMIN is not assignable through this API.
            tenantAccessAPI.create({ name: 'Platform', email: 'platform@example.com', accessRole: 'SUPER_ADMIN' });
        }
    });

    it('sends expectedVersion on every mutable access operation', async () => {
        await tenantAccessAPI.changeRole('user-1', { accessRole: 'MANAGER', expectedVersion: 'v-2' });
        await tenantAccessAPI.changeState('user-1', { action: 'DEACTIVATE', expectedVersion: 'v-3' });
        await tenantAccessAPI.resetPassword('user-1', 'v-4');
        await tenantAccessAPI.resendConfirmation('user-1', 'v-5');

        expect(mockApi.patch).toHaveBeenNthCalledWith(1, '/tenant-access/user-1/role', {
            accessRole: 'MANAGER',
            expectedVersion: 'v-2',
        });
        expect(mockApi.patch).toHaveBeenNthCalledWith(2, '/tenant-access/user-1/state', {
            action: 'DEACTIVATE',
            expectedVersion: 'v-3',
        });
        expect(mockApi.post).toHaveBeenNthCalledWith(1, '/tenant-access/user-1/reset-password', {
            expectedVersion: 'v-4',
        });
        expect(mockApi.post).toHaveBeenNthCalledWith(2, '/tenant-access/user-1/resend-confirmation', {
            expectedVersion: 'v-5',
        });
    });

    it('returns the server response unchanged so standard error envelopes remain inspectable', async () => {
        const response = { data: { success: true, data: [{ id: 'user-1' }] } };
        mockApi.get.mockResolvedValueOnce(response);

        await expect(tenantAccessAPI.getAll()).resolves.toEqual(response.data);
    });
});
