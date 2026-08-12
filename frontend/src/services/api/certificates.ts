import api from '../client';

export const certificatesAPI = {
    getAll: async (params?: Record<string, any>) => {
        const stringParams = params ? Object.fromEntries(
            Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])
        ) : undefined;
        const { data } = await api.get('/certificates', { params: stringParams });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/certificates/${id}`);
        return data;
    },
    create: async (certificateData: Record<string, any>) => {
        const { data } = await api.post('/certificates', certificateData);
        return data;
    },
    update: async (id: string, certificateData: Record<string, any>) => {
        const { data } = await api.put(`/certificates/${id}`, certificateData);
        return data;
    },
    renew: async (id: string, renewalData: Record<string, unknown>) => {
        const { data } = await api.post(`/certificates/${encodeURIComponent(id)}/renew`, renewalData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/certificates/${id}`);
        return data;
    },
    getStats: async (facilityId?: string) => {
        const { data } = await api.get('/certificates/stats/summary', {
            params: facilityId ? { facilityId } : undefined,
        });
        return data;
    },
    checkExpiry: async () => {
        const { data } = await api.post('/certificates/check-expiry');
        return data;
    },
};
