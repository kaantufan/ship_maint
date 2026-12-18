import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createMockReq, createMockUser } from '../__tests__/helpers';

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        activityLog: { create: vi.fn() },
    },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import logger from '../config/logger';

import {
    getActivityContext,
    redactSafeMetadata,
    setActivityContext,
    writeActivityEvent,
} from './activityEventService';

describe('activityEventService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.activityLog.create.mockResolvedValue({});
    });

    it('normalizes canonical event context and removes sensitive metadata', () => {
        const req = createMockReq();

        setActivityContext(req, {
            eventCode: 'WORK_ORDER_COMPLETED',
            category: 'WORK_ORDER',
            entityType: 'WorkOrder',
            entityId: 'wo-1042',
            entityLabel: 'WO-1042',
            safeMetadata: {
                status: 'completed',
                password: 'do-not-store',
                nested: {
                    token: 'do-not-store',
                    descriptionBody: 'private body',
                    attempt: 1,
                },
            },
        });

        const event = getActivityContext(req)!;
        expect(event.eventCode).toBe('WORK_ORDER_COMPLETED');
        expect(event.entityLabel).toBe('WO-1042');
        expect(event.safeMetadata).toEqual({
            status: 'completed',
            nested: { attempt: 1 },
        });
        expect(event.safeMetadata).not.toHaveProperty('password');
        expect(event.safeMetadata).not.toHaveProperty('token');
        expect(event.safeMetadata).not.toHaveProperty('descriptionBody');
    });

    it('falls back to GENERIC_MUTATION for unknown event codes', () => {
        const req = createMockReq();

        setActivityContext(req, {
            eventCode: 'UNKNOWN_MUTATION',
            category: 'SYSTEM',
            entityType: 'Mutation',
        });

        const unknownMutation = getActivityContext(req)!;
        expect(unknownMutation.eventCode).toBe('GENERIC_MUTATION');
    });

    it('writes structured context without exposing a route in the description', async () => {
        const req = createMockReq({
            method: 'PATCH',
            path: '/api/work-orders/wo-1042',
            baseUrl: '/api',
            requestId: 'request-1',
            user: createMockUser(),
        } as any);
        setActivityContext(req, {
            eventCode: 'WORK_ORDER_COMPLETED',
            category: 'WORK_ORDER',
            entityType: 'WorkOrder',
            entityId: 'wo-1042',
            entityLabel: 'WO-1042',
            facilityId: '0b8f6a52-6f0e-4c4b-9a43-6a4f3c1d2e01',
            safeMetadata: { password: 'redacted', status: 'completed' },
        });

        await writeActivityEvent(req, 'SUCCESS');

        expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                eventCode: 'WORK_ORDER_COMPLETED',
                category: 'WORK_ORDER',
                entityLabel: 'WO-1042',
                facilityId: '0b8f6a52-6f0e-4c4b-9a43-6a4f3c1d2e01',
                requestId: 'request-1',
                outcome: 'SUCCESS',
                description: 'WORK_ORDER_COMPLETED (WO-1042)',
                metadata: expect.objectContaining({ status: 'completed' }),
            }),
        });
        const data = mockPrisma.activityLog.create.mock.calls[0][0].data;
        expect(data.description).not.toContain('/api/');
        expect(data.metadata).not.toHaveProperty('password');
    });

    it('does not write without an authenticated tenant user', async () => {
        await writeActivityEvent(createMockReq(), 'SUCCESS');

        expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
    });

    it('writes for an explicit actor when the request carries no authenticated user', async () => {
        const req = Object.assign(createMockReq({ method: 'POST' }), { requestId: 'request-2' });
        setActivityContext(req, { eventCode: 'PASSWORD_RESET', category: 'USER_SESSION', entityType: 'User', entityId: 'user-9' });

        await writeActivityEvent(req, 'SUCCESS', { id: 'user-9', name: 'Reset User', companyId: 'company-9' });

        expect(mockPrisma.activityLog.create.mock.calls[0][0].data).toMatchObject({
            userId: 'user-9',
            userNameSnapshot: 'Reset User',
            companyId: 'company-9',
            eventCode: 'PASSWORD_RESET',
            category: 'USER_SESSION',
            entityId: 'user-9',
        });
    });

    it('logs only ids when the write fails, never the name, label, IP or database error text', async () => {
        // A database error message can echo the rejected row, the user's name included.
        const failure = Object.assign(new Error('insert failed for userNameSnapshot "Visible Person"'), { code: 'P2000' });
        mockPrisma.activityLog.create.mockRejectedValueOnce(failure);
        const user = { ...createMockUser(), name: 'Visible Person' };
        const req = Object.assign(createMockReq({ method: 'DELETE', user, ip: '198.51.100.7' }), { requestId: 'request-3' });
        setActivityContext(req, {
            eventCode: 'GENERIC_MUTATION',
            category: 'SYSTEM',
            entityType: 'parts',
            entityId: 'part-3',
            entityLabel: 'Pump Visible Person',
            safeMetadata: { apiKey: 'never-logged', reason: 'cleanup' },
        });

        await expect(writeActivityEvent(req, 'SUCCESS')).resolves.toBeUndefined();

        expect(logger.error).toHaveBeenCalledWith('Activity event write failed', {
            errorName: 'Error',
            errorCode: 'P2000',
            activityEvent: {
                eventCode: 'GENERIC_MUTATION',
                outcome: 'SUCCESS',
                userId: user.id,
                companyId: user.companyId,
                entityType: 'parts',
                entityId: 'part-3',
                facilityId: null,
                requestId: 'request-3',
            },
        });
        const logged = JSON.stringify(vi.mocked(logger.error).mock.calls[0]);
        expect(logged).not.toMatch(/Visible Person|never-logged|cleanup|198\.51\.100\.7/);
    });

    it('keeps only plausible ids: no over-long entity id, no non-UUID facility id (D-7)', async () => {
        const req = createMockReq({ method: 'POST', user: createMockUser() });
        setActivityContext(req, {
            eventCode: 'GENERIC_MUTATION', category: 'SYSTEM', entityType: 'parts',
            entityId: 'x'.repeat(65), facilityId: 'not-a-facility-uuid',
        });
        await writeActivityEvent(req, 'SUCCESS');
        expect(mockPrisma.activityLog.create.mock.calls[0][0].data).toMatchObject({ entityId: null, facilityId: null });

        setActivityContext(req, { eventCode: 'GENERIC_MUTATION', category: 'SYSTEM', entityType: 'parts', entityId: 'x'.repeat(64) });
        expect(getActivityContext(req)?.entityId).toHaveLength(64);
    });

    it('never rejects, even when building the row throws before the write (D-6)', async () => {
        const req = createMockReq({ method: 'POST', user: createMockUser() });
        Object.defineProperty(req, 'activityContext', { get: () => { throw new Error('context exploded'); } });

        await expect(writeActivityEvent(req, 'SUCCESS')).resolves.toBeUndefined();

        expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith('Activity event write failed', expect.objectContaining({ errorName: 'Error', activityEvent: undefined }));
    });

    it('keeps the address of a platform operator (no user row) out of the tenant log, but not a user\'s (D-9)', async () => {
        const req = Object.assign(createMockReq({ method: 'POST', ip: '203.0.113.9' }), { requestId: 'request-4' });
        setActivityContext(req, { eventCode: 'SUPPORT_ACCESS_STARTED', category: 'USER_SESSION', entityType: 'User', entityId: 'user-1' });
        await writeActivityEvent(req, 'SUCCESS', { id: null, name: 'Neryth support', companyId: 'company-1' });
        await writeActivityEvent(req, 'SUCCESS', { id: 'user-1', name: 'Tenant User', companyId: 'company-1' });

        const [operatorRow, userRow] = mockPrisma.activityLog.create.mock.calls.map((call) => call[0].data);
        expect(operatorRow).toMatchObject({ userId: null, userNameSnapshot: 'Neryth support', ipAddress: null });
        expect(userRow.ipAddress).toBe('203.0.113.9');
    });

    it('redacts tax id numbers under any of their key spellings', () => {
        expect(redactSafeMetadata({
            taxId: '1234567890',
            tax_id: '1234567890',
            companyTaxId: '1234567890',
            nested: { previousTaxId: '1234567890', plan: 'fleet' },
        })).toEqual({ nested: { plan: 'fleet' } });
    });

    it('redacts sensitive keys recursively without mutating the input', () => {
        const input = {
            token: 'secret',
            nested: { descriptionBody: 'private', value: 'safe' },
        };

        expect(redactSafeMetadata(input)).toEqual({ nested: { value: 'safe' } });
        expect(input).toEqual({
            token: 'secret',
            nested: { descriptionBody: 'private', value: 'safe' },
        });
    });
});
