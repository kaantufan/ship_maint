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

const deliveryStatuses = [
    'QUEUED',
    'SMTP_ACCEPTED',
    'PROVIDER_DELIVERED',
    'DEFERRED',
    'BOUNCED',
    'DROPPED',
    'COMPLAINED',
    'CONFIRMED',
    'EXPIRED',
] as const;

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
        await tenantAccessAPI.changeState('user-1', { isActive: false, expectedVersion: 'v-3' });
        await tenantAccessAPI.resetPassword('user-1', 'v-4');
        await tenantAccessAPI.resendConfirmation('user-1', 'v-5');

        expect(mockApi.patch).toHaveBeenNthCalledWith(1, '/tenant-access/user-1/role', {
            accessRole: 'MANAGER',
            expectedVersion: 'v-2',
        });
        expect(mockApi.patch).toHaveBeenNthCalledWith(2, '/tenant-access/user-1/state', {
            isActive: false,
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

    it.each(deliveryStatuses)('preserves the allowlisted %s lifecycle status', async (status) => {
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: [{
                    id: 'user-1',
                    invitation: {
                        status,
                        executionStatus: 'SENT',
                        lastAttemptAt: null,
                        submittedAt: null,
                        nextRetryAt: null,
                        resendAvailableAt: null,
                        resendAllowed: false,
                    },
                }],
            },
        });

        const response = await tenantAccessAPI.getAll();

        expect(response.data[0]?.invitation?.status).toBe(status);
    });

    it('enforces the invitation runtime whitelist before data reaches the UI', async () => {
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: [{
                    id: 'user-1',
                    invitation: {
                        status: 'QUEUED',
                        executionStatus: 'PENDING',
                        lastAttemptAt: null,
                        submittedAt: null,
                        nextRetryAt: null,
                        resendAvailableAt: null,
                        resendAllowed: true,
                        token: 'secret-token',
                        providerPayload: { diagnostic: 'secret-diagnostic' },
                        rawHeaders: 'secret-headers',
                    },
                }],
            },
        });

        const response = await tenantAccessAPI.getAll();

        expect(response.data[0]?.invitation).toEqual({
            status: 'QUEUED',
            executionStatus: 'PENDING',
            lastAttemptAt: null,
            submittedAt: null,
            nextRetryAt: null,
            resendAvailableAt: null,
            resendAllowed: true,
        });
        expect(JSON.stringify(response)).not.toMatch(/secret-token|secret-diagnostic|secret-headers/);
    });

    it.each([
        [{ status: 'FUTURE_STATUS', executionStatus: 'SENT', resendAllowed: true, token: 'secret' }],
        [[]],
    ])('rejects an invalid invitation summary shape at runtime', async (invitation) => {
        mockApi.get.mockResolvedValueOnce({
            data: { data: [{ id: 'user-1', invitation }] },
        });

        const response = await tenantAccessAPI.getAll();

        expect(response.data[0]?.invitation).toEqual({
            status: 'UNAVAILABLE',
            executionStatus: 'FAILED',
            lastAttemptAt: null,
            submittedAt: null,
            nextRetryAt: null,
            resendAvailableAt: null,
            resendAllowed: false,
        });
        expect(JSON.stringify(response)).not.toContain('secret');
    });
});
