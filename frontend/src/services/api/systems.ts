import type { SystemKind } from '@shared/types';
import api from '../client';

/** `kind` picks the machine drawn for the system on the dashboard; null clears it. */
export interface SystemInput {
    name?: string;
    description?: string;
    kind?: SystemKind | null;
    facilityId?: string;
}

export const systemsAPI = {
    getByFacility: async (facilityId: string) => {
        const { data } = await api.get('/systems', { params: { facilityId } });
        return data;
    },
    getAll: async (facilityId?: string) => {
        const { data } = await api.get('/systems', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/systems/${id}`);
        return data;
    },
    create: async (systemData: SystemInput) => {
        const { data } = await api.post('/systems', systemData);
        return data;
    },
    update: async (id: string, systemData: SystemInput) => {
        const { data } = await api.put(`/systems/${id}`, systemData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/systems/${id}`);
        return data;
    }
};
