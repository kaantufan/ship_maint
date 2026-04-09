import api from '../client';

export const facilitiesAPI = {
    getAll: async () => {
        const { data } = await api.get('/facilities');
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/facilities/${id}`);
        return data;
    },
    getFeatures: async (id: string) => {
        const { data } = await api.get(`/facilities/${id}/features`);
        return data;
    },
    getSectors: async () => {
        const { data } = await api.get('/facilities/meta/sectors');
        return data;
    },
    create: async (facilityData: any) => {
        const { data } = await api.post('/facilities', facilityData);
        return data;
    },
    update: async (id: string, facilityData: any) => {
        const { data } = await api.put(`/facilities/${id}`, facilityData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/facilities/${id}`);
        return data;
    }
};

export const facilityTypesAPI = {
    getAll: async () => {
        const { data } = await api.get('/facility-types');
        return data;
    },
    create: async (typeData: any) => {
        const { data } = await api.post('/facility-types', typeData);
        return data;
    },
    update: async (id: string, typeData: any) => {
        const { data } = await api.put(`/facility-types/${id}`, typeData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/facility-types/${id}`);
        return data;
    }
};
