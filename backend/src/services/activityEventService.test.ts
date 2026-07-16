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
            facilityId: 'facility-1',
            safeMetadata: { password: 'redacted', status: 'completed' },
        });

        await writeActivityEvent(req, 'SUCCESS');

        expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                eventCode: 'WORK_ORDER_COMPLETED',
                category: 'WORK_ORDER',
                entityLabel: 'WO-1042',
                facilityId: 'facility-1',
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
