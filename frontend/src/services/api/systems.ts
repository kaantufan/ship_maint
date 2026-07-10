import api from '../client';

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
    create: async (systemData: any) => {
        const { data } = await api.post('/systems', systemData);
        return data;
    },
    update: async (id: string, systemData: any) => {
        const { data } = await api.put(`/systems/${id}`, systemData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/systems/${id}`);
        return data;
    }
};
