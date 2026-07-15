import api from '../client';

export const personnelAPI = {
    getAll: async () => {
        const { data } = await api.get('/personnel');
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/personnel/${id}`);
        return data;
    },
    update: async (id: string, personnelData: any) => {
        const { data } = await api.put(`/personnel/${id}`, personnelData);
        return data;
    },
    inlineUpdate: async (id: string, field: string, value: string) => {
        const { data } = await api.patch(`/personnel/${id}/inline`, { field, value });
        return data;
    },
};

export const ranksAPI = {
    getAll: async () => {
        const { data } = await api.get('/ranks');
        return data;
    },
    create: async (rankData: any) => {
        const { data } = await api.post('/ranks', rankData);
        return data;
    },
    update: async (id: string, rankData: any) => {
        const { data } = await api.put(`/ranks/${id}`, rankData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/ranks/${id}`);
        return data;
    }
};
