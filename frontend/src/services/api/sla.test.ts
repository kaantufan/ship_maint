import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
    },
}));

vi.mock('../client', () => ({ default: mockApi }));

import { slaAPI, type WorkOrderSLAStatus } from './sla';

const statusProjection: WorkOrderSLAStatus = {
    id: 'tracking-1',
    workOrderId: 'wo-1',
    facilityId: 'facility-1',
    responseDeadline: '2026-07-15T10:30:00.000Z',
    resolutionDeadline: '2026-07-15T12:00:00.000Z',
    respondedAt: null,
    resolvedAt: null,
    escalationLevel: 1,
    lastEscalatedAt: null,
    createdAt: '2026-07-15T08:00:00.000Z',
};

const adminStatusProjection: WorkOrderSLAStatus = {
    ...statusProjection,
    slaConfig: {
        id: 'sla-1',
        name: 'Critical response',
        responseTimeMin: 30,
        resolutionTimeMin: 120,
        escalation1Pct: 75,
        escalation2Pct: 100,
        escalation3Pct: 150,
        isActive: true,
        legacySourceConfigId: null,
        facilityId: 'facility-1',
        companyId: 'company-1',
        createdAt: '2026-07-01T08:00:00.000Z',
        updatedAt: '2026-07-01T08:00:00.000Z',
    },
};

describe('SLA API status contract', () => {
    beforeEach(() => {
        Object.values(mockApi).forEach((request) => {
            request.mockReset();
        });
    });

    it('models the backend status projection without legacy field aliases', () => {
        expect(statusProjection).toEqual(expect.objectContaining({
            facilityId: 'facility-1',
            responseDeadline: expect.any(String),
            resolutionDeadline: expect.any(String),
            escalationLevel: 1,
            lastEscalatedAt: null,
            createdAt: expect.any(String),
        }));
        expect(statusProjection).not.toHaveProperty('responseDueAt');
        expect(statusProjection).not.toHaveProperty('resolutionDueAt');
        expect(statusProjection).not.toHaveProperty('currentLevel');
        expect(statusProjection).not.toHaveProperty('isBreached');
        expect(adminStatusProjection.slaConfig).toEqual(expect.objectContaining({
            id: 'sla-1',
            responseTimeMin: 30,
            resolutionTimeMin: 120,
        }));
    });

    it('unwraps the work-order status projection without renaming or enriching fields', async () => {
        mockApi.get.mockResolvedValueOnce({ data: { success: true, data: statusProjection } });

        await expect(slaAPI.getWorkOrderSLA('wo-1')).resolves.toEqual(statusProjection);
        expect(mockApi.get).toHaveBeenCalledWith('/sla/work-orders/wo-1');
    });

    it('preserves the optional admin configuration on breach projections', async () => {
        mockApi.get.mockResolvedValueOnce({ data: { success: true, data: [adminStatusProjection] } });

        await expect(slaAPI.breaches('facility-1')).resolves.toEqual([adminStatusProjection]);
        expect(mockApi.get).toHaveBeenCalledWith('/sla/breaches', { params: { facilityId: 'facility-1' } });
    });

    it('rejects the removed legacy aliases at compile time', () => {
        if (false) {
            // @ts-expect-error The API exposes responseDeadline, not responseDueAt.
            const legacyResponse: WorkOrderSLAStatus = { ...statusProjection, responseDueAt: statusProjection.responseDeadline };
            // @ts-expect-error The API exposes escalationLevel, not currentLevel.
            const legacyLevel: WorkOrderSLAStatus = { ...statusProjection, currentLevel: statusProjection.escalationLevel };
            void legacyResponse;
            void legacyLevel;
        }
        expect(true).toBe(true);
    });
});
