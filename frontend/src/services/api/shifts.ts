import api from '../client';

export type ShiftStatus = 'PLANNED' | 'ACTIVE' | 'HANDED_OVER' | 'CLOSED';

export interface ShiftHandover {
    id: string;
    revision: number;
    version: number;
    incomingUserId?: string | null;
    openWorkOrderIds: string[];
    criticalNote?: string | null;
    acknowledgedAt?: string | null;
}

export interface Shift {
    id: string;
    facilityId: string;
    startsAt: string;
    endsAt: string;
    timezone: string;
    status: ShiftStatus;
    version: number;
    handover?: ShiftHandover | null;
}

export interface CreateShiftInput {
    facilityId: string;
    startsAt: string;
    endsAt: string;
    timezone: string;
}

export const shiftsAPI = {
    list: async (params?: { facilityId?: string; from?: string; to?: string }) => {
        const { data } = await api.get<{ success: boolean; data: Shift[] }>('/shifts', { params });
        return data;
    },
    create: async (input: CreateShiftInput) => {
        const { data } = await api.post<{ success: boolean; data: Shift }>('/shifts', input);
        return data;
    },
    transition: async (id: string, status: ShiftStatus, expectedVersion: number) => {
        const { data } = await api.patch<{ success: boolean; data: Shift }>(`/shifts/${id}/status`, {
            status,
            expectedVersion,
        });
        return data;
    },
    createHandover: async (id: string, input: {
        incomingUserId?: string;
        criticalNote?: string;
        expectedVersion: number;
        idempotencyKey: string;
    }) => {
        const { data } = await api.post<{ success: boolean; data: ShiftHandover }>(`/shifts/${id}/handover`, input);
        return data;
    },
    acknowledge: async (handoverId: string, input: { expectedVersion: number; idempotencyKey: string }) => {
        const { data } = await api.post<{ success: boolean; data: ShiftHandover }>(
            `/shifts/handovers/${handoverId}/acknowledge`,
            input,
        );
        return data;
    },
};
