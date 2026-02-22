import api from '../client';

export const certificatesAPI = {
    getAll: async (params?: Record<string, any>) => {
        const { data } = await api.get('/certificates', { params });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/certificates/${id}`);
        return data;
    },
    getExpiring: async (days?: number) => {
        const { data } = await api.get('/certificates/expiring', { params: days ? { days } : undefined });
        return data;
    },
    getSummary: async (facilityId?: string) => {
        const { data } = await api.get('/certificates/summary', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    create: async (certData: any) => {
        const { data } = await api.post('/certificates', certData);
        return data;
    },
    update: async (id: string, certData: any) => {
        const { data } = await api.put(`/certificates/${id}`, certData);
        return data;
    },
    renew: async (id: string, renewData: any) => {
        const { data } = await api.post(`/certificates/${id}/renew`, renewData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/certificates/${id}`);
        return data;
    }
};
