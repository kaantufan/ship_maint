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
    create: async (personnelData: any) => {
        const { data } = await api.post('/personnel', personnelData);
        return data;
    },
    update: async (id: string, personnelData: any) => {
        const { data } = await api.put(`/personnel/${id}`, personnelData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/personnel/${id}`);
        return data;
    },
    resetPassword: async (id: string) => {
        const { data } = await api.post(`/personnel/${id}/reset-password`);
        return data;
    },
    resendConfirmation: (id: string) => api.post(`/personnel/${id}/resend-confirmation`),
    inlineUpdate: (id: string, field: string, value: string) =>
        api.patch(`/personnel/${id}/inline`, { field, value }),
    bulkDelete: (ids: string[]) =>
        api.post('/personnel/bulk-delete', { ids }),
    restore: (ids: string[]) => api.post('/personnel/restore', { ids }),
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
