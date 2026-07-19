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
    'SUBMITTING',
    'SUBMISSION_UNKNOWN',
    'SMTP_ACCEPTED',
    'PROVIDER_DELIVERED',
    'DEFERRED',
    'BOUNCED',
    'DROPPED',
    'COMPLAINED',
    'CONFIRMED',
    'EXPIRED',
] as const;

const completeInvitation = {
    outboxId: 'outbox_1',
    version: '2026-07-19T10:00:00.000Z',
    status: 'SUBMISSION_UNKNOWN',
    executionStatus: 'QUARANTINED',
    lastAttemptAt: '2026-07-19T09:59:00.000Z',
    submittedAt: null,
    nextRetryAt: null,
    resendAvailableAt: null,
    resendAllowed: false,
    quarantinedAt: '2026-07-19T10:00:00.000Z',
    reconciliationDecision: null,
} as const;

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

    it.each(deliveryStatuses)('preserves the allowlisted %s lifecycle status', async (status) => {
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: [{
                    id: 'user-1',
                    invitation: {
                        ...completeInvitation,
                        status,
                        executionStatus: status === 'SUBMITTING'
                            ? 'PROCESSING'
                            : status === 'SUBMISSION_UNKNOWN'
                                ? 'QUARANTINED'
                                : 'SENT',
                        quarantinedAt: status === 'SUBMISSION_UNKNOWN'
                            ? completeInvitation.quarantinedAt
                            : null,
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
                        ...completeInvitation,
                        status: 'QUEUED',
                        executionStatus: 'PENDING',
                        resendAllowed: true,
                        quarantinedAt: null,
                        token: 'secret-token',
                        providerPayload: { diagnostic: 'secret-diagnostic' },
                        rawHeaders: 'secret-headers',
                    },
                }],
            },
        });

        const response = await tenantAccessAPI.getAll();

        expect(response.data[0]?.invitation).toEqual({
            outboxId: 'outbox_1',
            version: '2026-07-19T10:00:00.000Z',
            status: 'QUEUED',
            executionStatus: 'PENDING',
            lastAttemptAt: '2026-07-19T09:59:00.000Z',
            submittedAt: null,
            nextRetryAt: null,
            resendAvailableAt: null,
            resendAllowed: true,
            quarantinedAt: null,
            reconciliationDecision: null,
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
            outboxId: '',
            version: '',
            status: 'UNAVAILABLE',
            executionStatus: 'FAILED',
            lastAttemptAt: null,
            submittedAt: null,
            nextRetryAt: null,
            resendAvailableAt: null,
            resendAllowed: false,
            quarantinedAt: null,
            reconciliationDecision: null,
        });
        expect(JSON.stringify(response)).not.toContain('secret');
    });

    it.each([
        ['outboxId', { ...completeInvitation, outboxId: '' }],
        ['version', { ...completeInvitation, version: 'not-an-iso-date' }],
        ['lastAttemptAt', { ...completeInvitation, lastAttemptAt: 'yesterday' }],
        ['quarantinedAt', { ...completeInvitation, quarantinedAt: 'invalid' }],
        ['status', { ...completeInvitation, status: 'FAILED' }],
        ['executionStatus', { ...completeInvitation, executionStatus: 'SENT' }],
        ['reconciliationDecision', { ...completeInvitation, reconciliationDecision: 'RETRY' }],
    ])('fails closed when required quarantine field %s is malformed', async (_field, invitation) => {
        mockApi.get.mockResolvedValueOnce({ data: { data: [{ id: 'user-1', invitation }] } });

        const response = await tenantAccessAPI.getAll();

        expect(response.data[0]?.invitation).toMatchObject({
            outboxId: '',
            version: '',
            status: 'UNAVAILABLE',
            executionStatus: 'FAILED',
            resendAllowed: false,
            reconciliationDecision: null,
        });
    });

    it('posts the exact reconciliation contract and sanitizes the response', async () => {
        mockApi.post.mockResolvedValueOnce({
            data: {
                success: true,
                data: { id: 'user-1', invitation: { ...completeInvitation, providerPayload: 'secret' } },
            },
        });

        const response = await tenantAccessAPI.reconcileInvitation('user-1', {
            outboxId: 'outbox_1',
            expectedVersion: 'user-v1',
            expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
            decision: 'RETRY_APPROVED',
            reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
        });

        expect(mockApi.post).toHaveBeenCalledWith('/tenant-access/user-1/invitation-reconciliation', {
            outboxId: 'outbox_1',
            expectedVersion: 'user-v1',
            expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
            decision: 'RETRY_APPROVED',
            reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
        });
        expect(response.data.invitation).toEqual(completeInvitation);
        expect(JSON.stringify(response)).not.toContain('secret');
    });
});
