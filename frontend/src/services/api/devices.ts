import api from '../client';

export const devicesAPI = {
    list: async () => {
        const { data } = await api.get('/devices');
        return data;
    },
    requestRemoval: async (id: string) => {
        const { data } = await api.delete(`/devices/${id}`);
        return data;
    },
    confirmRemoval: async (token: string) => {
        const { data } = await api.post('/devices/confirm-delete', { token });
        return data;
    },
    forceRemove: async (id: string) => {
        const { data } = await api.post(`/devices/${id}/force-remove`);
        return data;
    }
};
