import api from '../client';

export const maintenanceAPI = {
    getAll: async (params?: Record<string, any>) => {
        const stringParams = params ? Object.fromEntries(
            Object.entries(params).map(([k, v]) => [k, String(v)])
        ) : undefined;
        const { data } = await api.get('/maintenance', { params: stringParams });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/maintenance/${id}`);
        return data;
    },
    create: async (maintenanceData: Record<string, any>) => {
        const { data } = await api.post('/maintenance', maintenanceData);
        return data;
    },
    update: async (id: string, maintenanceData: any) => {
        const { data } = await api.put(`/maintenance/${id}`, maintenanceData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/maintenance/${id}`);
        return data;
    },
    review: async (id: string, status: string, comment?: string) => {
        const { data } = await api.patch(`/maintenance/${id}/review`, { status, reviewComment: comment });
        return data;
    }
};

export const maintenanceTypesAPI = {
    getAll: async () => {
        const { data } = await api.get('/maintenance-types');
        return data;
    },
    create: async (typeData: any) => {
        const { data } = await api.post('/maintenance-types', typeData);
        return data;
    },
    update: async (id: string, typeData: any) => {
        const { data } = await api.put(`/maintenance-types/${id}`, typeData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/maintenance-types/${id}`);
        return data;
    }
};
