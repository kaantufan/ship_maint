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
    }
};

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
