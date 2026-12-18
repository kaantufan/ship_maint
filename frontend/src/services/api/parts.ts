import api from '../client';
import type { DecimalString } from '../../lib/decimalString';

export type PartUpdatePayload = Record<string, unknown> & {
    expectedVersion: number;
};

export const partsAPI = {
    getBySystem: async (systemId: string) => {
        const { data } = await api.get('/parts', { params: { systemId } });
        return data;
    },
    getAll: async (params?: Record<string, string>) => {
        const { data } = await api.get('/parts', { params });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/parts/${id}`);
        return data;
    },
    create: async (partData: any) => {
        const { data } = await api.post('/parts', partData);
        return data;
    },
    update: async (id: string, partData: PartUpdatePayload) => {
        const { data } = await api.put(`/parts/${id}`, partData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/parts/${id}`);
        return data;
    }
};

export const runningHoursAPI = {
    /**
     * `correction` lets an admin set a lower counter on purpose; the server requires a note and
     * `expectedCurrent` (the counter the dialog showed), answers 409 if it moved, and logs it.
     */
    update: async (partId: string, reading: number, notes?: string, options?: { correction?: boolean; expectedCurrent?: number }) => {
        const { data } = await api.post(`/parts/${partId}/running-hours`, {
            reading,
            notes,
            ...(options?.correction ? { correction: true, expectedCurrent: options.expectedCurrent } : {}),
        });
        return data;
    },
    getHistory: async (partId: string, params?: { page?: number; limit?: number }) => {
        const { data } = await api.get(`/parts/${partId}/running-hours`, { params });
        return data;
    },
    /** Every tracked part of one facility with counter, last reading date and hours left. */
    getOverview: async (facilityId: string): Promise<{ data: RunningHoursOverviewRow[] }> => {
        const { data } = await api.get('/parts/running-hours/overview', { params: { facilityId } });
        return data;
    },
    /** Several readings at once; each row is checked like a single reading and answers on its own. */
    bulkUpdate: async (facilityId: string, readings: Array<{ partId: string; reading: number }>): Promise<{ data: { results: RunningHoursBulkResult[] } }> => {
        const { data } = await api.post('/parts/running-hours/bulk', { facilityId, readings });
        return data;
    }
};

export interface RunningHoursOverviewRow {
    id: string;
    name: string;
    partNumber: string | null;
    systemId: string;
    systemName: string;
    currentRunningHours: number;
    nextMaintenanceHours: number | null;
    warningHoursBefore: number;
    hoursRemaining: number | null;
    lastReadingAt: string | null;
}

export type RunningHoursBulkResult =
    | { partId: string; ok: true; reading: number; hoursRemaining: number | null; due: boolean; workOrder: { id: string; workOrderNumber: string } | null }
    | { partId: string; ok: false; code: string; message: string };

export const bomAPI = {
    getByPart: async (partId: string) => {
        const { data } = await api.get(`/parts/${partId}/bom`);
        return data;
    },
    create: async (partId: string, bomData: { inventoryItemId: string; quantity: DecimalString; notes?: string }) => {
        const { data } = await api.post(`/parts/${partId}/bom`, bomData);
        return data;
    },
    update: async (partId: string, bomId: string, bomData: { quantity?: DecimalString; notes?: string }) => {
        const { data } = await api.put(`/parts/${partId}/bom/${bomId}`, bomData);
        return data;
    },
    delete: async (partId: string, bomId: string) => {
        const { data } = await api.delete(`/parts/${partId}/bom/${bomId}`);
        return data;
    }
};
